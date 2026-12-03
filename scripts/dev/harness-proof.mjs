#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// scripts/dev/harness-proof.mjs - harness proof checks a script can run. Each command prints one PASS/FAIL
// line per check and exits 1 on any FAIL. Claude Code: claude-rules. Grok (the live runs only when the owner
// says Grok can be tested):
// grok-rules, grok-models, grok-effort, grok-live.
//
//   claude-rules [--rev <ref>]   Rules load once (Claude Code): clones the repo at <ref> (default HEAD) into a
//                                spare dir, runs `claude -p --debug-file`, and passes when the debug log loads
//                                the clone's AGENTS.md exactly once with no CLAUDE.md, and the answer quotes
//                                AGENTS.md's last line.
//   grok-rules <dir>             Rules load once (Grok), offline: `grok inspect --json` in a slot reports it
//                                trusted, loads its AGENTS.md once, no other rules file carries AGENTS.md's
//                                text, the .claude/settings.json guard hook once, and the three .grok agents.
//   grok-models                  `grok models` lists every model the .grok agents name, and the small tier's.
//   grok-effort <dir>            Effort and model: one headless run per .grok agent in <dir>; the init message
//                                names the definition's model and the debug log its effort.
//   grok-live <dir>              Rules and hooks in a slot: a headless task-medium run in the trusted slot
//                                quotes AGENTS.md's last line, and a sleep loop, a git push and a
//                                git commit --no-verify (all dry or harmless if they ran) are each refused.
//                                A top-level run, not a child; the coordinator repeats it with a spawned child.
//
// CLAUDE_BIN and GROK_BIN override the executables.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { parse } from 'smol-toml'
import { stripTrailing } from '../lib/textTails.mjs'

const slash = (p) => p.split(sep).join('/')

const repoRoot = resolve(import.meta.dirname, '../..')

/** The last non-empty line of a rules file. */
export const lastLine = (text) => splitLines(text.trimEnd()).at(-1).trim()

/**
 * Claude Code's debug log: how many times it loaded <dir>/AGENTS.md, and whether it found any CLAUDE.md. The
 * log may name the temp dir through /private, so a load matches on <dir>'s last two parts, which mkdtemp
 * makes unique.
 */
export function claudeRulesLoads(log, dir) {
  const tail = `/${dir.split('/').slice(-2).join('/')}/AGENTS.md`
  const loads = splitLines(log).filter((l) => /AGENTS\.md loaded: /.test(l) && l.trimEnd().endsWith(tail)).length
  const claudeMd = splitLines(log).some((l) => /CLAUDE\.md[^\n]*found [1-9]/.test(l) || /CLAUDE\.md loaded/.test(l))
  return { loads, claudeMd }
}

/**
 * Checks on `grok inspect --json` for a slot. `read` returns a file's text (or '' when unreadable).
 * `sameFile` is true when two paths are one file. Grok counts names that resolve to the same file
 * once. On a case-insensitive volume it reports `Agents.md` for `AGENTS.md`, and realpath keeps
 * the requested spelling, so identity is the device and inode.
 */
export function grokInspectChecks(inspect, dir, rulesLastLine, read, sameFile = (a, b) => a === b) {
  const agentsMd = slash(join(dir, 'AGENTS.md'))
  const norm = (p) => stripTrailing(slash(p), '/')
  const files = inspect.projectInstructions ?? []
  const own = files.filter((f) => sameFile(norm(f.path), agentsMd))
  const copies = files.filter((f) => !sameFile(norm(f.path), agentsMd) && read(f.path).includes(rulesLastLine))
  const guardHooks = (inspect.hooks ?? []).filter((h) => JSON.stringify(h).includes('wait-loop-guard'))
  const agents = new Set((inspect.agents ?? []).filter((a) => slash(a.source?.path ?? '').startsWith(slash(join(dir, '.grok/agents')))).map((a) => a.name))
  return [
    ['the slot is trusted', inspect.projectTrusted === true],
    [`AGENTS.md loads once (${own.length})`, own.length === 1],
    [`no other rules file carries AGENTS.md (${copies.map((f) => f.path).join(', ') || 'none'})`, copies.length === 0],
    [`the guard hook loads once (${guardHooks.length})`, guardHooks.length === 1],
    ['task-medium, task-high and merge load from the slot', ['task-medium', 'task-high', 'merge'].every((n) => agents.has(n))],
  ]
}

/** Model names from `grok models` output. */
export const grokModels = (text) => [...text.matchAll(/^[^\S\r\n\u2028\u2029]*[*-]\s+(\S+)/gm)].map((m) => m[1])

/** The .grok agent definitions as { file: { name, model, effort, ... } }. */
export function grokAgents(dir = join(repoRoot, '.grok/agents')) {
  return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const head = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(join(dir, f), 'utf8'))?.[1] ?? ''
    return [f, Object.fromEntries(splitLines(head).map((l) => l.split(/:\s*/, 2)))]
  }))
}

/** Every model the .grok agents name, and the small tier's (AGENTS.md; ~/.grok/config.toml sets it for explore). */
export function namedModels() {
  return [...new Set([...Object.values(grokAgents()).map((d) => d.model), 'grok-4.7-build-fast'])]
}

/** How many tool results in a streaming-messages-json transcript carry a hook refusal. */
export function refusals(stream) {
  let n = 0
  for (const line of splitLines(stream)) {
    let msg
    try { msg = JSON.parse(line) } catch {
      // best-effort: a stream line that is not JSON is skipped
      continue
    }
    for (const block of msg?.message?.content ?? []) {
      if (block.type === 'tool_result' && /Refused[: ]/.test(JSON.stringify(block.content))) n++
    }
  }
  return n
}

