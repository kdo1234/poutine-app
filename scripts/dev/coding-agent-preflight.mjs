#!/usr/bin/env node
// scripts/dev/coding-agent-preflight.mjs - before testing Poutine chat's coding agents by hand, checks that each
// pinned binary the app bundles is present and that its own login is in place, using the same binary the app
// spawns (electron/codingAgentBinaries.ts). One PASS/FAIL/WARN line per check, each FAIL with its fix; exit 1 on
// any FAIL. Guide: docs/testing-coding-agents.md.
//
//   node scripts/dev/coding-agent-preflight.mjs [--live]
//
// --live also sends a one-word prompt through the bundled Claude Code and Copilot binaries (a few tokens each).
// It never reads the Keychain or the app's secret store: Copilot's login is asked of its SDK, Codex's of its CLI.
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runWithTimeout } from '../lib/runWithTimeout.mjs'
import { splitLines } from '../lib/splitLines.mjs'

const repoRoot = resolve(import.meta.dirname, '../..')
const live = process.argv.includes('--live')
const arch = process.arch
const nm = (...parts) => join(repoRoot, 'node_modules', ...parts)
const bin = {
  claude: nm('@anthropic-ai', `claude-agent-sdk-darwin-${arch}`, 'claude'),
  copilot: nm('@github', `copilot-sdk-darwin-${arch}`, 'prebuilds', `darwin-${arch}`, 'copilot-runtime'),
  codex: nm('@openai', `codex-darwin-${arch}`, 'vendor', arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin', 'bin', 'codex'),
}
let failed = false
/** The first n characters of a message, for one report line. */
const clip = (text, n) => String(text).slice(0, n)
const line = (status, name, detail) => {
  if (status === 'FAIL') failed = true
  console.log(`${status.padEnd(4)} ${name}${detail ? ` - ${detail}` : ''}`)
}
/** Runs a command under the scripts' timeout owner and returns its combined output. */
async function run(command, args, { timeoutMs = 60_000, cwd = repoRoot } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-preflight-'))
  const file = join(dir, 'out.txt')
  const fd = openSync(file, 'w')
  try {
    await runWithTimeout(command, args, { timeoutMs, cwd, stdio: ['ignore', fd, fd], log: () => undefined })
  } finally {
    closeSync(fd)
  }
  const out = readFileSync(file, 'utf8')
  rmSync(dir, { recursive: true, force: true })
  return out
}

for (const [id, path] of Object.entries(bin)) {
  if (existsSync(path)) line('PASS', `${id} binary`, path.slice(repoRoot.length + 1))
  else line('FAIL', `${id} binary`, 'missing: run `npm install`')
}

// Claude Code: the app runs it inside the macOS sandbox, which cannot reach the Keychain where `claude auth login`
// keeps its login. A run gets a login from the environment the app starts with, else the token Settings → Coding
// agents → Claude Code → Sign in saved (encrypted in the app's secret store, which this script cannot read).
const claudeEnvLogin = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'].find((k) => process.env[k])
if (claudeEnvLogin) line('PASS', 'claude login', `${claudeEnvLogin} is set: start the app from this shell`)
else line('WARN', 'claude login', 'no login exported: sign in from Settings → Coding agents → Claude Code → Sign in (the row says "Signed in with a token saved in Poutine")')

// Copilot: the SDK's getAuthStatus on a client over the bundled runtime, as the app's drive does.
if (existsSync(bin.copilot)) {
  let stage = 'copilot login'
  try {
    const { CopilotClient } = await import('@github/copilot-sdk')
    const client = new CopilotClient({ connection: { kind: 'stdio', path: bin.copilot }, workingDirectory: repoRoot, enableRemoteSessions: false, useLoggedInUser: true })
    try {
      await client.start()
      const auth = await client.getAuthStatus()
      if (auth?.isAuthenticated) line('PASS', 'copilot login', auth.login ?? auth.authType ?? 'signed in')
      else line('WARN', 'copilot login', 'no CLI or gh login: save a GitHub token with Copilot access in Settings → Coding agents → GitHub Copilot (this script cannot see it), or `gh auth login`')
      if (live && auth?.isAuthenticated) {
        stage = 'copilot live prompt'
        const session = await client.createSession({ workingDirectory: repoRoot })
        const reply = await session.sendAndWait({ prompt: 'Reply with exactly the word: ready' }, 90_000)
        const text = reply?.data?.content ?? ''
        line(/ready/i.test(text) ? 'PASS' : 'FAIL', 'copilot live prompt', clip(text, 80) || 'no reply')
        await session.disconnect?.()
      }
    } finally {
      try {
        await client.stop()
      } catch (error) {
        line('WARN', 'copilot stop', clip(error?.message ?? error, 120))
      }
    }
  } catch (error) {
    const why = clip(error?.message ?? error, 200)
    const fix = /authoriz|credential/i.test(why) ? ' (the account has no active Copilot plan, or the login is stale: check `gh api /copilot_internal/user` access_type_sku, turn Copilot on at github.com/settings/copilot, or `npx -y @github/copilot` then /login)' : ''
    line('FAIL', stage, `${why}${fix}`)
  }
}

// The environment login wins over the Keychain one, so this run proves the login the app will hand the sandbox.
if (live && claudeEnvLogin && existsSync(bin.claude)) {
  const out = await run(bin.claude, ['-p', 'Reply with exactly the word: ready', '--max-turns', '1'], { timeoutMs: 120_000 })
  line(/ready/i.test(out) ? 'PASS' : 'FAIL', 'claude live prompt', clip(out.trim(), 120))
}

// Codex: the bundled CLI's own `codex login status`, as Settings → Coding agents reads it.
const codexKey = process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY
const codexStatus = codexKey || !existsSync(bin.codex) ? '' : await run(bin.codex, ['login', 'status'], { timeoutMs: 20_000 })
const codexLogin = codexKey ? 'an API key is exported' : clip(/Logged in using [^\n-]+/u.exec(codexStatus)?.[0]?.trim() ?? '', 60)
line(codexLogin ? 'PASS' : 'WARN', 'codex login', codexLogin || 'optional: Settings → Coding agents → OpenAI Codex → Sign in, if you want to test Codex too')

// Grok is not a Poutine coding agent (src/domain/harnessRegistry.ts lists Claude Code, Copilot, Codex).
line('WARN', 'grok', 'not an in-app coding agent; only usable as an OpenAI-compatible chat model (docs/testing-coding-agents.md)')

const devStatus = await run(process.execPath, [join(repoRoot, 'scripts/dev-server-manager.mjs'), 'status'])
line('INFO', 'dev app', splitLines(devStatus.trim())[0])
console.log(failed ? '\nFix the FAIL lines, then rerun.' : '\nReady: follow docs/testing-coding-agents.md.')
process.exit(failed ? 1 : 0)
