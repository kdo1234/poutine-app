/**
 * Sign-in state of the three chat coding agents (Settings → Coding agents).
 * Main answers it (electron/codingAgentSignIn.ts) with names and login names
 * only: a token never crosses to the renderer (SEC-1).
 *
 * - Claude Code runs inside the macOS sandbox, which cannot read the Keychain
 *   login `claude auth login` saves. A run is signed in only through a token
 *   saved in Poutine (Sign in runs `claude setup-token`) or an exported
 *   environment login.
 * - GitHub Copilot keeps its own CLI login (`~/.copilot`, or `gh`). A GitHub
 *   token saved in Poutine is passed to its runs as `COPILOT_GITHUB_TOKEN`.
 * - OpenAI Codex keeps its own CLI login (`~/.codex`): Sign in and Sign out run
 *   the bundled `codex login` and `codex logout`.
 */
import { codingAgentLabel, type CodingAgentId } from './codingAgentHarness'
import type { DeviceClass } from './deviceClass'

/** Which agents take a token pasted into Settings. */
export type CodingAgentTokenAgent = 'claude-code' | 'copilot'

export function codingAgentTakesToken(agent: CodingAgentId): agent is CodingAgentTokenAgent {
  return agent === 'claude-code' || agent === 'copilot'
}

export type CodingAgentSignInStatus = {
  agent: CodingAgentId
  state: 'signed-in' | 'signed-out' | 'unknown'
  /** Where a run's login comes from: a token saved in Poutine, an exported variable, or the agent's own CLI login. */
  via?: 'poutine' | 'environment' | 'cli'
  /** The account a probe named (a GitHub login, or "ChatGPT" for Codex). Never a token. */
  account?: string
  /** The exported variable a run uses, by name. */
  variable?: string
  /** A token is saved in Poutine for this agent. */
  tokenSaved: boolean
}

/** The status sentence of one agent's row. */
/**
 * GitHub's page for a new fine-grained personal access token. Copilot CLI takes a fine-grained token
 * with the "Copilot Requests" account permission; it refuses classic `ghp_` tokens.
 */
export const copilotTokenPageUrl = 'https://github.com/settings/personal-access-tokens/new'

/** What the Copilot row says next to its Get a token button. */
export const copilotTokenHint = 'On GitHub, create a fine-grained token, add the Copilot Requests account permission, then paste the token here.'

export function codingAgentSignInSummary(status: CodingAgentSignInStatus): string {
  if (status.state === 'unknown') return 'Unknown'
  if (status.state === 'signed-out') return 'Signed out'
  // Codex names how it signed in (ChatGPT), not a person.
  if (status.account) return status.agent === 'codex' ? `Signed in with ${status.account}` : `Signed in as ${status.account}`
  if (status.via === 'poutine') return 'Signed in with a token saved in Poutine'
  if (status.via === 'environment') return status.variable ? `Signed in through ${status.variable}` : 'Signed in through the environment'
  return 'Signed in'
}

/** The second line of a row: where the login lives, and what Sign out changes. `host` defaults to the Mac, whose sentence names the sandbox and the Keychain. */
export function codingAgentSignInDetail(status: CodingAgentSignInStatus, host: DeviceClass = 'mac'): string {
  const label = codingAgentLabel(status.agent)
  if (status.state === 'signed-in' && status.via === 'environment') {
    return `${label} uses a login exported in the environment the app started from. A saved token is used only when none is exported.`
  }
  switch (status.agent) {
    case 'claude-code':
      if (host !== 'mac') return 'Sign in saves a long-lived token on this device. Runs use that token.'
      return 'Claude Code runs inside the macOS sandbox, which cannot use the Claude login saved in your Keychain. Sign in saves a long-lived token in Poutine.'
    case 'copilot':
      return status.tokenSaved
        ? 'Runs use the GitHub token saved in Poutine.'
        : 'Runs use your own Copilot CLI or gh login. A GitHub token with Copilot access saved here is used instead.'
    case 'codex':
      return 'Runs use your own Codex CLI login. Sign in and Sign out change that login.'
  }
}

/** The shape `claude setup-token` prints: `sk-ant-oat01-` and its base64url body. */
const claudeOAuthTokenPattern = /sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}/u

export function findClaudeOAuthToken(text: string): string | null {
  return claudeOAuthTokenPattern.exec(text)?.[0] ?? null
}

export function isClaudeOAuthToken(value: string): boolean {
  const found = findClaudeOAuthToken(value)
  return found !== null && found === value
}

/** Removes anything shaped like a Claude token or a GitHub token from text shown to the user. */
export function redactSignInSecrets(text: string): string {
  return text
    .replace(/sk-ant-[A-Za-z0-9_-]+/gu, '[token]')
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/gu, '[token]')
}
