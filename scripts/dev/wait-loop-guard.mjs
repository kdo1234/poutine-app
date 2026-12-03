#!/usr/bin/env node
// scripts/dev/wait-loop-guard.mjs - the one PreToolUse hook (wired in .claude/settings.json for Bash and the
// file tools): refuses hand-written wait loops, and every command or file write scripts/dev/deny-guard.mjs
// denies (git push, --no-verify, core.hooksPath, pkill/killall, the Poutine app data, the Keychain,
// .git/hooks). Both harnesses run this one hook: Claude Code passes
// {"tool_input":{"command":"..."}} on stdin, and Grok, which runs .claude/settings.json hooks and maps
// Bash to its run_terminal_command, passes {"toolName":"run_terminal_command","toolInput":{"command":"..."}}.
//
// Refused: an until/while loop that sleeps, and any `pgrep -f` used in an until/while condition. Both have
// left loops that never end (pgrep -f matches the loop's own shell). Allowed: wait-for, bounded
// `for i in $(seq ...)` loops, `while read` loops that don't sleep, and loop text inside heredocs (scripts
// being written to a file). A refusal is explicit, because Grok's hooks fail open: exit 2, the reason on
// stderr (Claude Code) and {"decision":"deny"} on stdout (Grok). Bad input exits 0. The settings command
// is `python3 scripts/dev/wait-loop-guard.py` (sh and Windows PowerShell both run it). That script runs this
// file and exits 2 when the guard cannot run (no node, no script).
import { readFileSync } from 'node:fs'
import { denyReason } from './deny-guard.mjs'
import { stripHeredocs } from './heredocScan.mjs'

/** The shell command of a PreToolUse event from either harness, or null when it carries none. */
export function hookCommand(event) {
  const command = event?.tool_input?.command ?? event?.toolInput?.command
  return typeof command === 'string' ? command : null
}

/** The refusal reason for a shell command, or null when the command may run. */
export function waitLoopReason(cmd) {
  if (cmd.includes('wait-for')) return null
  // Drop heredoc bodies: text written to a file is not run here.
  const body = stripHeredocs(cmd)
  const loop = /\b(until|while)\b(.*?)\bdo\b(.*?)\bdone\b/s.exec(body)
  if (loop && loop[2].includes('pgrep -f')) return 'a wait on `pgrep -f <text>` matches its own shell (the text is in its command line) and never ends'
  if (loop && /\bsleep\b/.test(loop[3])) return 'hand-written until/while sleep loops have left waits that never end'
  return null
}

const refusal = (message) => ({ status: 2, stderr: `${message}\n`, stdout: `${JSON.stringify({ decision: 'deny', reason: message })}\n` })

/** The hook's answer for the event text it reads on stdin: its exit status, stderr and stdout. */
export function hookAnswer(input) {
  let event
  try { event = JSON.parse(input) } catch { return { status: 0, stdout: '', stderr: '' } }
  const denied = denyReason(event)
  if (denied) return refusal(`Refused: ${denied}.`)
  const cmd = hookCommand(event)
  const reason = cmd === null ? null : waitLoopReason(cmd)
  if (!reason) return { status: 0, stdout: '', stderr: '' }
  return refusal(`Refused: ${reason}. Wait with scripts/dev/wait-for.sh instead: `
    + '`scripts/dev/wait-for.sh --pid <pid> --max <seconds>` (find the PID once, check it, then wait on it) or '
    + '`scripts/dev/wait-for.sh --line <regex> --file <log> --max <seconds>`. It stops at the limit and says why. '
    + 'Or run the command with run_in_background and act on its notification. '
    + "After a tool timeout, read the first wait's output; do not start a second wait.")
}

function main() {
  let input
  try { input = readFileSync(0, 'utf8') } catch { process.exit(0) }
  const answer = hookAnswer(input)
  process.stderr.write(answer.stderr)
  process.stdout.write(answer.stdout)
  process.exit(answer.status)
}
if (import.meta.main) main()
