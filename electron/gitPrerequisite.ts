import { runCommand, type CommandResult, type RunCommandOptions } from './commandRunner'
import { hostPlatform } from './platform/host'

type Run = (command: string, args: string[], options?: RunCommandOptions) => Promise<CommandResult>

/** How long one prerequisite probe may take before it counts as missing. */
const probeTimeoutMs = 5000

/**
 * IN8: whether this Mac has the git that version history runs. On macOS the Command Line Tools
 * are checked first (`xcode-select -p`): without them `/usr/bin/git` is a stub that opens
 * Apple's install dialog, so it is run only once they are there. Git is not bundled.
 */
export async function gitPrerequisite(options: { platform?: NodeJS.Platform; run?: Run } = {}): Promise<{ available: boolean }> {
  const run = options.run ?? runCommand
  const signal = AbortSignal.timeout(probeTimeoutMs)
  if ((options.platform ?? hostPlatform()) === 'darwin') {
    const tools = await run('xcode-select', ['-p'], { signal })
    if (tools.code !== 0) return { available: false }
  }
  const git = await run('git', ['--version'], { signal })
  return { available: git.code === 0 }
}

/** IN8's "Install Command Line Tools": Apple's own installer, started only from that click. */
export function installCommandLineTools(options: { run?: Run } = {}): { ok: true } {
  void (options.run ?? runCommand)('xcode-select', ['--install'])
  return { ok: true }
}