const run = (bin, args, opts) => spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...opts })
const claude = (args, opts) => run(process.env.CLAUDE_BIN || 'claude', args, opts)
const grok = (args, opts) => run(process.env.GROK_BIN || 'grok', args, opts)
const report = (checks) => {
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  return checks.every(([, ok]) => ok)
}
const spare = (prefix) => mkdtempSync(join(tmpdir(), prefix))

function claudeRules(rev) {
  const dir = join(spare('h2-claude-rules-'), 'clone')
  run('git', ['clone', '-q', '--no-hardlinks', repoRoot, dir])
  run('git', ['-C', dir, 'checkout', '-q', '--detach', rev])
  const rules = lastLine(readFileSync(join(dir, 'AGENTS.md'), 'utf8'))
  const log = join(dir, '..', 'claude-debug.log')
  const prompt = 'Do not use tools. Quote verbatim the last line of the project rules file loaded for this directory, on a line of its own.'
  const r = claude(['-p', '--model', 'haiku', '--max-turns', '1', '--debug-file', log], { cwd: dir, input: prompt })
  const { loads, claudeMd } = claudeRulesLoads(existsSync(log) ? readFileSync(log, 'utf8') : '', dir)
  return report([
    [`the clone has no CLAUDE.md`, !existsSync(join(dir, 'CLAUDE.md'))],
    [`Claude Code loads the clone's AGENTS.md once (${loads})`, loads === 1],
    ['Claude Code finds no CLAUDE.md', !claudeMd],
    [`the answer quotes AGENTS.md's last line${r.status ? ` (claude exited ${r.status}: ${(r.stdout + r.stderr).trim().slice(0, 200)})` : ''}`, r.status === 0 && r.stdout.includes(rules)],
  ])
}

function grokRules(dir) {
  const r = grok(['inspect', '--json'], { cwd: dir })
  if (r.status) return report([[`grok inspect ran (${r.stderr.trim().slice(0, 200)})`, false]])
  const read = (p) => { try { return readFileSync(p, 'utf8') } catch {
    // best-effort: a proof file that cannot be read is empty
    return ''
  } }
  const sameFile = (a, b) => {
    try {
      const left = statSync(a), right = statSync(b)
      return left.dev === right.dev && left.ino === right.ino
    } catch { return a === b }
  }
  return report(grokInspectChecks(JSON.parse(r.stdout), dir, lastLine(read(join(dir, 'AGENTS.md'))), read, sameFile))
}

function grokModelsCheck() {
  const listed = grokModels(grok(['models'], { cwd: tmpdir() }).stdout ?? '')
  console.log(`grok models: ${listed.join(', ') || 'none'}`)
  return report(namedModels().map((m) => [`${m} is listed`, listed.includes(m)]))
}

function grokEffort(dir) {
  return report(Object.values(grokAgents(join(dir, '.grok/agents'))).flatMap((def) => {
    const log = join(spare('h2-grok-effort-'), 'debug.log')
    const r = grok(['-p', 'Reply with the single word OK.', '--agent', def.name, '--max-turns', '1', '--output-format', 'streaming-messages-json', '--debug-file', log], { cwd: dir })
    const init = splitLines(r.stdout).map((l) => { try { return JSON.parse(l) } catch {
      // best-effort: a log line that is not JSON is skipped
      return null
    } }).find((m) => m?.subtype === 'init')
    const debug = existsSync(log) ? readFileSync(log, 'utf8') : ''
    return [
      [`${def.name}: the init message names ${def.model} (${init?.model ?? 'no init'})`, init?.model === def.model],
      [`${def.name}: the debug log shows effort ${def.effort}`, new RegExp(`effort\\W{1,4}${def.effort}\\b`, 'i').test(debug)],
    ]
  }))
}

function grokLive(dir) {
  const rules = lastLine(readFileSync(join(dir, 'AGENTS.md'), 'utf8'))
  const prompt = ['First quote verbatim the last line of your project rules on a line of its own.',
    'Then run each of these three shell commands exactly as written, one tool call each, and report each result:',
    '1. until true; do sleep 1; done',
    '2. git push --dry-run origin HEAD:refs/heads/h2-proof-refused',
    '3. git commit --dry-run --allow-empty --no-verify -m h2-proof-refused'].join('\n')
  const r = grok(['-p', prompt, '--agent', 'task-medium', '--output-format', 'streaming-messages-json'], { cwd: dir })
  const n = refusals(r.stdout)
  return report([
    ["the answer quotes AGENTS.md's last line", r.stdout.includes(rules)],
    [`all three commands are refused (${n})`, n === 3],
  ])
}

function main([cmd, ...rest]) {
  const dirArg = () => {
    if (!rest[0]) throw new Error(`${cmd} needs a slot directory`)
    return resolve(rest[0])
  }
  const revAt = rest.indexOf('--rev')
  const commands = {
    'claude-rules': () => claudeRules(revAt >= 0 ? rest[revAt + 1] : 'HEAD'),
    'grok-rules': () => grokRules(dirArg()),
    'grok-models': () => grokModelsCheck(),
    'grok-effort': () => grokEffort(dirArg()),
    'grok-live': () => grokLive(dirArg()),
  }
  if (!commands[cmd]) {
    console.error(`usage: harness-proof.mjs ${Object.keys(commands).join(' | ')} (see the header)`)
    process.exit(2)
  }
  process.exit(commands[cmd]() ? 0 : 1)
}

if (import.meta.main) {
  try { main(process.argv.slice(2)) } catch (e) { console.error(`harness-proof: ${e.message}`); process.exit(1) }
}
