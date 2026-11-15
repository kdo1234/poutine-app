// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const PoutinePaperEditorMock = {
    getCapabilities: vi.fn(),
    createPage: vi.fn(),
    openPaper: vi.fn().mockResolvedValue({ ok: true, canEdit: true, paperId: 'paper_abc' }),
    markRowCreated: vi.fn(),
    markRowCreateFailed: vi.fn(),
    exportThumbnail: vi.fn(),
    close: vi.fn(),
    addListener: vi.fn(),
    removeAllListeners: vi.fn(),
  }
  return { PoutinePaperEditorMock }
})

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => true),
  },
  registerPlugin: vi.fn((name: string) => {
    if (name === 'PoutinePaperEditor') return mocks.PoutinePaperEditorMock
    return {}
  }),
}))

import { forgetNativePaperEditorSession, markNativePaperRowCreated, markNativePaperRowCreateFailed, nativePaperEditorSession, onNativePaperPersonCreated, onNativePaperRowCreateRequested, openNativePaperEditor } from './poutinePaperEditor'

describe('native page editor bridge', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
    forgetNativePaperEditorSession('paper_abc')
    Reflect.deleteProperty(globalThis, 'webkit')
    mocks.PoutinePaperEditorMock.openPaper.mockReset()
    mocks.PoutinePaperEditorMock.markRowCreated.mockReset()
    mocks.PoutinePaperEditorMock.markRowCreateFailed.mockReset()
    mocks.PoutinePaperEditorMock.addListener.mockReset()
    mocks.PoutinePaperEditorMock.openPaper.mockResolvedValue({ ok: true, canEdit: true, paperId: 'paper_abc' })
  })

  it('reports view-only without touching the bridge when the host lacks the page-drawing capability', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    vi.stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      isPluginAvailable: (name: string) => name === 'PoutineVault',
    })
    try {
      await expect(openNativePaperEditor({ vaultId: 'vault_mobile', paperId: 'paper_abc', mode: 'edit' })).resolves.toEqual({
        ok: true,
        canEdit: false,
        paperId: 'paper_abc',
      })
      expect(mocks.PoutinePaperEditorMock.openPaper).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('uses the explicit native openPaper method for iPad editor launches', async () => {
    await expect(openNativePaperEditor({ vaultId: 'vault_mobile', paperId: 'paper_abc', title: 'Today · Planning', mode: 'edit' })).resolves.toEqual({
      ok: true,
      canEdit: true,
      paperId: 'paper_abc',
    })

    expect(mocks.PoutinePaperEditorMock.openPaper).toHaveBeenCalledWith({
      vaultId: 'vault_mobile',
      paperId: 'paper_abc',
      title: 'Today · Planning',
      mode: 'edit',
    })
  })

  it('names the vault in the open message when the caller gives a root', async () => {
    await openNativePaperEditor({ vaultId: 'vault_mobile', paperId: 'paper_abc', mode: 'edit', root: '/vaults/other' })
    expect(mocks.PoutinePaperEditorMock.openPaper).toHaveBeenCalledWith({
      vaultId: 'vault_mobile',
      paperId: 'paper_abc',
      mode: 'edit',
      root: '/vaults/other',
    })
    expect(nativePaperEditorSession('paper_abc')).toEqual({ vaultId: 'vault_mobile', root: '/vaults/other' })
  })

  it('reports an error if no bridge path responds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort())
    mocks.PoutinePaperEditorMock.openPaper.mockReturnValue(new Promise(() => undefined))
    try {
      await expect(openNativePaperEditor({ vaultId: 'vault_mobile', paperId: 'paper_abc', mode: 'edit' }))
        .rejects
        .toThrow('Native page editor bridge did not respond')
      expect(timeout).toHaveBeenCalledWith(20_000)
    } finally {
      timeout.mockRestore()
    }
  })

  it('bridges page row create requests and row created acknowledgements', async () => {
    const remove = vi.fn()
    let listener: ((event: { paperId: string; rowId: string; rowType: 'task' | 'note'; objectId?: string; fields: Record<string, string> }) => void) | undefined
    mocks.PoutinePaperEditorMock.addListener.mockImplementation(async (eventName: string, callback: typeof listener) => {
      expect(eventName).toBe('paperRowCreateRequested')
      listener = callback
      return { remove }
    })
    mocks.PoutinePaperEditorMock.markRowCreated.mockResolvedValue({ ok: true, updated: true })
    const received = vi.fn()

    const unsubscribe = onNativePaperRowCreateRequested(received)
    await vi.waitFor(() => expect(listener).toBeTypeOf('function'))
    listener?.({ paperId: 'paper_abc', rowId: 'row_1', rowType: 'task', fields: { title: 'Ship' } })
    await expect(markNativePaperRowCreated({ paperId: 'paper_abc', rowId: 'row_1', objectId: 'task_1', fields: { title: 'Ship' } })).resolves.toEqual({ ok: true, updated: true })
    unsubscribe()
    await Promise.resolve()

    expect(received).toHaveBeenCalledWith({ paperId: 'paper_abc', rowId: 'row_1', rowType: 'task', fields: { title: 'Ship' } })
    expect(mocks.PoutinePaperEditorMock.markRowCreated).toHaveBeenCalledWith({ paperId: 'paper_abc', rowId: 'row_1', objectId: 'task_1', fields: { title: 'Ship' } })
    expect(remove).toHaveBeenCalled()
  })

  it('bridges native page person creation requests', async () => {
    const remove = vi.fn()
    let listener: ((event: { paperId: string; rowId: string; personId: string; firstName: string; lastName: string }) => void) | undefined
    mocks.PoutinePaperEditorMock.addListener.mockImplementation(async (eventName: string, callback: typeof listener) => {
      expect(eventName).toBe('paperPersonCreated')
      listener = callback
      return { remove }
    })
    const received = vi.fn()

    const unsubscribe = onNativePaperPersonCreated(received)
    await vi.waitFor(() => expect(listener).toBeTypeOf('function'))
    listener?.({ paperId: 'paper_abc', rowId: 'row_1', personId: 'person_alex', firstName: 'Alex', lastName: '' })
    unsubscribe()
    await Promise.resolve()

    expect(received).toHaveBeenCalledWith({ paperId: 'paper_abc', rowId: 'row_1', personId: 'person_alex', firstName: 'Alex', lastName: '' })
    expect(remove).toHaveBeenCalled()
  })

  it('does not register a listener when the host is not native or has no Capacitor bridge', async () => {
    for (const bridge of [undefined, { isNativePlatform: () => false }]) {
      vi.stubGlobal('Capacitor', bridge)
      const unsubscribe = onNativePaperPersonCreated(vi.fn())
      unsubscribe()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(mocks.PoutinePaperEditorMock.addListener).not.toHaveBeenCalled()

    vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
    mocks.PoutinePaperEditorMock.addListener.mockResolvedValue({ remove: vi.fn() })
    onNativePaperPersonCreated(vi.fn())()
    await vi.waitFor(() => expect(mocks.PoutinePaperEditorMock.addListener).toHaveBeenCalledTimes(1))
  })

  it('never assimilates the plugin proxy as a thenable (regression: then() not implemented on ios)', async () => {
    // The real Capacitor proxy is thenable — accessing `.then` returns a function that rejects
    // with "PoutinePaperEditor.then() is not implemented on ios". Returning/awaiting the proxy from
    // an async helper triggered that spurious rejection. Simulate the thenable proxy and prove the
    // bridge helpers call methods directly without ever touching `.then`.
    const thenSpy = vi.fn(() => { throw new Error('PoutinePaperEditor.then() is not implemented on ios') })
    ;(mocks.PoutinePaperEditorMock as Record<string, unknown>).then = thenSpy
    mocks.PoutinePaperEditorMock.markRowCreated.mockResolvedValue({ ok: true, updated: true })
    try {
      // markNativePaperRowCreated falls back to the Capacitor bridge here (no webkit handler in
      // this suite), so it goes through withPaperEditor — the path that used to assimilate the proxy.
      await expect(markNativePaperRowCreated({ paperId: 'paper_abc', rowId: 'row_1', objectId: 'task_1' }))
        .resolves.toEqual({ ok: true, updated: true })
      expect(thenSpy).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(mocks.PoutinePaperEditorMock as Record<string, unknown>, 'then')
    }
  })

  it('bridges row create failures so native controls can leave creating state', async () => {
    mocks.PoutinePaperEditorMock.markRowCreateFailed.mockResolvedValue({ ok: true, updated: true })

    await expect(markNativePaperRowCreateFailed({
      paperId: 'paper_abc',
      rowId: 'row_1',
      errorMessage: 'Page validation failed.',
    })).resolves.toEqual({ ok: true, updated: true })

    expect(mocks.PoutinePaperEditorMock.markRowCreateFailed).toHaveBeenCalledWith({
      paperId: 'paper_abc',
      rowId: 'row_1',
      errorMessage: 'Page validation failed.',
    })
  })

})
