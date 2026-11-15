import { describe, expect, it } from 'vitest'
import { appSettingsRecoveryNotice } from '../domain/appSettingsRecovery'
import { firstSettingsRecovery, readMobileSettingsFile, type MobileSettingsFileIo } from './mobileSettingsFiles'
import { at } from '../test/at';

function memoryIo(files: Record<string, string>, failWrites = false): MobileSettingsFileIo & { files: Record<string, string> } {
  return {
    files,
    read: (path) => (path in files ? Promise.resolve(at(files, path)) : Promise.reject(new Error('not found'))),
    write: (path, content) => {
      if (failWrites) return Promise.reject(new Error('disk full'))
      files[path] = content
      return Promise.resolve()
    },
  }
}

const now = () => new Date('2026-10-25T20:01:02.003Z')
const path = 'settings/app-settings.json'

describe('iPhone/iPad settings files (ST3)', () => {
  it.each([
    ['a missing file', {}, {}],
    ['a valid file', { [path]: '{"theme":"dark"}' }, { theme: 'dark' }],
  ])('reads %s as it is', async (_case, files, values) => {
    await expect(readMobileSettingsFile(path, memoryIo(files), now)).resolves.toEqual({ values, recovery: { state: 'none' } })
  })

  it.each([
    ['not JSON', '{"theme": '],
    ['not an object', '[1, 2]'],
  ])('keeps a damaged file (%s) aside, starts it empty and says so', async (_case, damaged) => {
    const io = memoryIo({ [path]: damaged })
    const read = await readMobileSettingsFile(path, io, now)
    expect(read).toEqual({ values: {}, recovery: { state: 'started_empty', file: 'app-settings.json', keptAs: 'app-settings.damaged-2026-10-25T20-01-02-003Z.json' } })
    expect(io.files['settings/app-settings.damaged-2026-10-25T20-01-02-003Z.json']).toBe(damaged)
    expect(io.files[path]).toBe('{}\n')
    // The next read is clean, so the copy is made once.
    await expect(readMobileSettingsFile(path, io, now)).resolves.toMatchObject({ recovery: { state: 'none' } })
    expect(appSettingsRecoveryNotice(read.recovery)?.message).toContain('app-settings.damaged-2026-10-25T20-01-02-003Z.json')
  })

  it('blocks a damaged file it cannot keep aside', async () => {
    const read = await readMobileSettingsFile(path, memoryIo({ [path]: 'oops' }, true), now)
    expect(read.recovery).toMatchObject({ state: 'blocked', file: 'app-settings.json', reason: expect.stringContaining('disk full') })
  })

  it('reports the first file that was not read as it was', () => {
    const started = { state: 'started_empty', file: 'session-state.json', keptAs: 'x.json' } as const
    expect(firstSettingsRecovery({ state: 'none' }, started)).toBe(started)
    expect(firstSettingsRecovery({ state: 'none' }, { state: 'none' })).toEqual({ state: 'none' })
  })
})
