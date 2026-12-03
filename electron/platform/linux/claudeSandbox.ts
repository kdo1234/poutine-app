import type { CodingAgentSandbox } from '../../codingAgentDrive'
import { linuxBubblewrapArgs, linuxBubblewrapPath } from './confine'

/** Claude Code on Linux. The CLI is wrapped in bubblewrap. Copilot and Codex are not. */
export function linuxClaudeSandbox(): CodingAgentSandbox {
  return {
    wrap(binary, args, cwd, env, _mcpUrl) {
      return {
        command: linuxBubblewrapPath,
        args: linuxBubblewrapArgs({ command: binary, args, cwd, shareNet: true, readWrite: [cwd] }),
        cwd,
        env,
      }
    },
    close() {},
  }
}
