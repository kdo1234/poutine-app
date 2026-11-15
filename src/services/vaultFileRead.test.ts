import { rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { readVaultFile, vaultChangeTouchesFile } from './vaultFileRead'
import { vaultChangeEvent } from '../domain/vaultChangeEvents'
import { crossedIpcRejection } from '../test/ipcCrossing'
import { useTempDirs } from '../test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

/**
 * Absent vs unreadable (READ-2) for every platform adapter's missing-file
 * signal. Only "absent" may lead to defaults or create-if-absent, so each
 * adapter's real rejection for a missing file must read as absent, and
 * anything else, including English "not found" wording, as unreadable.
 */

let dir = ''
beforeEach(() => {
  dir = temp.make('poutine-vault-file-read-')
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  Reflect.deleteProperty(window, 'poutine')
})

function installReadFile(readFileImpl: (path: string) => Promise<string>) {
  Object.defineProperty(window, 'poutine', { configurable: true, value: { readFile: readFileImpl } })
}

/** Electron: main's fs error crosses IPC and contextBridge, and the page's bridge decodes it. */
function viaElectronIpc(channel: string, read: (path: string) => Promise<string>) {
  return async (path: string) => {
    try {
      return await read(path)
    } catch (error) {
      throw crossedIpcRejection(channel, error)
    }
  }
}

/** iOS: the PoutineVault plugin rejects with Foundation's localized description and code ENOENT. */
function viaIosPlugin(localizedDescription: string, code?: string) {
  return async () => {
    throw Object.assign(new Error(localizedDescription), code ? { code } : {})
  }
}

describe('readVaultFile: absent vs unreadable per platform adapter (READ-2)', () => {
  it('Node fs (main, the unit-test vault): a missing file is absent, a directory is unreadable', async () => {
    writeFileSync(join(dir, 'present.yaml'), 'name: x\n')
    installReadFile((path) => readFile(path, 'utf8'))

    await expect(readVaultFile(join(dir, 'present.yaml'))).resolves.toEqual({ status: 'present', text: 'name: x\n' })
    await expect(readVaultFile(join(dir, 'settings.yaml'))).resolves.toEqual({ status: 'absent' })
    await expect(readVaultFile(dir)).resolves.toMatchObject({ status: 'unreadable', message: expect.stringMatching(/EISDIR/u) })
  })

  it('Electron IPC: a missing file is absent by the code the transport carried; other fs errors are unreadable', async () => {
    installReadFile(viaElectronIpc('vault:readFile', (path) => readFile(path, 'utf8')))

    await expect(readVaultFile(join(dir, 'settings.yaml'))).resolves.toEqual({ status: 'absent' })
    await expect(readVaultFile(dir)).resolves.toMatchObject({ status: 'unreadable' })
  })

  it('iOS plugin: a missing file is absent by its ENOENT code in any language; wording alone is unreadable', async () => {
    installReadFile(viaIosPlugin('Le fichier « settings.yaml » est introuvable.', 'ENOENT'))
    await expect(readVaultFile('/vault/settings/settings.yaml')).resolves.toEqual({ status: 'absent' })

    installReadFile(viaIosPlugin('The file “settings.yaml” couldn’t be opened because there is no such file.'))
    await expect(readVaultFile('/vault/settings/settings.yaml')).resolves.toMatchObject({ status: 'unreadable' })

    installReadFile(viaIosPlugin('The file “settings.yaml” couldn’t be opened because you don’t have permission to view it.'))
    await expect(readVaultFile('/vault/settings/settings.yaml')).resolves.toMatchObject({ status: 'unreadable', message: expect.stringMatching(/permission/u) })
  })

  it('no vault API is unreadable, never absent', async () => {
    await expect(readVaultFile('/vault/settings/settings.yaml')).resolves.toEqual({ status: 'unreadable', message: 'Vault API is unavailable.' })
  })

  it('never treats a message as absent, not even one naming ENOENT: only the code counts', () => {
    for (const message of ['Missing test file: /vault/settings.yaml', 'Mounted vault not found', 'path does not exist', 'Keychain item not found', "ENOENT: no such file or directory, open '/vault/settings.yaml'"]) {
      expect(isMissingFileError(new Error(message))).toBe(false)
    }
    expect(isMissingFileError(Object.assign(new Error('x'), { code: 'EACCES' }))).toBe(false)
    expect(isMissingFileError(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBe(true)
  })
})

describe('readVaultFile with readFileIfPresent (A7)', () => {
  function install(readFileIfPresent: (path: string) => Promise<string | null>, readFile = vi.fn(async () => { throw new Error('readFile must not be called') })) {
    Object.defineProperty(window, 'poutine', { configurable: true, value: { readFile, readFileIfPresent } })
    return readFile
  }

  it('reads null as absent without asking readFile', async () => {
    const readFile = install(async () => null)
    expect(await readVaultFile('/vault/x')).toEqual({ status: 'absent' })
    expect(readFile).not.toHaveBeenCalled()
  })

  it('reads text as present', async () => {
    install(async () => 'hello')
    expect(await readVaultFile('/vault/x')).toEqual({ status: 'present', text: 'hello' })
  })

  it('reads a permission failure as unreadable', async () => {
    install(async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) })
    expect(await readVaultFile('/vault/x')).toEqual({ status: 'unreadable', message: 'denied' })
  })
})

describe('vaultChangeTouchesFile: which watcher reports re-read an open file', () => {
  const file = '/vault/settings/members.yaml'
  it.each([
    ['a change of the file', '/vault', [vaultChangeEvent('/vault', 'settings/members.yaml', 'change', 'external')], true],
    ['a change of the file in a batch', '/vault', [vaultChangeEvent('/vault', 'notes/a.md', 'add', 'sync'), vaultChangeEvent('/vault/', '/settings/members.yaml', 'unlink', 'sync')], true],
    ['a change of another file', '/vault', [vaultChangeEvent('/vault', 'settings/people.yaml', 'change', 'local-ui')], false],
    ['the same relative path in another vault', '/other', [vaultChangeEvent('/other', 'settings/members.yaml', 'change', 'external')], false],
    ['a whole-vault notice that names no file', '/vault', undefined, true],
    ['a whole-vault notice of another vault', '/vault2', undefined, false],
  ] as const)('%s', (_label, root, change, touches) => {
    expect(vaultChangeTouchesFile(file, root, change ? [...change] : undefined)).toBe(touches)
  })
})
