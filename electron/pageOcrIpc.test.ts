import { describe, expect, it } from 'vitest'
import type { RecognizedPage } from '../src/domain/ocrTypes'
import { memorySourcePageVault } from '../src/test/memorySourcePageVault'
import { registerPageOcrIpc } from './pageOcrIpc'

type Handler = (event: { sender: { id: number } }, ...args: unknown[]) => Promise<unknown>

describe('capture:rerunPageOcr', () => {
  it('re-reads the page in the vault the window mounted; another root is refused before any read', async () => {
    const vault = memorySourcePageVault({ recognize: async (): Promise<RecognizedPage> => ({ engine: 'apple-vision', text: 'First', markdown: 'First', blocks: [] }) })
    const created = await vault.store.createImageSource({ pages: [{ bytes: new Uint8Array([7]), width: 1, height: 1, mimeType: 'image/jpeg' }] })
    const handlers = new Map<string, Handler>()
    const roots: string[] = []
    registerPageOcrIpc({ handle: (channel: string, handler: Handler) => { handlers.set(channel, handler) } } as never, {
      assertSenderVaultRoot: async (senderId, root) => {
        if (senderId !== 1 || root !== '/vault') throw new Error('That vault is not open in this window.')
        return root
      },
      pageOcrDeps: async (root) => {
        roots.push(root)
        return {
          store: vault.store,
          readBytes: async (path) => (vault.files.get(path) as Uint8Array | undefined) ?? null,
          readText: async (path) => (vault.files.get(path) as string | undefined) ?? null,
          engines: { vision: async () => ({ engine: 'apple-vision', text: 'Second', markdown: 'Second', blocks: [] }), ollama: null, threshold: 0.7 },
          now: () => '2026-11-12T12:00:00.000Z',
        }
      },
    })
    const rerun = handlers.get('capture:rerunPageOcr')
    const pageId = created.pages?.[0]?.id ?? ''
    await expect(rerun?.({ sender: { id: 2 } }, '/vault', created.id, pageId, 'apple-vision')).rejects.toThrow('That vault is not open in this window.')
    expect(roots).toEqual([])
    const saved = await rerun?.({ sender: { id: 1 } }, '/vault', created.id, pageId, 'apple-vision') as { readableText?: string }
    expect(saved.readableText).toBe('Second')
  })
})
