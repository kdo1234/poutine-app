/**
 * Direct CPython launch for the Python agent on Windows. There is no Seatbelt
 * helper here. The bridge is one loopback port (`POUTINE_BRIDGE_PORT`); the
 * token stays in the environment and never appears in argv.
 */
import { join } from 'node:path'
import { ensurePrivateDirectory } from '../../atomicWrite'
import { runMarkerEnvKey } from '../../openFileHolders'
import { sandboxChildEnv, type SandboxLaunchSpec } from '../../sandboxBroker'

export function windowsAgentLaunchSpec(
  runtime: { python: string; agentDir: string },
  options: { scratchDir: string; token: string; runId: string; bridgePort?: number; timeZone?: string; programArgs?: string[] },
): SandboxLaunchSpec {
  ensurePrivateDirectory(options.scratchDir)
  ensurePrivateDirectory(join(options.scratchDir, 'tmp'))
  const env = sandboxChildEnv({
    scratchDir: options.scratchDir,
    agentDir: runtime.agentDir,
    token: options.token,
    bridgePort: options.bridgePort,
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  })
  env[runMarkerEnvKey] = options.runId
  return {
    file: runtime.python,
    args: options.programArgs ?? ['-m', 'poutine_sandbox_agent'],
    env,
  }
}
