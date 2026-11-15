// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppNoticeInput } from '../../domain/appNotices'
import { createBlankSourceRecord } from '../../domain/sourceCreation'
import type { SourceRecord } from '../../domain/types'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { deleteTestVault } from '../../test/deleteTestVault'
import { checkDelete } from '../deleteGate'
import { runDeleteOperation } from '../objectDeleteOperation'
import { continueChatOnThisDevice, sourceCopyFiles, type ChatContinueDeps, type SourceCopyFile } from './chatContinueOrchestrator'

const sourceId = 'chat_260601_120000_0a0a'
const present = { ...createBlankSourceRecord({ id: 'source_present0001' }), name: 'a.txt', assetPath: 'assets/source_present0001/a.txt', mimeType: 'text/plain', chatId: sourceId }
const absent = 'source_absent00001'
const foreign = { ...createBlankSourceRecord({ id: 'source_foreign0001' }), name: 'f.txt', assetPath: 'assets/source_foreign0001/f.txt', mimeType: 'text/plain' }

/** A vault of attachment records and assets, with the delete operation recorded. */
function harness(options: { copyFails?: boolean; attachmentIds?: string[]; skipped?: number } = {}) {
  const created = new Map<string, { record: SourceRecord; files: readonly SourceCopyFile[] }>()
  const deleted: string[] = []
  const purged: string[] = []
  const notices: AppNoticeInput[] = []
  const ports = {
    batch: vi.fn(async (ops: ReadonlyArray<{ type: string; path?: string; from?: string }>) => {
      for (const op of ops) if (op.type === 'move' && op.from) deleted.push(op.from)
      for (const op of ops) if (op.type === 'delete' && op.path) purged.push(op.path)
      return { ok: true as const }
    }),
    exists: async () => true,
    readText: async () => null,
    listTrashFolders: async () => [],
    listHeldFiles: async () => [],
    reindex: async () => undefined,
  }
  const copyChat = vi.fn(async (_root: string, _id: string, map: ReadonlyMap<string, string>, newId?: string) => {
    if (options.copyFails) throw new Error('disk full')
    return { newId: newId ?? '', skippedLines: options.skipped ?? 0, map }
  })
  const deps: ChatContinueDeps = {
    root: '/vault',
    deleteOperationPorts: ports,
    notify: (notice) => notices.push(notice),
    attachmentIds: async () => options.attachmentIds ?? [present.id, absent],
    readSource: async (id) => (id === present.id ? { record: present, files: [{ fileName: 'a.txt', bytes: new Uint8Array([1, 2, 3]) }] } : id === foreign.id ? { record: foreign, files: [{ fileName: 'f.txt', bytes: new Uint8Array([4]) }] } : null),
    createSource: async (record, files) => { created.set(record.id, { record, files }) },
    copyChat,
  }
  return { deps, created, deleted, purged, notices, copyChat }
}

