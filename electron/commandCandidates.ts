import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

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

/** The first installed candidate, else the bare name (left to PATH). */
export function firstAvailableCommand(command: string, exists: (path: string) => boolean = existsSync, home = homedir()): string {
  return commandCandidates(command, home).find((candidate) => exists(candidate)) ?? command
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
