import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { answerRendererFlush } from '../tests/answerRendererFlush'
import {
  describeElement,
  exportRuntimeDiagnosticLog,
  installRuntimeDiagnosticHandlers,
  recordRuntimeBreadcrumb,
  recordRuntimeDiagnostic,
  runtimeDiagnosticTailPath,
  runtimeLastActionPath,
  setRuntimeDiagnosticsEnabledForTests,
  setRuntimeDiagnosticsVaultRoot,
  subscribeRuntimeErrorNotices,
} from './runtimeDiagnostics'
import { testPlatformApi } from '../test/testPlatformApi'
import { at } from '../test/at';

describe('runtimeDiagnostics', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-18T12:34:56Z'))
    initPlatformApi(null as never)
    setRuntimeDiagnosticsVaultRoot('')
    setRuntimeDiagnosticsEnabledForTests(true)
  })

  afterEach(() => {
    setRuntimeDiagnosticsEnabledForTests(false)
    vi.useRealTimers()
  })

  it('appends runtime diagnostics to the vault log when the host has no main log (mobile)', async () => {
    const appendFile = vi.fn(async () => ({ ok: true as const }))
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile, writeFile }))
    setRuntimeDiagnosticsVaultRoot('/vault')

    recordRuntimeDiagnostic({ category: 'chat', event: 'autosave_start', details: { messageCount: 3 } })
    await vi.runAllTimersAsync()
    await Promise.resolve()

    expect(appendFile).toHaveBeenCalledWith(
      '/vault/.poutine/diagnostics/runtime-debug.jsonl',
      expect.stringContaining('"event":"autosave_start"'),
    )
    expect(writeFile).toHaveBeenCalledWith(
      runtimeDiagnosticTailPath('/vault'),
      expect.stringContaining('"event":"autosave_start"'),
    )
  })

  it('sends desktop diagnostics to main.log, keeps the vault tail, and does not queue events from before a vault', async () => {
    const appendFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    const appendMainLog = vi.fn<(entry: { category: string; event: string; details?: Record<string, unknown> }) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    const writeFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile, appendMainLog, writeFile }))

    recordRuntimeDiagnostic({ category: 'app', event: 'before_vault', details: { path: '/vault/people/secret.toml', messageCount: 2 } })
    await vi.runAllTimersAsync()
    expect(appendMainLog).toHaveBeenCalledTimes(1)
    expect(appendFile).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
    const first = appendMainLog.mock.calls[0]?.[0]
    const details = first?.details ?? {}
    expect(first?.event).toBe('before_vault')
    expect(details.messageCount).toBe(2)
    expect(JSON.stringify(details)).not.toContain('secret.toml')
    expect(JSON.stringify(details)).toContain('[path:')

    setRuntimeDiagnosticsVaultRoot('/vault')
    recordRuntimeDiagnostic({ category: 'chat', event: 'autosave_start', details: { messageCount: 3 } })
    await vi.runAllTimersAsync()

    expect(appendFile).not.toHaveBeenCalled()
    expect(appendMainLog).toHaveBeenCalledTimes(2)
    expect(appendMainLog.mock.calls.map((call) => call[0].event)).toEqual(['before_vault', 'autosave_start'])
    const tail = writeFile.mock.calls.filter(([path]) => path === runtimeDiagnosticTailPath('/vault')).map(([, content]) => content).join('')
    expect(tail).toContain('"autosave_start"')
    expect(tail).not.toContain('before_vault')
  })

  it('keeps the 100-entry queue on a host with no main log (mobile)', async () => {
    const appendFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    const writeFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile, writeFile }))

    for (let index = 0; index < 101; index += 1) recordRuntimeDiagnostic({ category: 'app', event: `queued_${index}` })
    recordRuntimeBreadcrumb({ category: 'chat', event: 'queued_breadcrumb' })
    expect(appendFile).not.toHaveBeenCalled()

    setRuntimeDiagnosticsVaultRoot('/vault')
    await vi.runAllTimersAsync()

    const events = appendFile.mock.calls.map(([, content]) => content)
    // 101 diagnostics plus one breadcrumb, capped at 100: the oldest two are dropped.
    expect(events).toHaveLength(100)
    const logged = events.join('')
    expect(logged).not.toContain('"event":"queued_0"')
    expect(logged).not.toContain('"event":"queued_1"')
    expect(events[0]).toContain('"event":"queued_2"')
    expect(events.at(-1)).toContain('"event":"queued_breadcrumb"')
    expect(writeFile).toHaveBeenCalledWith(runtimeLastActionPath('/vault'), expect.stringContaining('queued_breadcrumb'))
  })

  it('never logs an entry that only reports on its own diagnostics files (no write→event→log loop)', async () => {
    const appendFile = vi.fn(async () => ({ ok: true as const }))
    const appendMainLog = vi.fn(async () => ({ ok: true as const }))
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile, appendMainLog, writeFile }))
    setRuntimeDiagnosticsVaultRoot('/vault')

    recordRuntimeDiagnostic({
      category: 'vault',
      event: 'refresh_ignored',
      details: { changes: [
        { event: 'change', relativePath: 'PoutineVault/.poutine/diagnostics/runtime-debug.jsonl', source: 'local-native' },
        { event: 'change', relativePath: '.poutine/diagnostics/runtime-debug-tail.jsonl', source: 'local-native' },
      ] },
    })
    recordRuntimeDiagnostic({ category: 'vault', event: 'unknown_vault_change_source', details: { relativePath: '.poutine/diagnostics/last-action.json' } })
    await vi.runAllTimersAsync()

    expect(appendFile).not.toHaveBeenCalled()
    expect(appendMainLog).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()

    recordRuntimeDiagnostic({ category: 'vault', event: 'refresh_ignored', details: { changes: [{ relativePath: 'settings/settings.yaml' }] } })
    await vi.runAllTimersAsync()
    expect(appendMainLog).toHaveBeenCalledOnce()
    expect(appendFile).not.toHaveBeenCalled()
  })

  it('writes the last-action breadcrumb separately', async () => {
    const appendFile = vi.fn(async () => ({ ok: true as const }))
    const appendMainLog = vi.fn(async () => ({ ok: true as const }))
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile, appendMainLog, writeFile }))
    setRuntimeDiagnosticsVaultRoot('/vault')

    recordRuntimeBreadcrumb({ category: 'ios', event: 'memory_warning', details: { level: 'warning' } })
    await vi.runAllTimersAsync()
    await Promise.resolve()
    await Promise.resolve()

    expect(appendMainLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'memory_warning' }))
    expect(appendFile).not.toHaveBeenCalled()
    expect(writeFile).toHaveBeenCalledWith(runtimeLastActionPath('/vault'), expect.stringContaining('"memory_warning"'))
  })

  it('rewrites last-action.json once for a burst of breadcrumbs, and at once for an error or page lifecycle event (FR51)', async () => {
    const appendFile = vi.fn(async () => ({ ok: true as const }))
    const appendMainLog = vi.fn(async () => ({ ok: true as const }))
    const writeFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile, appendMainLog, writeFile }))
    setRuntimeDiagnosticsVaultRoot('/vault')
    const lastActionWrites = () => writeFile.mock.calls.filter(([path]) => path === runtimeLastActionPath('/vault'))

    for (const event of ['send_start', 'stream_start', 'stream_token', 'stream_end', 'autosave']) recordRuntimeBreadcrumb({ category: 'chat', event })
    await Promise.resolve()
    expect(lastActionWrites()).toEqual([])
    await vi.runAllTimersAsync()
    expect(lastActionWrites()).toHaveLength(1)
    expect(lastActionWrites()[0]?.[1]).toContain('"autosave"')

    recordRuntimeBreadcrumb({ category: 'browser', event: 'pagehide' })
    // No timer runs: the write only waits for the writes queued before it.
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve()
    expect(lastActionWrites()).toHaveLength(2)
    expect(lastActionWrites()[1]?.[1]).toContain('"pagehide"')
  })

  it.each([
    ['shares the redacted bundle (iOS)', { ok: true as const }, { ok: true, shared: true }],
    ['reports a failed share (iOS)', { ok: false as const, reason: 'share failed' }, { ok: false, reason: 'share failed' }],
    ['stays quiet when the share sheet is cancelled', { ok: false as const, reason: 'cancelled' }, { ok: false, reason: 'cancelled' }],
  ])('builds one diagnostics bundle and %s', async (_label, shareResult, expected) => {
    const unredactedLine = JSON.stringify({ event: 'existing', details: { message: 'private note text', path: '/vault/people/a.toml' } })
    const readFileTail = vi.fn(async () => ({ content: `${unredactedLine}\nnot json\n`, truncated: false }))
    const writeFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    const shareText = vi.fn(async (_text: string) => shareResult)
    initPlatformApi(testPlatformApi({
      readFileTail,
      writeFile,
      shareText,
      flushVaultGitCommits: vi.fn(async () => ({ ok: true as const })),
      getBluetoothDeviceInfo: async () => ({ systemName: 'iOS', systemVersion: '18.5', kind: 'iphone' }),
    }))
    const stop = answerRendererFlush(true)

    try {
      const result = await exportRuntimeDiagnosticLog('/vault', '1.2.3')
      expect(result).toEqual(expected)
      expect(readFileTail).toHaveBeenCalledWith('/vault/.poutine/diagnostics/runtime-debug.jsonl', 5 * 1024 * 1024)
      expect(writeFile).not.toHaveBeenCalledWith(expect.stringContaining('runtime-debug-export'), expect.anything())
      const shared = String(shareText.mock.calls[0]?.[0])
      const bundle = JSON.parse(shared) as { exportedAt: string; appVersion: string; osVersion: string; platform: string; rendererTail: string }
      expect(bundle.exportedAt).toBe('2026-06-18T12:34:56.000Z')
      expect(bundle.appVersion).toBe('1.2.3')
      expect(bundle.osVersion).toBe('iOS 18.5')
      expect(bundle.platform).toBe('iphone')
      expect(bundle.rendererTail).toContain('"event":"existing"')
      expect(bundle.rendererTail).toContain('[redacted:string,17]')
      expect(bundle.rendererTail).toContain('"unparsedLine":"[redacted:string,8]"')
      expect(shared).not.toMatch(/private note|people\/a\.toml|\/vault/u)
    } finally {
      stop()
    }
  })

  it('does not read or share when this build has no share sheet', async () => {
    const readFileTail = vi.fn(async () => ({ content: '', truncated: false }))
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ readFileTail, writeFile, flushVaultGitCommits: vi.fn(async () => ({ ok: true as const })) }))
    const result = await exportRuntimeDiagnosticLog('/vault')
    expect(result).toEqual({ ok: false, reason: 'Diagnostic bundle export is not available in this app build.' })
    expect(readFileTail).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('shares the rotated log before the live one through bounded reads, and the live one alone when nothing rotated', async () => {
    const files: Record<string, string> = {
      '/vault/.poutine/diagnostics/runtime-debug.1.jsonl': `${JSON.stringify({ event: 'older' })}\n`,
      '/vault/.poutine/diagnostics/runtime-debug.jsonl': `${JSON.stringify({ event: 'newer' })}\n`,
      '/vault/.poutine/diagnostics/conflict-resolutions.jsonl': `${JSON.stringify({ event: 'resolve', path: '/vault/people/a.toml' })}\n`,
    }
    const readFileTail = vi.fn(async (path: string) => {
      if (path in files) return { content: files[path] as string, truncated: false }
      const error = new Error('missing') as NodeJS.ErrnoException
      error.code = 'ENOENT'
      throw error
    })
    const writeFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    const shareText = vi.fn(async (_text: string) => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ readFileTail, writeFile, shareText, flushVaultGitCommits: vi.fn(async () => ({ ok: true as const })) }))
    const stop = answerRendererFlush(true)
    try {
      const both = await exportRuntimeDiagnosticLog('/vault')
      expect(both).toEqual({ ok: true, shared: true })
      const shared = String(shareText.mock.calls[0]?.[0])
      const bundle = JSON.parse(shared) as { rendererTail: string; nativeLogs: Record<string, string> }
      expect(bundle.rendererTail.indexOf('"older"')).toBeGreaterThanOrEqual(0)
      expect(bundle.rendererTail.indexOf('"older"')).toBeLessThan(bundle.rendererTail.indexOf('"newer"'))
      expect(bundle.nativeLogs['conflict-resolutions.jsonl']).toContain('[path:')
      expect(shared).not.toMatch(/people\/a\.toml|\/vault/u)
      expect(writeFile).not.toHaveBeenCalled()
      // The rotated file is read only for the bytes the live one left of the 5 MB.
      expect(readFileTail).toHaveBeenCalledWith('/vault/.poutine/diagnostics/runtime-debug.1.jsonl', 5 * 1024 * 1024 - at(files, '/vault/.poutine/diagnostics/runtime-debug.jsonl').length)

      delete files['/vault/.poutine/diagnostics/runtime-debug.1.jsonl']
      shareText.mockClear()
      const liveOnly = await exportRuntimeDiagnosticLog('/vault')
      expect(liveOnly).toEqual({ ok: true, shared: true })
      expect(JSON.parse(String(shareText.mock.calls[0]?.[0])).rendererTail).toContain('"newer"')
    } finally {
      stop()
    }
  })

  it('starts a new tail when the vault changes and rewrites it once per burst (V5)', async () => {
    const writeFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile: vi.fn(async () => ({ ok: true as const })), writeFile }))
    setRuntimeDiagnosticsVaultRoot('/first')
    for (let index = 0; index < 5; index += 1) recordRuntimeDiagnostic({ category: 'chat', event: `first_${index}` })
    setRuntimeDiagnosticsVaultRoot('/second')
    recordRuntimeDiagnostic({ category: 'chat', event: 'second_only' })
    await vi.runAllTimersAsync()

    const tailWrites = (root: string) => writeFile.mock.calls.filter(([path]) => path === runtimeDiagnosticTailPath(root))
    expect(tailWrites('/first')).toHaveLength(1)
    expect(at(tailWrites('/first'), 0)[1]).toContain('first_4')
    expect(tailWrites('/second')).toHaveLength(1)
    expect(at(tailWrites('/second'), 0)[1]).toContain('second_only')
    expect(at(tailWrites('/second'), 0)[1]).not.toContain('first_')
  })

  it('does not export when a diagnostic write failed', async () => {
    const appendFile = vi.fn(async () => { throw new Error('disk full') })
    const appendMainLog = vi.fn(async () => { throw new Error('disk full') })
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    const readFileTail = vi.fn(async () => ({ content: '', truncated: false }))
    const shareText = vi.fn(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile, appendMainLog, writeFile, readFileTail, shareText, flushVaultGitCommits: vi.fn(async () => ({ ok: true as const })) }))
    setRuntimeDiagnosticsVaultRoot('/vault')
    recordRuntimeDiagnostic({ category: 'chat', event: 'autosave_start' })

    const result = await exportRuntimeDiagnosticLog('/vault')

    expect(result).toMatchObject({ ok: false, reason: 'disk full' })
    expect(readFileTail).not.toHaveBeenCalled()
    expect(shareText).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalledWith(expect.stringContaining('runtime-debug-export'), expect.anything())
  })

  it('does not export when unsaved vault work was not saved', async () => {
    const readFileTail = vi.fn(async () => ({ content: '', truncated: false }))
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    const shareText = vi.fn(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ readFileTail, writeFile, shareText, flushVaultGitCommits: vi.fn(async (): Promise<{ ok: true }> => { throw new Error('git commit failed') }) }))
    const stop = answerRendererFlush(true)

    try {
      const result = await exportRuntimeDiagnosticLog('/vault')

      expect(result.ok).toBe(false)
      expect(readFileTail).not.toHaveBeenCalled()
      expect(shareText).not.toHaveBeenCalled()
      expect(writeFile).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })

  it('logs a window error without its message, its file URL or its stack text (OB5)', async () => {
    const appendFile = vi.fn<(path: string, content: string) => Promise<{ ok: true }>>(async () => ({ ok: true as const }))
    initPlatformApi(testPlatformApi({ appendFile, writeFile: vi.fn(async () => ({ ok: true as const })) }))
    setRuntimeDiagnosticsVaultRoot('/vault')
    installRuntimeDiagnosticHandlers()
    const fileUrl = ['file://', 'Users', 'sample', 'Vault', 'people', 'private.html'].join('/')
    const error = new Error('private note text')
    error.stack = `Error: private note text\n    at render (${fileUrl}:3:1)`

    window.dispatchEvent(new ErrorEvent('error', { message: 'private note text', filename: fileUrl, lineno: 3, colno: 1, error }))
    await vi.runAllTimersAsync()

    const logged = appendFile.mock.calls.map(([, content]) => content).join('')
    expect(logged).toContain('"event":"window_error"')
    expect(logged).not.toMatch(/private|sample|people/u)
  })

  it('publishes browser runtime errors for visible UI surfacing', () => {
    setRuntimeDiagnosticsVaultRoot('/vault')
    const listener = vi.fn()
    const unsubscribe = subscribeRuntimeErrorNotices(listener)
    installRuntimeDiagnosticHandlers()

    window.dispatchEvent(new ErrorEvent('error', {
      message: 'render failed',
      filename: 'app.js',
      lineno: 12,
      colno: 4,
      error: new Error('render failed'),
    }))

    expect(listener).toHaveBeenCalledWith(expect.objectContaining({
      event: 'window_error',
      message: 'render failed',
      source: 'app.js',
      line: 12,
      column: 4,
      // OB3: the ref the user sees; the tail path stays in the log, never in the notice (SE1).
      ref: expect.stringMatching(/^[a-z0-9]{4}-[a-z0-9]+$/u) as unknown,
    }))
    unsubscribe()
  })

  it('does not surface a ResizeObserver loop as a tray notice', () => {
    setRuntimeDiagnosticsVaultRoot('/vault')
    const listener = vi.fn()
    const unsubscribe = subscribeRuntimeErrorNotices(listener)
    installRuntimeDiagnosticHandlers()

    window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.' }))
    window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop limit exceeded' }))

    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('keeps the three element-probe shapes', () => {
    const longName = 'c'.repeat(200)
    const input = document.createElement('input')
    input.id = 'composer'
    input.className = longName
    input.placeholder = ''
    input.dataset.composerAction = 'send'
    input.dataset.inputKind = 'chatComposer'
    input.setAttribute('role', 'textbox')
    input.setAttribute('aria-label', 'Message')

    const chat = describeElement(input, 'chat')
    expect(Object.keys(chat ?? {})).toEqual(['tag', 'id', 'className', 'action', 'inputKind', 'role', 'ariaLabel', 'placeholder'])
    expect(chat).toEqual({
      tag: 'input',
      id: 'composer',
      className: longName.slice(0, 160),
      action: 'send',
      inputKind: 'chatComposer',
      role: 'textbox',
      ariaLabel: 'Message',
      placeholder: undefined,
    })

    const holder = document.createElement('div')
    holder.dataset.inputKind = 'markdownBody'
    const inner = document.createElement('span')
    inner.className = longName
    holder.append(inner)
    const keyboard = describeElement(inner, 'keyboard', (element) => element.closest<HTMLElement>('[data-input-kind]')?.dataset.inputKind)
    expect(Object.keys(keyboard ?? {})).toEqual(['tag', 'id', 'className', 'inputKind', 'dataComposerAction', 'ariaLabel', 'placeholder', 'role'])
    expect(keyboard?.inputKind).toBe('markdownBody')
    expect(keyboard?.className).toHaveLength(160)
    expect(keyboard?.placeholder).toBeUndefined()
    expect(describeElement(input, 'keyboard', () => 'date')?.placeholder).toBe('')

    inner.setAttribute('contenteditable', 'true')
    const markdown = describeElement(inner, 'markdown')
    expect(Object.keys(markdown ?? {})).toEqual(['tag', 'className', 'id', 'role', 'ariaLabel', 'contentEditable', 'isContentEditable', 'inputKind'])
    expect(markdown?.className).toHaveLength(180)
    expect(markdown?.contentEditable).toBe('true')
    expect(markdown?.inputKind).toBe('markdownBody')
    const marked = document.createElement('div')
    marked.dataset.poutineInputKind = 'url'
    expect(describeElement(marked, 'markdown')?.inputKind).toBe('url')

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    expect(describeElement(svg, 'chat')).toBeNull()
    expect(describeElement(svg, 'keyboard', () => 'chatComposer')).toBeNull()
    expect(describeElement(svg, 'markdown')?.tag).toBe('svg')
    expect(describeElement(document.createTextNode('x'), 'markdown')).toBeNull()
  })
})
