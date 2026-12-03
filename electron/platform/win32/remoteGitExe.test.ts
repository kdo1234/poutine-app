import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect } from 'vitest'
import { gitBin } from '../../../scripts/lib/gitBin.mjs'
import { serializeVaultSettings } from '../../../src/services/vaultSettings'
import { parseVaultSettings } from '../../../src/services/vaultSettingsRead'
import { itUnlessMissing, itOnOs } from '../../../src/test/skipPolicy'
import { useTempDirs } from '../../../src/test/tempDirs'
import { hostPlatform } from '../host'
import { remoteGitFor } from '../desktopFeatures'
import { dispatchGitCall, readHostProperty } from './remoteGitCall'
import { runWindowsRemoteSyncRound } from './remoteSyncRound'
import { runGitRemoteProcess } from './remoteGitSession'
import { syncHelperCommandNames } from '../../../src/platform/nativeContracts.generated'
import { syncCommandRoute } from '../syncCommandRoutes'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-remote-exe-', { until: 'all' })

/**
 * The other remote-sync tests use a Node stand-in for the executable. This one runs the real
 * `PoutineGitRemote`, which is how a read that never returns on an open Windows pipe, a
 * refused `C:\` remote path, and a command the program does not know, are seen.
 */
describe('the built PoutineGitRemote', () => {
  const owner = remoteGitFor(hostPlatform())
  const exe = owner?.executablePath() ?? null
  const missing = !exe || !existsSync(exe)

  const itWithBuiltExe = owner ? itUnlessMissing(missing ? 'a built PoutineGitRemote' : null) : itOnOs(['win32', 'linux'], 'runs the built PoutineGitRemote')
  itWithBuiltExe('pushes a vault to a bare repository, then opens it as a shared vault', async () => {
    const root = temp.make()
    const git = (cwd: string, ...args: string[]) => execFileSync(gitBin, ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }).trim()
    const bare = join(root, 'remote.git')
    const vault = join(root, 'vault')
    mkdirSync(bare)
    mkdirSync(join(vault, 'settings'), { recursive: true })
    git(bare, 'init', '--bare', '-b', 'main')
    writeFileSync(join(vault, 'settings', 'settings.yaml'), serializeVaultSettings({ ...parseVaultSettings(''), vaultId: 'vault_exe', createdAt: '2026-11-25T00:00:00.000Z', name: 'Exe' }))
    git(vault, 'init', '-b', 'main')
    git(vault, 'config', 'core.autocrlf', 'false')
    git(vault, 'add', '-A')
    git(vault, 'commit', '-m', 'first')

    const round = (command: 'remote_sync_push' | 'remote_clone', repoPath: string) => runWindowsRemoteSyncRound({
      command,
      repoPath,
      remoteUrl: bare,
      deviceId: 'device-a',
      ...(exe ? { file: exe } : {}),
      answer: async (request) => request.op === 'property'
        ? readHostProperty(request.global ?? '', request.name ?? '')
        : dispatchGitCall(request.global ?? '', request.method ?? '', request.args ?? [], () => { throw new Error('this round needs no resolver') }),
    })
    const result = await round('remote_sync_push', vault)

    expect(result.status, result.message).toBe('complete')
    expect(git(bare, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'main'))

    // Open shared vault: the folder does not exist yet, and the answer names the vault.
    const copy = join(root, 'copy')
    const cloned = await round('remote_clone', copy)
    expect(cloned, cloned.message).toMatchObject({ status: 'complete', errorCode: 'cloned', vaultId: 'vault_exe' })
    expect(git(copy, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'main'))
  })

  const routed = syncHelperCommandNames.filter((command) => ['git-remote', 'git-conflicts'].includes(syncCommandRoute(command, hostPlatform())))
  const asks = owner ? routed : syncHelperCommandNames.filter((command) => syncCommandRoute(command, 'linux').startsWith('git-'))
  // PORT-2: the table says the program answers these, so the program built here is asked for each.
  itWithBuiltExe('knows every sync command routed to it', async () => {
    const root = temp.make()
    const unknown: string[] = []
    for (const command of asks) {
      const result = await runGitRemoteProcess({
        file: exe!,
        request: { command: command as never, repoPath: join(root, 'no-vault'), remoteUrl: join(root, 'no-remote.git'), deviceId: 'device-a' },
      })
      if (/does not know that command/u.test(result.message)) unknown.push(command)
    }
    expect(asks.length).toBeGreaterThan(10)
    expect(unknown).toEqual([])
  }, 60_000)
})
