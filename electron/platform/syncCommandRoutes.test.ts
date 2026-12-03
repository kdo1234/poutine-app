import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { syncHelperCommandNames } from '../../src/platform/nativeContracts.generated'
import { isGitRemoteConflictCommand } from '../gitRemoteConflicts'
import { syncCommandRoute, syncCommandRoutes } from './syncCommandRoutes'

const programSource = (file: string) => readFileSync(join(process.cwd(), 'swift/PoutineGitCore/Sources/PoutineGitRemote', file), 'utf8')

/** The names `PoutineGitRemote` answers: its own `name == "x"` and `case "x"` lines, and the conflict set. */
function programCommands() {
  const main = programSource('main.swift')
  const perform = main.slice(main.indexOf('func perform('), main.indexOf('Remote Sync does not know that command.'))
  const round = [...perform.matchAll(/name == "([a-z_]+)"|^\s*case ((?:"[a-z_]+"(?:, )?)+):/gmu)]
    .flatMap((match) => (match[1] ? [match[1]] : [...match[2]!.matchAll(/"([a-z_]+)"/gu)].map((name) => name[1]!)))
  const names = programSource('ConflictCommands.swift').match(/static let names: Set<String> = \[([^\]]*)\]/u)![1]!
  return { round: new Set(round), conflicts: new Set([...names.matchAll(/"([a-z_]+)"/gu)].map((match) => match[1]!)) }
}

const routedTo = (route: string, platform: 'linux' | 'win32') =>
  syncHelperCommandNames.filter((command) => syncCommandRoute(command, platform) === route).sort()

describe('the desktop sync command routes (PORT-2)', () => {
  it('names every command in the helper contract and no other', () => {
    expect(Object.keys(syncCommandRoutes).sort()).toEqual([...syncHelperCommandNames].sort())
  })

  it('sends every command to the Mac helper on a Mac', () => {
    expect(routedTo('lan-helper', 'linux')).toEqual([])
    expect(syncHelperCommandNames.map((command) => syncCommandRoute(command, 'darwin'))).toEqual(syncHelperCommandNames.map(() => 'lan-helper'))
  })

  it.each(['linux', 'win32'] as const)('routes to the Git program on %s exactly the commands it answers', (platform) => {
    const program = programCommands()
    expect(routedTo('git-remote', platform)).toEqual([...program.round].sort())
    expect(routedTo('git-conflicts', platform)).toEqual([...program.conflicts].sort())
  })

  it.each(['linux', 'win32'] as const)('routes to the conflict inbox on %s exactly the commands main can finish there', (platform) => {
    expect(routedTo('git-conflicts', platform)).toEqual(syncHelperCommandNames.filter(isGitRemoteConflictCommand).sort())
  })

  it('refuses a name the contract does not have rather than dropping it', () => {
    expect(syncCommandRoute('not_a_command', 'linux')).toBe('unsupported')
  })
})
