import { runCommand, type CommandResult } from './commandRunner'
import { hostPlatform } from './platform/host'
import { nowDate } from '../src/domain/dateKeys'

/**
 * The quarantine attribute for a file the in-app browser downloaded (SC8). Electron does not
 * set it (measured: a download had none), so Poutine does, as Safari and Chrome do: Gatekeeper
 * then checks the file before it first opens. The value is `flags;hex seconds;agent;`.
 */
export function quarantineAttributeValue(now: Date, agent = 'Poutine') {
  return `0083;${Math.floor(now.getTime() / 1000).toString(16)};${agent};`
}

/** Marks a downloaded file quarantined (macOS only; elsewhere a no-op). Throws when xattr fails. */
export async function quarantineDownload(
  path: string,
  options: { platform?: NodeJS.Platform; run?: (command: string, args: string[]) => Promise<CommandResult>; now?: Date } = {},
) {
  if ((options.platform ?? hostPlatform()) !== 'darwin') return
  const result = await (options.run ?? runCommand)('/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantineAttributeValue(options.now ?? nowDate()), path])
  if (result.code !== 0) throw new Error(`Unable to quarantine ${path}: ${result.stderr.trim() || `xattr exited ${result.code}`}`)
}