describe('continueChatOnThisDevice', () => {
  it('attachments are copied with new ids and their bytes', async () => {
    const h = harness()
    const newId = await continueChatOnThisDevice(h.deps, sourceId)
    expect(newId).toMatch(/^chat_/u)
    const [copy] = [...h.created.values()]
    expect(copy?.record).toMatchObject({ name: 'a.txt', chatId: newId })
    expect(copy?.record.assetPath).toBe(`assets/${copy?.record.id}/a.txt`)
    expect(copy?.record.id).not.toBe(present.id)
    expect(copy?.files).toEqual([{ fileName: 'a.txt', bytes: new Uint8Array([1, 2, 3]) }])
    expect(h.copyChat.mock.calls[0]?.[2]).toEqual(new Map([[present.id, copy?.record.id]]))
  })

  it('an image source is copied with every page file under its own id and no assetPath', async () => {
    const image = { ...createBlankSourceRecord({ id: 'source_scan0000001' }), name: 'Scan', mediaType: 'image' as const, assetPath: '', chatId: sourceId, pages: [
      { id: 'pg_aaaaaaaaaa', width: 10, height: 10, ocrStatus: 'done' as const },
      { id: 'pg_bbbbbbbbbb', width: 10, height: 10, ocrStatus: 'pending' as const },
    ] }
    const h = harness({ attachmentIds: [image.id] })
    const stored = new Map([['pg_aaaaaaaaaa.jpg', 1], ['pg_aaaaaaaaaa.md', 2], ['pg_aaaaaaaaaa.ocr.json', 3], ['pg_bbbbbbbbbb.jpg', 4]])
    h.deps.readSource = async () => ({ record: image, files: (await sourceCopyFiles(image, async (name) => (stored.has(name) ? new Uint8Array([stored.get(name) as number]) : null))) ?? [] })
    await continueChatOnThisDevice(h.deps, sourceId)
    const [copy] = [...h.created.values()]
    expect(copy?.files.map((file) => file.fileName)).toEqual(['pg_aaaaaaaaaa.jpg', 'pg_aaaaaaaaaa.md', 'pg_aaaaaaaaaa.ocr.json', 'pg_bbbbbbbbbb.jpg'])
    expect(copy?.record.assetPath).toBe('')
    expect(copy?.record.pages).toHaveLength(2)
    expect(copy?.record.id).not.toBe(image.id)
  })

  it('an image source whose page image is gone reads as missing, and a plain source copies its one file', async () => {
    const image = { ...createBlankSourceRecord({ id: 'source_scan0000002' }), mediaType: 'image' as const, pages: [{ id: 'pg_aaaaaaaaaa', width: 1, height: 1, ocrStatus: 'done' as const }] }
    expect(await sourceCopyFiles(image, async () => null)).toBeNull()
    expect(await sourceCopyFiles(present, async (name) => new TextEncoder().encode(name))).toEqual([{ fileName: 'a.txt', bytes: new TextEncoder().encode('a.txt') }])
  })

  it('a source the original does not own stays referenced by its id, not copied', async () => {
    const h = harness({ attachmentIds: [present.id, foreign.id] })
    await continueChatOnThisDevice(h.deps, sourceId)
    expect(h.created.size).toBe(1)
    expect(h.copyChat.mock.calls[0]?.[2]?.has(foreign.id)).toBe(false)
  })

  it("a missing attachment doesn't fail the copy: its chip reads Missing", async () => {
    const h = harness({ attachmentIds: [absent] })
    await expect(continueChatOnThisDevice(h.deps, sourceId)).resolves.toMatch(/^chat_/u)
    expect(h.created.size).toBe(0)
    expect(h.copyChat.mock.calls[0]?.[2]?.has(absent)).toBe(false)
  })

  it('a damaged line is reported', async () => {
    const h = harness({ skipped: 2 })
    await continueChatOnThisDevice(h.deps, sourceId)
    expect(h.notices.map((notice) => notice.message)).toEqual(['Copied the chat. 2 damaged messages were left out.'])
  })

  it('a failed copy leaves no attachment behind', async () => {
    const h = harness({ copyFails: true })
    await expect(continueChatOnThisDevice(h.deps, sourceId)).resolves.toBeNull()
    expect(h.created.size).toBe(1)
    const [copy] = [...h.created.values()]
    expect(h.deleted.some((path) => path.includes(copy?.record.id ?? '?'))).toBe(true)
    expect(h.purged.length).toBeGreaterThan(0)
    expect(h.notices[0]?.title).toBe('Unable to continue this chat')
  })

  it("the copy's attachments belong to the copy, so deleting the original takes none of them", async () => {
    const h = harness()
    const newId = await continueChatOnThisDevice(h.deps, sourceId)
    expect([...h.created.values()].every((item) => item.record.chatId === newId && item.record.chatId !== sourceId)).toBe(true)
  })

  it("the copy's continuedFromChatId blocks nothing: it is passed through the service and is no link", async () => {
    const h = harness()
    await continueChatOnThisDevice(h.deps, sourceId)
    expect(h.copyChat.mock.calls[0]?.[1]).toBe(sourceId)
  })
})

