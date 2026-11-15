import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CapturedPage } from '../src/domain/ocrTypes'
import { sourcePagePaths } from '../src/domain/sourcePages'
import { vaultPathForObject } from '../src/domain/objectSchemas'
import { mainSourcePageStore } from './sourcePageMainPort'
import { readVaultTextOrNull } from './vaultConditionalWrite'
import { applyVaultQueueOp, readVaultQueueFileBytes } from './vaultQueueApply'
import { createVaultWriteQueue, type VaultFileOp } from './vaultWriteQueue'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A real vault folder behind the real write queue, recording each op and change it applies. */
function mainVault() {
  const root = mkdtempSync(join(tmpdir(), 'poutine-pages-main-'))
  roots.push(root)
  const ops: Array<VaultFileOp['type']> = []
  const changes: string[] = []
  const queue = createVaultWriteQueue({
    readText: (path) => readVaultTextOrNull(join(root, path)),
    readBytes: (path) => readVaultQueueFileBytes(root, path),
    apply: async (op) => {
      ops.push(op.type)
      await applyVaultQueueOp(root, op)
    },
    commit: () => Promise.resolve({ committed: false }),
    onCommitHealth: () => undefined,
    emitChange: (change) => { changes.push(`${change.event} ${change.path}`) },
  }, { autoCommit: false })
  let clock = 0
  const hooks: { onRead?: (path: string) => void } = {}
  const readText = (path: string) => {
    hooks.onRead?.(path)
    return readVaultTextOrNull(join(root, path))
  }
  const store = mainSourcePageStore({ queue, readText, now: () => `2026-11-12T10:00:0${clock++ % 10}.000Z` })
  return { root, ops, changes, queue, store, hooks }
}

const captured = (byte: number): CapturedPage => ({ bytes: new Uint8Array([byte, byte, byte]), width: 30, height: 40, mimeType: 'image/jpeg' })
const recognize = async (bytes: Uint8Array) => ({ engine: 'apple-vision' as const, text: `page ${bytes[0]}`, markdown: `page ${bytes[0]}`, blocks: [] })

describe('the main-process page store', () => {
  it('writes the pages, their text and the source as ops of one queue job', async () => {
    const vault = mainVault()
    const source = await vault.store.createImageSource({ pages: [captured(1), captured(2)], recognize, links: { chatId: 'chat_260601_120000_0a0a' } })
    const [first, second] = source.pages ?? []
    expect(first && second).toBeTruthy()
    const paths = sourcePagePaths(source.id, first!.id)
    expect([...readFileSync(join(vault.root, paths.image))]).toEqual([1, 1, 1])
    expect(readFileSync(join(vault.root, paths.text), 'utf8')).toBe('page 1\n')
    expect(readFileSync(join(vault.root, vaultPathForObject('source', source.id)), 'utf8')).toContain('chatId = "chat_260601_120000_0a0a"')
    expect(source.readableText).toBe('## Page 1\n\npage 1\n\n## Page 2\n\npage 2')
    expect(vault.ops.filter((type) => type === 'writeBinary')).toHaveLength(2)
    expect(vault.changes.at(-1)).toBe(`change ${vaultPathForObject('source', source.id)}`)
  })

  it("deletes a removed page's files in the job, after the source no longer names the page", async () => {
    const vault = mainVault()
    const source = await vault.store.createImageSource({ pages: [captured(1), captured(2)], recognize })
    const removed = source.pages![0]!.id
    const saved = await vault.store.deletePage(source.id, removed)
    expect(saved.pages?.map((page) => page.id)).toEqual([source.pages![1]!.id])
    const paths = sourcePagePaths(source.id, removed)
    for (const path of [paths.image, paths.text, paths.runs]) expect(existsSync(join(vault.root, path))).toBe(false)
    expect(vault.changes.at(-1)).toBe(`unlink ${paths.runs}`)
  })

  it('refuses to overwrite a source that changed after the job read it (READ-3)', async () => {
    const vault = mainVault()
    const source = await vault.store.createImageSource({ pages: [captured(1)] })
    const objectFile = join(vault.root, vaultPathForObject('source', source.id))
    // Another writer changes the file after this job read it (while it reads the page texts).
    vault.hooks.onRead = (path) => {
      if (path.endsWith('.md')) writeFileSync(objectFile, `${readFileSync(objectFile, 'utf8')}\n# edited elsewhere\n`)
    }
    await expect(vault.store.reorderPages(source.id, [source.pages![0]!.id])).rejects.toThrow(/changed on disk/u)
    expect(readFileSync(objectFile, 'utf8')).toContain('# edited elsewhere')
  })
})
