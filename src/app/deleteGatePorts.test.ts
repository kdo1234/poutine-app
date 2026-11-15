import { describe, expect, it, vi } from 'vitest'
import { appDeleteGatePorts } from './deleteGatePorts'

const chatFiles = vi.hoisted(() => new Map<string, { startedOnDeviceId?: string; startedOnDeviceName?: string }>())
vi.mock(import('../services/chatVault'), async (importOriginal) => ({
  ...(await importOriginal()),
  loadVaultChatMetadata: vi.fn(async (_root: string, id: string) => { const chat = chatFiles.get(id); return chat ? { remoteId: id, ...chat } : null }),
}))
vi.mock('../services/deviceIndexService', () => ({ awaitDeviceIndexWrites: vi.fn(async () => true) }))

const deps = (patch: Partial<Parameters<typeof appDeleteGatePorts>[0]> = {}): Parameters<typeof appDeleteGatePorts>[0] => ({
  root: '/vault',
  reader: null,
  saveAllDirty: async () => {},
  flushWrites: async () => {},
  loadObject: async (kind, id) => ({ status: 'missing', kind, id, path: '', error: 'gone' }),
  currentUserId: async () => 'person_me',
  mirroredProjectIds: async () => new Set(['project_mirrored']),
  mergedIds: async (kind, id) => [`${kind}_old_${id}`],
  ...patch,
})

describe('appDeleteGatePorts', () => {
  it('saves what is pending before flushing writes', async () => {
    const order: string[] = []
    const ports = appDeleteGatePorts(deps({ saveAllDirty: async () => { order.push('save') }, flushWrites: async () => { order.push('flush') } }))
    await ports.settleWrites()
    expect(order).toEqual(['save', 'flush'])
  })

  it('refuses to answer blocking links with no read model (fails closed)', () => {
    expect(() => appDeleteGatePorts(deps()).blockingRefs(['task_a'])).toThrow('Unable to check what links here')
  })

  it('reports the holders outside the index: me, a mirrored project, the Inbox', async () => {
    const holders = await appDeleteGatePorts(deps()).otherHolders([{ kind: 'person', id: 'person_me' }, { kind: 'project', id: 'project_mirrored' }, { kind: 'task', id: 'task_a' }])
    expect(holders.map((holder) => holder.id)).toEqual(['person_me', 'project_mirrored'])
  })

  it('a missing file is absent, and a person is checked under its merged ids', async () => {
    const ports = appDeleteGatePorts(deps())
    expect(await ports.readLinker('task', 'task_a')).toEqual({ status: 'absent' })
    expect(await ports.aliasIds?.({ kind: 'person', id: 'person_a' })).toEqual(['person_old_person_a'])
    expect(await ports.aliasIds?.({ kind: 'task', id: 'task_a' })).toEqual([])
  })

  it('a note is checked under its merged ids', async () => {
    expect(await appDeleteGatePorts(deps()).aliasIds?.({ kind: 'note', id: 'note_a' })).toEqual(['note_old_note_a'])
  })

  it('a kind with no mergedIds field asks nothing', async () => {
    const mergedIds = vi.fn(async () => ['x'])
    expect(await appDeleteGatePorts(deps({ mergedIds })).aliasIds?.({ kind: 'task', id: 'task_a' })).toEqual([])
    expect(mergedIds).not.toHaveBeenCalled()
  })

  describe('a source of a chat (R11)', () => {
    const attachment = (chatId: string) => deps({
      loadObject: async (kind, id) => ({ status: 'loaded', kind, id, path: '', fromCache: false, object: { id, chatId } as never }),
    })
    const target = [{ kind: 'source', id: 'source_a0000001' }]

    it('a source of another device\'s chat is refused alone, naming the device', async () => {
      chatFiles.set('chat_other', { startedOnDeviceId: 'device_other', startedOnDeviceName: 'Other Mac' })
      const holders = await appDeleteGatePorts(attachment('chat_other')).otherHolders(target)
      expect(holders).toEqual([{ id: 'source_a0000001', reason: expect.stringContaining('Other Mac') }])
    })

    it('a source of my chat is clear alone', async () => {
      chatFiles.set('chat_mine', { startedOnDeviceId: 'device_test', startedOnDeviceName: 'Test Mac' })
      expect(await appDeleteGatePorts(attachment('chat_mine')).otherHolders(target)).toEqual([])
    })

    it('a source going with a permitted chat delete isn\'t refused', async () => {
      chatFiles.set('chat_other', { startedOnDeviceId: 'device_other', startedOnDeviceName: 'Other Mac' })
      expect(await appDeleteGatePorts(attachment('chat_other')).otherHolders([...target, { kind: 'chat', id: 'chat_other' }])).toEqual([])
    })

    it('a chat gone leaves its source free', async () => {
      chatFiles.clear()
      expect(await appDeleteGatePorts(attachment('chat_gone')).otherHolders(target)).toEqual([])
    })

    it('an unreadable source refuses', async () => {
      await expect(appDeleteGatePorts(deps({ loadObject: async (kind, id) => ({ status: 'error', kind, id, path: '', error: 'torn' }) })).otherHolders(target)).rejects.toThrow('torn')
    })
  })
})
