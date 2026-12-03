import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { desktopToolPath } from './platform/desktopFeatures'
import { hostPlatform } from './platform/host'
import { featureOwner } from './platform/owner'

/** Where a command-line tool may be installed (user, Homebrew, system), then its bare name for PATH lookup. */
function commandCandidates(command: string, home = homedir()): string[] {
  return [
    join(home, '.local/bin', command),
    `/opt/homebrew/bin/${command}`,
    `/usr/local/bin/${command}`,
    `/usr/bin/${command}`,
    `/bin/${command}`,
    command,
  ].filter((candidate, index, candidates) => candidates.indexOf(candidate) === index)
}

function macFirstAvailableCommand(command: string, exists: (path: string) => boolean, home: string): string {
  return commandCandidates(command, home).find((candidate) => exists(candidate)) ?? command
}

/** Recorded audio is converted with the Windows ffmpeg.exe. The Mac candidate list is not consulted. */
function windowsFirstAvailableCommand(command: string, exists: (path: string) => boolean, _home: string): string {
  if (command !== 'ffmpeg') return command
  return desktopToolPath('ffmpeg', exists, 'win32') ?? command
}

/** The first installed candidate, else the bare name (left to PATH). Darwin uses the Mac list. Windows uses the Windows tool path. */
export function firstAvailableCommand(
  command: string,
  exists: (path: string) => boolean = existsSync,
  home = homedir(),
  platform: NodeJS.Platform = hostPlatform(),
): string {
  const resolve = featureOwner(platform, { darwin: macFirstAvailableCommand, win32: windowsFirstAvailableCommand })
  return resolve ? resolve(command, exists, home) : command
}

/**
 * Directories from `commandCandidates`, then the inherited PATH. The separator
 * is `path.delimiter` (`:` on Mac, `;` on Windows). A colon join splits `C:\…` (WN9).
 */
export function toolSearchPath(inherited = '', home = homedir(), pathDelimiter = delimiter): string {
  const dirs = commandCandidates('tool', home)
    .filter((candidate) => candidate !== 'tool')
    .map((candidate) => dirname(candidate))
  return [...dirs, inherited].filter(Boolean).join(pathDelimiter)
}