/** The real delete check and delete operation over a temp vault holding the original and its Continue copy. */
describe('deleting after Continue', () => {
  let vault: Awaited<ReturnType<typeof deleteTestVault>>
  afterEach(() => vault.cleanup())

  async function continued() {
    vault = await deleteTestVault()
    const original = createBlankObjectRecord('source', { id: 'source_orig00001', name: 'a', assetPath: 'assets/source_orig00001/a.bin', chatId: sourceId } as never)
    await vault.put('source', original)
    await vault.putChat({ remoteId: sourceId, title: 'Foreign', sourceIds: [original.id] })
    const notices: AppNoticeInput[] = []
    const newId = await continueChatOnThisDevice({
      root: vault.root,
      deleteOperationPorts: vault.operationPorts,
      notify: (notice) => notices.push(notice),
      attachmentIds: async () => [original.id],
      readSource: async () => ({ record: original as unknown as SourceRecord, files: [{ fileName: 'a.bin', bytes: new Uint8Array([9]) }] }),
      createSource: async (record) => { await vault.put('source', record as never) },
      copyChat: async (_root, source, map, id) => {
        await vault.putChat({ remoteId: id ?? '', title: 'Foreign', attachmentIds: [...map.values()], continuedFromChatId: source } as never)
        return { newId: id ?? '', skippedLines: 0 }
      },
    }, sourceId)
    if (!newId) throw new Error('Continue failed')
    return { newId, original }
  }

  const gone = async (...paths: string[]) => Promise.all(paths.map(async (path) => !(await vault.exists(path))))

  it("deleting the original leaves the copy whole, and the reverse; continuedFromChatId blocks nothing", async () => {
    const { newId, original } = await continued()
    const copyAttachment = (await vault.snapshot())
    const copyAttachmentId = Object.keys(copyAttachment).map((path) => /source_[a-z0-9]+/u.exec(path)?.[0]).find((id) => id && id !== original.id)
    expect(copyAttachmentId).toBeTruthy()
    const check = await checkDelete(vault.gatePorts, [{ kind: 'chat', id: sourceId }], 'chat')
    expect(check).toEqual({ status: 'clear', set: [{ kind: 'chat', id: sourceId }, { kind: 'source', id: original.id }] })
    const first = await runDeleteOperation(vault.operationPorts, { title: 'chat', members: [vault.chatMember(sourceId), vault.member('source', original.id)] })
    expect(first.ok).toBe(true)
    expect(await gone(vault.chatMember(sourceId).files[0] ?? '', vault.member('source', original.id).files[0] ?? '')).toEqual([true, true])
    expect(await vault.exists(vault.chatMember(newId).files[0] ?? '')).toBe(true)
    expect(await vault.exists(vault.member('source', copyAttachmentId ?? '').files[0] ?? '')).toBe(true)
  })

  it('deleting the copy leaves the original whole', async () => {
    const { newId, original } = await continued()
    const check = await checkDelete(vault.gatePorts, [{ kind: 'chat', id: newId }], 'chat')
    expect(check.status).toBe('clear')
    if (check.status !== 'clear') return
    expect(check.set.map((target) => target.id)).not.toContain(sourceId)
    expect(check.set.map((target) => target.id)).not.toContain(original.id)
    const result = await runDeleteOperation(vault.operationPorts, { title: 'chat', members: check.set.map((target) => target.kind === 'chat' ? vault.chatMember(target.id) : vault.member('source', target.id)) })
    expect(result.ok).toBe(true)
    expect(await vault.exists(vault.chatMember(sourceId).files[0] ?? '')).toBe(true)
    expect(await vault.exists(vault.member('source', original.id).files[0] ?? '')).toBe(true)
  })
})
