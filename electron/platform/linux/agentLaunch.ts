/**
 * CPython launch for the Python agent on Linux, inside bubblewrap, with the Mac sandbox's rules:
 * no network at all (its own empty network namespace), the bridge as the socket the broker hands
 * it on fd 3, no system programs, no namespaces of its own, and per-run limits (CPU time and file
 * size by prlimit; memory and process count watched by the app, linux/runLimits.ts). The token
 * stays in the environment and never appears in argv. The vault is not the scratch directory.
 */
import { dirname, join } from 'node:path'
import { bytesPerMebibyte } from '../../../src/domain/limits'
import { ensurePrivateDirectory } from '../../atomicWrite'
import { runMarkerEnvKey } from '../../openFileHolders'
import { sandboxChildEnv, sandboxDefaultLimits, type SandboxLaunchSpec, type SandboxLimits } from '../../sandboxBroker'
import { linuxRunWatch } from './runLimits'
import { linuxBubblewrapArgs, linuxBubblewrapPath } from './confine'

export const linuxPrlimitPath = '/usr/bin/prlimit'

export function linuxAgentLaunchSpec(
  runtime: { python: string; agentDir: string },
  options: { scratchDir: string; token: string; runId?: string; limits?: SandboxLimits; timeZone?: string; programArgs?: string[] },
): SandboxLaunchSpec {
  ensurePrivateDirectory(options.scratchDir)
  ensurePrivateDirectory(join(options.scratchDir, 'tmp'))
  const env = sandboxChildEnv({
    scratchDir: options.scratchDir,
    agentDir: runtime.agentDir,
    token: options.token,
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  })
  if (options.runId) env[runMarkerEnvKey] = options.runId
  const limits = options.limits ?? sandboxDefaultLimits
  const programArgs = options.programArgs ?? ['-m', 'poutine_sandbox_agent']
  return {
    // prlimit sets the rlimits and becomes bubblewrap; every process of the run inherits them.
    file: linuxPrlimitPath,
    args: [
      `--cpu=${limits.cpuSeconds}`,
      `--fsize=${limits.maxFileMb * bytesPerMebibyte}`,
      '--',
      linuxBubblewrapPath,
      ...linuxBubblewrapArgs({
      command: runtime.python,
      args: programArgs,
      cwd: options.scratchDir,
      shareNet: false,
      systemPrograms: false,
      sealed: true,
      // The prefix holds lib/ beside bin/. Binding only the binary's directory
      // leaves this CPython unable to import encodings inside the sandbox.
      readOnly: [dirname(dirname(runtime.python)), runtime.agentDir],
      readWrite: [options.scratchDir],
      }),
    ],
    env,
    watch: linuxRunWatch(limits),
  }
}
