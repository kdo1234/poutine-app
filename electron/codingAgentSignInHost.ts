/**
 * Main's wiring of coding-agent sign-in (electron/codingAgentSignIn.ts): the
 * pinned binaries, the sandbox helper's `pty` stage for `claude setup-token`,
 * the bundled Codex CLI run as the user's own CLI, and the Copilot SDK's auth
 * status. Kept out of electron/main.ts so main only names its owners.
 */
import { mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentScratchPrefix, claudeScratchPrefix } from './agentScratchSweep'
import { removeTree } from './atomicWrite'
import { claudeSetupTokenLaunch } from './claudeSetupToken'
import { claudeCodeExecutablePath, codexCliExecutablePath } from './codingAgentBinaries'
import { copilotAuthStatus } from './codingAgentDrive'
import { codingAgentNetworkEnv } from './codingAgentEnv'
import { createCodingAgentSignIn, type CodingAgentSignInDeps } from './codingAgentSignIn'
import { runCommand } from './commandRunner'
import { spawnSupervised } from './processSupervisor'
import { withTelemetryOff } from './telemetryOffEnv'
import type { CodingAgentId } from '../src/domain/codingAgentHarness'

/** The helper's own limit on one `setup-token`: the browser step and the pasted code. */
const setupTokenWallSeconds = 900

export function createCodingAgentSignInHost(options: {
  store: CodingAgentSignInDeps['store']
  /** The sandbox helper binary (`PoutineSandboxHelper`). */
  helper: () => string
  /** A run's allowlisted environment for one agent, with the corporate network added. */
  agentEnv: (agent: CodingAgentId) => Promise<Record<string, string>>
  /** The network and locale environment a sign-in CLI gets, with the corporate network added for `url`. */
  networkEnv: (env: Record<string, string>, url: string) => Promise<Record<string, string>>
  openBrowser: (url: string) => Promise<void>
}) {
  return createCodingAgentSignIn({
    store: options.store,
    agentEnv: options.agentEnv,
    openBrowser: options.openBrowser,
    async startClaudeSetupToken(signal) {
      const binary = claudeCodeExecutablePath()
      const env = await options.networkEnv(codingAgentNetworkEnv(process.env), 'https://platform.claude.com')
      // The Claude scratch prefix: the startup sweep removes it if the app dies mid sign-in.
      const scratch = mkdtempSync(join(tmpdir(), agentScratchPrefix(claudeScratchPrefix)))
      try {
        const launch = claudeSetupTokenLaunch({ helper: options.helper(), binary, scratch, env, wallSeconds: setupTokenWallSeconds })
        // The helper relays the terminal; its environment is only what the launch names.
        const child = spawnSupervised('coding-agent', launch.file, launch.args, {
          cwd: launch.cwd,
          env: withTelemetryOff({}),
          stdio: ['pipe', 'pipe', 'pipe'],
          signal,
        })
        child.once('exit', () => { void removeTree(scratch) })
        child.once('error', () => { void removeTree(scratch) })
        child.stderr.resume()
        return child
      } catch (error) {
        void removeTree(scratch)
        throw error
      }
    },
    async runCodex(args, runOptions) {
      return runCommand(codexCliExecutablePath(), args, {
        userCliEnv: await options.agentEnv('codex'),
        cwd: homedir(),
        timeoutMs: runOptions.timeoutMs,
        allowFailure: true,
        ...(runOptions.signal ? { signal: runOptions.signal } : {}),
      })
    },
    copilotAuthStatus: (env) => copilotAuthStatus(env, homedir()),
  })
}
