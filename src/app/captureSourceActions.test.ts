import { describe, expect, it, vi } from 'vitest'
import { saveCapturedFiles, saveCapturedWebClip } from './captureSourceActions'
import { fakeVaultWriteCoordinator } from '../test/appTestUtils'
import { registerVaultWriteCoordinator } from '../services/vaultWriteCoordinatorRegistry'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { captureSource } from '../domain/captureSource'

const holder = vi.hoisted(() => ({
  api: null as null | {
    readFile: (path: string) => Promise<string>
    readFileIfPresent: (path: string) => Promise<string | null>
  },
}))

vi.mock('../platform/platformApi', () => ({
  platformApi: () => holder.api,
  corePlatformApi: () => holder.api,
}))

const pdf = new TextEncoder().encode('%PDF-1.4\n')
const vaultPath = '/vault-capture'

function deps(save: (items: readonly unknown[]) => Promise<void> = async () => undefined) {
  const coordinator = fakeVaultWriteCoordinator()
  registerVaultWriteCoordinator(vaultPath, coordinator)
  return {
    coordinator,
    deps: { vaultPath, save: save as never, origin: 'import' as const },
  }
}

describe('saveCapturedFiles', () => {
  it('writes a pdf source and refuses an old Office file without saying it was attached', async () => {
    holder.api = null
    const save = vi.fn(async () => undefined)
    const { coordinator, deps: saveDeps } = deps(save)
    const outcome = await saveCapturedFiles(saveDeps, [
      { name: 'Paper.pdf', bytes: pdf },
      { name: 'Budget.doc', bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) },
    ])
    expect(outcome.saved).toHaveLength(1)
    expect(outcome.saved[0]?.source.mediaType).toBe('pdf')
    expect(outcome.refusals[0]).toMatch(/old Office format/u)
    expect(outcome.refusals[0]).not.toMatch(/attach/iu)
    expect(coordinator.writeVaultFile).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps the saved name when the same file is captured again', async () => {
    holder.api = null
    const first = await captureSource({ origin: 'import', name: 'Paper.pdf', byteSize: pdf.byteLength, bytes: pdf, now: '2026-11-07T15:00:00.000Z' })
    if (!first.ok || first.shape !== 'file') throw new Error('expected a file source')
    const existing = { ...first.source, name: 'My name' }
    const text = serializeWorkspaceObject('source', existing, { preserveUnknownFrom: null })
    holder.api = {
      readFile: async () => text,
      readFileIfPresent: async (path) => path.includes('/source/') ? text : null,
    }
    const save = vi.fn(async () => undefined)
    const { deps: saveDeps } = deps(save)
    const outcome = await saveCapturedFiles(saveDeps, [{ name: 'Paper.pdf', bytes: pdf }])
    expect(outcome.saved[0]?.source.name).toBe('My name')
    expect(outcome.saved[0]?.updated).toBe(true)
    expect(save).toHaveBeenCalledWith([expect.objectContaining({ previous: expect.objectContaining({ name: 'My name' }) })])
  })

  it('writes nothing when the existing source cannot be read', async () => {
    holder.api = {
      readFile: async () => { throw new Error('EIO') },
      readFileIfPresent: async () => { throw new Error('EIO') },
    }
    const save = vi.fn(async () => undefined)
    const { coordinator, deps: saveDeps } = deps(save)
    const outcome = await saveCapturedFiles(saveDeps, [{ name: 'Paper.pdf', bytes: pdf }])
    expect(outcome.saved).toEqual([])
    expect(outcome.refusals[0]).toMatch(/could not be read/u)
    expect(coordinator.writeVaultFile).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('deletes a new asset when the save fails, and keeps the asset when it is the one already saved', async () => {
    holder.api = null
    const failing = vi.fn(async () => { throw new Error('disk full') })
    const created = deps(failing)
    const createdOutcome = await saveCapturedFiles(created.deps, [{ name: 'Paper.pdf', bytes: pdf }])
    expect(createdOutcome.refusals).toEqual(['disk full'])
    expect(created.coordinator.deleteVaultFile).toHaveBeenCalledTimes(1)

    const first = await captureSource({ origin: 'import', name: 'Paper.pdf', byteSize: pdf.byteLength, bytes: pdf, now: '2026-11-07T15:00:00.000Z' })
    if (!first.ok || first.shape !== 'file') throw new Error('expected a file source')
    const text = serializeWorkspaceObject('source', first.source, { preserveUnknownFrom: null })
    holder.api = {
      readFile: async () => text,
      readFileIfPresent: async (path) => path.includes('/source/') ? text : null,
    }
    const again = deps(failing)
    const againOutcome = await saveCapturedFiles(again.deps, [{ name: 'Paper.pdf', bytes: pdf }])
    expect(againOutcome.refusals).toEqual(['disk full'])
    expect(again.coordinator.deleteVaultFile).not.toHaveBeenCalled()
  })
})

describe('saveCapturedWebClip', () => {
  it('saves a dropped link as a web source', async () => {
    holder.api = null
    const save = vi.fn(async () => undefined)
    const coordinator = fakeVaultWriteCoordinator()
    registerVaultWriteCoordinator(vaultPath, coordinator)
    const outcome = await saveCapturedWebClip({ vaultPath, save }, { url: 'https://example.com/page', origin: 'sources-drop' })
    expect(outcome.saved[0]?.source).toMatchObject({ mediaType: 'web', uri: 'https://example.com/page' })
    expect(save).toHaveBeenCalled()
  })

  async function existingClip(url: string) {
    const first = await captureSource({ origin: 'sources-drop', clip: { url, title: url, now: '2026-11-07T15:00:00.000Z' } })
    if (!first.ok || first.shape !== 'web') throw new Error('expected a web source')
    const source = { ...first.plan.source, readableHtmlPath: 'sources/old/page.html', screenshotPath: 'sources/old/shot.png' }
    const text = serializeWorkspaceObject('source', source, { preserveUnknownFrom: null })
    holder.api = {
      readFile: async () => text,
      readFileIfPresent: async (path) => path.includes('/source/') ? text : null,
    }
    return source
  }

  it('removes only the replaced assets once a second drop has saved', async () => {
    const url = 'https://example.com/page'
    const old = await existingClip(url)
    const coordinator = fakeVaultWriteCoordinator()
    registerVaultWriteCoordinator(vaultPath, coordinator)
    const outcome = await saveCapturedWebClip({ vaultPath, save: async () => undefined }, { url, origin: 'sources-drop' })
    const next = outcome.saved[0]?.source
    const deleted = vi.mocked(coordinator.deleteVaultFile).mock.calls.map((call) => call[1])
    expect(deleted).toContain(`${vaultPath}/${old.readableHtmlPath}`)
    expect(deleted).not.toContain(`${vaultPath}/${old.assetPath}`)
    expect(deleted).toContain(`${vaultPath}/${old.screenshotPath}`)
    for (const path of [next?.assetPath, next?.readableMarkdownPath, next?.readableHtmlPath]) if (path) expect(deleted).not.toContain(`${vaultPath}/${path}`)
  })

  it('keeps the old assets when the second drop fails to save', async () => {
    const url = 'https://example.com/page'
    await existingClip(url)
    const coordinator = fakeVaultWriteCoordinator()
    registerVaultWriteCoordinator(vaultPath, coordinator)
    const outcome = await saveCapturedWebClip({ vaultPath, save: async () => { throw new Error('disk full') } }, { url, origin: 'sources-drop' })
    expect(outcome.refusals).toEqual(['disk full'])
    const deleted = vi.mocked(coordinator.deleteVaultFile).mock.calls.map((call) => call[1])
    expect(deleted).not.toContain(`${vaultPath}/sources/old/page.html`)
    expect(deleted).not.toContain(`${vaultPath}/sources/old/shot.png`)
  })
})
