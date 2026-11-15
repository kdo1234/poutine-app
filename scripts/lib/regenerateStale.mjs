/**
 * The one owner of "which command regenerates what a generated check found stale" (RULE-2). The fail-fast
 * generated step (scripts/lib/failFast.mjs) names `npm run generated:fix`, and that command
 * (scripts/regenerate-stale.mjs) runs `runGeneratedFix` below over the same list the check uses
 * (`generatedChecks`, scripts/check-generated-artifacts.mjs).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runWithTimeout } from './runWithTimeout.mjs'
import { splitLines } from './splitLines.mjs'

export const generatedFixCommand = 'npm run generated:fix'

/** The generated checks no generator can fix: the hand fix to print. */
export const manualFixes = {
  'generated-headers:check': 'give the file its "Generated ... Do not edit" header, or rename a hand-written `generated*` file',
}

/** The generated checks whose generator is not a `<name>:generate|build|vendor` npm script. */
const commandFixes = {
  'config:check': ['npm', ['run', 'config:generate']],
  'sqlite:check': ['node', ['scripts/vendor-sqlite.mjs']],
}

/** The generators that feed another artifact run first: the bundles and Swift read the generated config. */
const generateFirst = ['config:check']

/** The `[command, args]` that regenerates what the generated check `script` found stale, or null when only a hand fix exists. */
export function generatorFor(script, scripts) {
  if (manualFixes[script]) return null
  if (commandFixes[script]) return commandFixes[script]
  const name = script.replace(/:check$/u, '')
  const generator = [`${name}:generate`, `${name}:build`, `${name}:vendor`, name].find((candidate) => scripts[candidate])
  return generator ? ['npm', ['run', generator]] : null
}

/** The sentence that names how to fix the generated check `script`. */
export function generatedFix(script, scripts) {
  if (manualFixes[script]) return manualFixes[script]
  return `run \`${generatedFixCommand}\` and stage the regenerated files`
}

/** The checks in the order `generated:fix` runs them: the ones other artifacts read first, the rest as listed. */
export function fixOrder(checks) {
  const first = (check) => generateFirst.indexOf(check[1].at(-1))
  return [...checks].sort((a, b) => (first(a) === -1 ? generateFirst.length : first(a)) - (first(b) === -1 ? generateFirst.length : first(b)))
}

/** Run `[command, args]` (ten minutes at most) and return `{ ok, text }` (stdout and stderr together). */
export async function runCommand([command, args], cwd = process.cwd()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regenerate-stale-'))
  const logPath = path.join(dir, 'out.txt')
  const fd = fs.openSync(logPath, 'w')
  try {
    const result = await runWithTimeout(command, args, { cwd, timeoutMs: 10 * 60_000, stdio: ['ignore', fd, fd] })
    return { ok: result.status === 0 && !result.timedOut, text: fs.readFileSync(logPath, 'utf8') }
  } finally {
    fs.closeSync(fd)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** The artifacts a generator reported writing (`Wrote <path>`; the shared writer prints `Unchanged <path>` for the rest). */
export function wroteLines(text) {
  return [...String(text).matchAll(/^Wrote (\S+)/gmu)].map((match) => match[1])
}

const tail = (text, lines = 15) => splitLines(String(text).trimEnd()).slice(-lines).join('\n')

/**
 * One pass over `checks` (`[command, args]`, the last arg the `*:check` script): each check that fails runs its
 * generator and is checked again. `run` takes `[command, args]` and resolves `{ ok, text }`.
 * @returns {Promise<{ ok: boolean, fixed: { script: string, written: string[] }[], failed: { script: string, reason: string, tail: string }[] }>}
 */
export async function runGeneratedFix({ checks, scripts, run = runCommand }) {
  const fixed = []
  const failed = []
  for (const check of fixOrder(checks)) {
    const script = check[1].at(-1)
    if ((await run(check)).ok) continue
    const generator = generatorFor(script, scripts)
    if (!generator) {
      failed.push({ script, reason: manualFixes[script] ?? 'no generator for this check', tail: '' })
      continue
    }
    const generated = await run(generator)
    if (!generated.ok) {
      failed.push({ script, reason: `its generator \`${generator.flat().join(' ')}\` failed`, tail: tail(generated.text) })
      continue
    }
    const again = await run(check)
    if (!again.ok) failed.push({ script, reason: 'still out of date after its generator ran', tail: tail(again.text) })
    else fixed.push({ script, written: wroteLines(generated.text) })
  }
  return { ok: failed.length === 0, fixed, failed }
}

/** The lines `generated:fix` prints: what changed, then each failure. */
export function generatedFixReport({ fixed, failed }) {
  if (fixed.length === 0 && failed.length === 0) return ['generated:fix: every generated artifact is up to date; nothing written']
  return [
    ...fixed.flatMap(({ script, written }) => [`regenerated ${script.replace(/:check$/u, '')}${written.length ? `: ${written.join(', ')}` : ''}`]),
    ...failed.flatMap(({ script, reason, tail: output }) => [`FAILED ${script}: ${reason}`, ...(output ? splitLines(output).map((line) => `  ${line}`) : [])]),
    ...(fixed.length ? ['stage the regenerated files'] : []),
  ]
}
