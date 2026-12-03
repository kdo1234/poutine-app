/**
 * `claude setup-token` on a pseudo-terminal (the helper's `pty` stage,
 * mac/SandboxHelper PseudoTerminal.swift). The CLI prints nothing without a
 * terminal. On one it prints a welcome, the authorize URL (an OSC-8 hyperlink
 * around ANSI-styled text), then waits for the code the browser shows; after
 * the code it prints a long-lived token. This module builds the helper argv
 * (secrets in an owner-only env file, never argv: SEC-4) and reads the URL and
 * the token out of the terminal bytes. It is not the sandbox: the program runs
 * unconfined, with only the environment named here.
 */
import { dirname } from 'node:path'
import { assertCredentialsNotInArgv, secretEnvFileArgs } from './secretEnv'
import { hostPlatform } from './platform/host'
import { findClaudeOAuthToken, redactSignInSecrets } from '../src/domain/codingAgentSignIn'
import { markdownTextLines } from '../src/domain/markdownLineEndings'
import { capShownText } from '../src/domain/visibleText'

/** The sign-in hosts the authorize URL may name. Anything else is never opened. */
const signInHosts = new Set(['claude.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com'])

/** OSC (`ESC ] … BEL` or `ESC ] … ESC \`), CSI (`ESC [ …`), and the other two-byte escapes. */
// eslint-disable-next-line no-control-regex -- terminal escape sequences are what this reads
const osc = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/gu
// eslint-disable-next-line no-control-regex -- terminal escape sequences are what this reads
const csi = /\u001b\[[0-?]*[ -/]*[@-~]/gu
// eslint-disable-next-line no-control-regex -- terminal escape sequences are what this reads
const otherEscape = /\u001b[@-Z\\-_78=>]/gu
// eslint-disable-next-line no-control-regex -- terminal escape sequences are what this reads
const osc8Target = /\u001b\]8;[^;\u0007\u001b]*;([^\u0007\u001b]+)(?:\u0007|\u001b\\)/gu

/** The terminal's text: each escape becomes one space (a cursor move stands for a gap), carriage returns go. */
export function terminalText(raw: string): string {
  return raw.replace(osc, ' ').replace(csi, ' ').replace(otherEscape, ' ').replace(/\r/gu, '')
}

function allowedSignInUrl(candidate: string): string | null {
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    // best-effort: a fragment that does not parse is not the sign-in page
    return null
  }
  if (url.protocol !== 'https:' || !signInHosts.has(url.hostname) || !url.pathname.includes('/oauth/authorize')) return null
  return url.toString()
}

/** The authorize URL: the first OSC-8 link target, else the first URL in the plain text. Only a Claude sign-in host. */
export function claudeSignInUrl(raw: string): string | null {
  for (const match of raw.matchAll(osc8Target)) {
    const url = allowedSignInUrl(match[1] ?? '')
    if (url) return url
  }
  // Only a URL the CLI finished writing: one a later read would still extend is never opened.
  for (const match of terminalText(raw).matchAll(/https:\/\/\S+(?=\s)/gu)) {
    const url = allowedSignInUrl(match[0])
    if (url) return url
  }
  return null
}

/** The token `setup-token` printed after the code, or null. */
export function claudeSetupTokenResult(raw: string): string | null {
  return findClaudeOAuthToken(terminalText(raw))
}

/** A short reason from the CLI's last error line, with anything token-shaped removed. */
export function claudeSetupTokenFailure(raw: string): string | null {
  const lines = markdownTextLines(terminalText(raw)).map((line) => line.replace(/\s+/gu, ' ').trim()).filter(Boolean)
  const line = [...lines].reverse().find((candidate) => /error|invalid|failed|expired/iu.test(candidate))
  // The CLI's own retry key is not ours: a new Sign in retries. Lines hold single spaces, so one optional space goes with it.
  return line ? capShownText(redactSignInSecrets(line.replace(/ ?Press Enter to retry\.?/iu, '')), 240) : null
}

/** Names the helper may pass in argv: no credential can hide in one. */
const publicKeys = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'TERM', 'TZ', 'BROWSER',
  'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_TMPDIR', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
])

export type ClaudeSetupTokenLaunch = { file: string; args: string[]; cwd: string }

/**
 * Helper argv for `claude setup-token` on a pseudo-terminal. `env` is the network and locale
 * environment (proxies, CA files, locale). The CLI's home, config and temp folders are the
 * scratch folder, so nothing is written to the user's own `~/.claude`, and `BROWSER` is a
 * no-op so main opens the sign-in page through its external-open owner. A proxy URL can
 * carry a password, so every name outside `publicKeys` goes in the owner-only env file.
 */
export function claudeSetupTokenLaunch(options: {
  helper: string
  binary: string
  scratch: string
  env: Record<string, string>
  wallSeconds: number
}): ClaudeSetupTokenLaunch {
  // The helper's pty stage and the no-op BROWSER are the Mac's; Claude Code runs only in the Mac app (claudeSandboxSupported).
  if (hostPlatform() !== 'darwin') throw new Error('Claude Code sign-in is not available on this device.')
  const env: Record<string, string> = {
    ...options.env,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: options.scratch,
    TMPDIR: options.scratch,
    CLAUDE_CONFIG_DIR: options.scratch,
    CLAUDE_CODE_TMPDIR: options.scratch,
    BROWSER: '/usr/bin/true',
    TERM: 'xterm-256color',
  }
  const publicEnv: Record<string, string> = {}
  const secretEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Z_][A-Z0-9_]*$/u.test(key)) continue
    if (publicKeys.has(key) || key.startsWith('LC_')) publicEnv[key] = value
    else secretEnv[key] = value
  }
  const args = [
    'pty',
    '--runtime', dirname(options.binary),
    '--scratch', options.scratch,
    '--wall-seconds', String(options.wallSeconds),
    ...secretEnvFileArgs(options.scratch, secretEnv),
  ]
  for (const [key, value] of Object.entries(publicEnv)) args.push('--env', `${key}=${value}`)
  args.push('--', options.binary, 'setup-token')
  assertCredentialsNotInArgv(args, Object.values(secretEnv))
  return { file: options.helper, args, cwd: options.scratch }
}
