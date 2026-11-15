// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { openNativePaperEditor } from '../platform/poutinePaperEditor'

describe('opening the native editor right after a layout change (device report 2026-09-25)', () => {
  const page = { id: 'paper_new', rows: [], layout: undefined }

  it('sends the draft layout, not the saved one, in the openPaper message', async () => {
    const { nativePaperEditorOpenOptions } = await import('./PaperObjectPanelModel')
    const posted: unknown[] = []
    vi.stubGlobal('webkit', { messageHandlers: { poutinePaperEditor: { postMessage: (message: unknown) => posted.push(message) } } })
    try {
      const options = nativePaperEditorOpenOptions(page, { layoutDraft: 'freeform', vaultId: 'vault_a', title: 'New paper', currentUserId: '' })
      expect(options.layout).toBe('freeform')
      await openNativePaperEditor(options)
      expect(posted).toEqual([expect.objectContaining({ paperId: 'paper_new', layout: 'freeform' })])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('sends the selected on-device model id to the native editor, and no other (AI8)', async () => {
    const { nativePaperEditorOpenOptions } = await import('./PaperObjectPanelModel')
    const open = (selectedModel: { provider: string; model: string }) => nativePaperEditorOpenOptions(page, { layoutDraft: 'grid', selectedModel })
    expect(open({ provider: 'mlx', model: 'mlx-community/Qwen3.5-4B-4bit' }).modelId).toBe('mlx-community/Qwen3.5-4B-4bit')
    expect(open({ provider: 'ollama', model: 'qwen3.6:27b' })).not.toHaveProperty('modelId')
  })

  it('locks Layout only for a sidecar consistent with the saved layout or holding ink', async () => {
    const { paperSidecarPresence } = await import('./PaperObjectPanelModel')
    const emptyGrid = { layout: undefined, rows: [], headerCells: [], strokes: undefined, regions: undefined }
    expect(paperSidecarPresence(emptyGrid, 'grid')).toBe('present')
    // The stuck state: TOML says freeform, the wrong editor wrote an empty grid sidecar.
    expect(paperSidecarPresence(emptyGrid, 'freeform')).toBe('absent')
    const inkedGrid = { ...emptyGrid, rows: [{ rowId: 'row_1', type: 'task' as const, startOffset: 0, endOffset: 88, height: 88, cells: [] }] }
    expect(paperSidecarPresence(inkedGrid, 'freeform')).toBe('present')
    expect(paperSidecarPresence({ ...emptyGrid, layout: 'freeform' as const, strokes: [] }, 'freeform')).toBe('present')
  })
})

describe('Edit with Apple Pencil after a layout change', () => {
  const page = { id: 'paper_new', rows: [], layout: undefined }

  it('awaits the persisted layout save before opening the editor', async () => {
    const { openNativePaperEditorAfterLayoutSave } = await import('./PaperObjectPanelModel')
    const events: string[] = []
    let finishSave: (saved: boolean) => void = () => undefined
    const pending = openNativePaperEditorAfterLayoutSave(page, { layoutDraft: 'freeform' }, {
      save: () => new Promise<boolean>((resolve) => { events.push('save'); finishSave = resolve }),
      open: async (options) => { events.push(`open:${options.layout}`); return { ok: true, canEdit: true, paperId: options.paperId } },
    })
    await Promise.resolve()
    expect(events).toEqual(['save'])
    finishSave(true)
    await pending
    expect(events).toEqual(['save', 'open:freeform'])
  })

  it('does not open the editor and fails visibly when the layout cannot be saved', async () => {
    const { openNativePaperEditorAfterLayoutSave } = await import('./PaperObjectPanelModel')
    const open = vi.fn()
    await expect(openNativePaperEditorAfterLayoutSave(page, { layoutDraft: 'freeform' }, { save: async () => false, open }))
      .rejects.toThrow("Couldn't save the paper layout")
    expect(open).not.toHaveBeenCalled()
  })

  it('skips the save when the layout is already saved', async () => {
    const { openNativePaperEditorAfterLayoutSave } = await import('./PaperObjectPanelModel')
    const save = vi.fn()
    const open = vi.fn(async () => ({ ok: true }))
    await openNativePaperEditorAfterLayoutSave({ ...page, layout: 'freeform' as const }, { layoutDraft: 'freeform' }, { save, open })
    expect(save).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ layout: 'freeform' }))
  })
})
