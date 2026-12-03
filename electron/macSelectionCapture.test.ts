import { spawn, spawnSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { itUnlessMissing, itOnOs } from '../src/test/skipPolicy'
import {
  createAccessibilityTrustCheck,
  accessibilityDeniedMessage, captureMacSelection, concealedSelectionMessage, createJxaPasteboard, jxaPasteboardSnapshotScript, markedClipboardMessage, nsPasteboardMarkerTypes,
  type JxaRunner, type MacPasteboard, type MacPasteboardSnapshot, type NsPasteboardMarker,
} from './macSelectionCapture'

function markerOf(items: MacPasteboardSnapshot['items']): NsPasteboardMarker | null {
  const types = items.flat().map((entry) => entry.type)
  return (Object.keys(nsPasteboardMarkerTypes) as NsPasteboardMarker[]).find((marker) => types.includes(nsPasteboardMarkerTypes[marker])) ?? null
}

/**
 * A pasteboard with several items and types (files, RTF, an app's private type), as a fake. Like
 * the JXA scripts, a marked pasteboard (SM7) answers `{ marked }` from its types without its data.
 */
function fakeMac(initial: MacPasteboardSnapshot['items'], options: { accessibilityText?: string; copied?: { text?: string; image?: string; marker?: NsPasteboardMarker }; trusted?: boolean } = {}) {
  let items = initial
  let changeCount = 1
  const pasteboard: MacPasteboard = {
    snapshot: vi.fn(async () => {
      const marked = markerOf(items)
      return marked ? { marked } : { changeCount, items: structuredClone(items) }
    }),
    restore: vi.fn(async (snapshot: MacPasteboardSnapshot) => {
      items = structuredClone(snapshot.items)
      changeCount += 1
    }),
    state: vi.fn(async () => ({ changeCount, marker: markerOf(items) })),
  }
  const text = () => {
    const entry = items.flat().find((candidate) => candidate.type === 'public.utf8-plain-text')
    return entry ? Buffer.from(entry.base64, 'base64').toString('utf8') : ''
  }
  return {
    pasteboard,
    items: () => items,
    deps: {
      pasteboard,
      accessibilityTrusted: vi.fn(() => options.trusted ?? true),
      accessibilitySelectedText: vi.fn(async () => options.accessibilityText ?? ''),
      sendCopy: vi.fn(async () => {
        if (!options.copied) return
        const marker = options.copied.marker
        items = [[
          { type: 'public.utf8-plain-text', base64: Buffer.from(options.copied.text ?? '').toString('base64') },
          ...(marker ? [{ type: nsPasteboardMarkerTypes[marker], base64: '' }] : []),
        ]]
        changeCount += 1
      }),
      delay: async () => undefined,
      readText: vi.fn(async () => text()),
      readImageDataUrl: vi.fn(async () => options.copied?.image),
    },
  }
}

const userClipboard = [
  [
    { type: 'public.utf8-plain-text', base64: Buffer.from('my clipboard').toString('base64') },
    { type: 'public.rtf', base64: Buffer.from('{\\rtf1 my clipboard}').toString('base64') },
    { type: 'com.example.private', base64: 'AAECAwQ=' },
  ],
  [{ type: 'public.file-url', base64: Buffer.from('file:///Users/me/Report.pdf').toString('base64') }],
]

describe('captureMacSelection', () => {
  it('takes the Accessibility selected text and never touches the clipboard', async () => {
    const mac = fakeMac(userClipboard, { accessibilityText: '  Selected in Mail  ' })
    await expect(captureMacSelection(mac.deps)).resolves.toEqual({ text: 'Selected in Mail', via: 'accessibility' })
    expect(mac.deps.sendCopy).not.toHaveBeenCalled()
    expect(mac.pasteboard.snapshot).not.toHaveBeenCalled()
    expect(mac.pasteboard.restore).not.toHaveBeenCalled()
  })

  it('falls back to Cmd-C and restores every item and type of the clipboard (files, RTF, private types)', async () => {
    const mac = fakeMac(userClipboard, { copied: { text: 'Selected in Chrome' } })
    await expect(captureMacSelection(mac.deps)).resolves.toEqual({ text: 'Selected in Chrome', via: 'copy' })
    expect(mac.deps.sendCopy).toHaveBeenCalledTimes(1)
    expect(mac.items()).toEqual(userClipboard)
  })

  it('a copy that changed nothing is no selection: the old clipboard is not sent, and is left as it was', async () => {
    const mac = fakeMac(userClipboard)
    await expect(captureMacSelection(mac.deps)).resolves.toBeNull()
    expect(mac.items()).toEqual(userClipboard)
  })

  it('without Accessibility it says how to turn it on, and sends no keystroke and reads nothing (IN14)', async () => {
    const mac = fakeMac(userClipboard, { trusted: false, copied: { text: 'Selected in Chrome' } })
    await expect(captureMacSelection(mac.deps)).rejects.toThrow(accessibilityDeniedMessage)
    expect(mac.deps.accessibilitySelectedText).not.toHaveBeenCalled()
    expect(mac.deps.sendCopy).not.toHaveBeenCalled()
    expect(mac.items()).toEqual(userClipboard)
  })

  // SM7: a password manager's secret (ConcealedType) or history-free content (TransientType).
  it.each(['concealed', 'transient'] as const)('a %s clipboard is never snapshotted, read or rewritten: no Cmd-C, and the user is sent to Share', async (marker) => {
    const secret = [[
      { type: 'public.utf8-plain-text', base64: Buffer.from('hunter2').toString('base64') },
      { type: nsPasteboardMarkerTypes[marker], base64: '' },
    ]]
    const mac = fakeMac(secret, { copied: { text: 'Selected in Chrome' } })
    await expect(captureMacSelection(mac.deps)).rejects.toThrow(markedClipboardMessage)
    expect(markedClipboardMessage).toMatch(/Share > Poutine/u)
    expect(mac.pasteboard.snapshot).toHaveBeenCalledTimes(1)
    expect(await mac.pasteboard.snapshot()).toEqual({ marked: marker })
    expect(mac.deps.sendCopy).not.toHaveBeenCalled()
    expect(mac.deps.readText).not.toHaveBeenCalled()
    expect(mac.pasteboard.restore).not.toHaveBeenCalled()
    expect(mac.items()).toBe(secret)
  })

  it('a copy that comes back concealed is not read, and the old clipboard is put back', async () => {
    const mac = fakeMac(userClipboard, { copied: { text: 'hunter2', marker: 'concealed' } })
    await expect(captureMacSelection(mac.deps)).rejects.toThrow(concealedSelectionMessage)
    expect(mac.deps.readText).not.toHaveBeenCalled()
    expect(mac.deps.readImageDataUrl).not.toHaveBeenCalled()
    expect(mac.items()).toEqual(userClipboard)
  })

  it('a copy that comes back transient is the selection the user asked for', async () => {
    const mac = fakeMac(userClipboard, { copied: { text: 'Selected in Notes', marker: 'transient' } })
    await expect(captureMacSelection(mac.deps)).resolves.toEqual({ text: 'Selected in Notes', via: 'copy' })
    expect(mac.items()).toEqual(userClipboard)
  })

  it('restores the clipboard even when the copy fails', async () => {
    const mac = fakeMac(userClipboard)
    mac.deps.sendCopy.mockRejectedValueOnce(new Error('Not authorized to send Apple events to System Events.'))
    await expect(captureMacSelection(mac.deps)).rejects.toThrow(/Not authorized/u)
    expect(mac.pasteboard.restore).toHaveBeenCalledTimes(1)
    expect(mac.items()).toEqual(userClipboard)
  })
})

function runJxa(script: string, args: readonly string[], stdin?: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += String(chunk) })
    child.stderr.on('data', (chunk) => { err += String(chunk) })
    child.on('exit', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err))))
    child.stdin.end(stdin ?? '')
  })
}

const seedScript = `ObjC['import']('AppKit');
function run(argv) {
  const pb = $.NSPasteboard.pasteboardWithName(argv[0]);
  pb.clearContents;
  const a = $.NSPasteboardItem.alloc.init;
  a.setStringForType('plain text', 'public.utf8-plain-text');
  a.setStringForType('{\\\\rtf1 hi}', 'public.rtf');
  a.setDataForType($.NSData.alloc.initWithBase64EncodedStringOptions('AAECAwQ=', 0), 'com.example.private');
  const b = $.NSPasteboardItem.alloc.init;
  b.setStringForType('file:///tmp/x.txt', 'public.file-url');
  pb.writeObjects($([a, b]));
  return 'ok';
}`

const markedSeedScript = `ObjC['import']('AppKit');
function run(argv) {
  const pb = $.NSPasteboard.pasteboardWithName(argv[0]);
  pb.clearContents;
  const a = $.NSPasteboardItem.alloc.init;
  a.setStringForType('hunter2', 'public.utf8-plain-text');
  a.setDataForType($.NSData.data, argv[1]);
  pb.writeObjects($([a]));
  return 'ok';
}`

const clobberScript = `ObjC['import']('AppKit');
function run(argv) { const pb = $.NSPasteboard.pasteboardWithName(argv[0]); pb.clearContents; pb.setStringForType('clobbered', 'public.utf8-plain-text'); return 'ok'; }`

const hasOsascript = process.platform === 'darwin' && spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', '1']).status === 0
const itWithOsascript = process.platform === 'darwin' ? itUnlessMissing(!hasOsascript && 'needs a working osascript') : itOnOs(['darwin'], 'needs osascript (macOS)')

describe('the JXA pasteboard (macOS)', () => {
  // A private named pasteboard: the user's clipboard is never touched by the test.
  itWithOsascript('snapshots and restores every item and type exactly', async () => {
    const name = `com.poutine.test.selection-capture.${process.pid}`
    const run: JxaRunner = runJxa
    await runJxa(seedScript, [name])
    const pasteboard = createJxaPasteboard(run, name)
    const before = await pasteboard.snapshot()
    if ('marked' in before) throw new Error('the seeded pasteboard carries no marker')
    expect(before.items.map((entries) => entries.map((entry) => entry.type))).toEqual([
      ['public.utf8-plain-text', 'public.rtf', 'com.example.private'],
      ['public.file-url'],
    ])
    await runJxa(clobberScript, [name])
    expect(await pasteboard.state()).toEqual({ changeCount: expect.any(Number), marker: null })
    expect((await pasteboard.state()).changeCount).toBeGreaterThan(before.changeCount)
    await pasteboard.restore(before)
    expect(await pasteboard.snapshot()).toMatchObject({ items: before.items })
  }, 30_000)

  // SM7 against AppKit itself, on a private named pasteboard: the marker is read from the types alone.
  itWithOsascript('answers marked for a concealed or transient pasteboard, with none of its data', async () => {
    const name = `com.poutine.test.selection-capture-marked.${process.pid}`
    const pasteboard = createJxaPasteboard(runJxa, name)
    for (const marker of ['concealed', 'transient'] as const) {
      await runJxa(markedSeedScript, [name, nsPasteboardMarkerTypes[marker]])
      const output = await runJxa(jxaPasteboardSnapshotScript, [name])
      expect(output).not.toContain(Buffer.from('hunter2').toString('base64'))
      expect(await pasteboard.snapshot()).toEqual({ marked: marker })
      expect(await pasteboard.state()).toEqual({ changeCount: expect.any(Number), marker })
    }
  }, 30_000)
})

describe('the JXA pasteboard port', () => {
  it('drops a snapshot whose bytes carry a marker type (a writer raced the script\'s check)', async () => {
    const raced = JSON.stringify({ changeCount: 4, items: [[{ type: 'public.utf8-plain-text', base64: 'aHVudGVyMg==' }, { type: nsPasteboardMarkerTypes.concealed, base64: '' }]] })
    const pasteboard = createJxaPasteboard(async () => raced)
    await expect(pasteboard.snapshot()).resolves.toEqual({ marked: 'concealed' })
  })
})

describe('createAccessibilityTrustCheck', () => {
  it('asks silently first and prompts at most once per session', () => {
    const calls: boolean[] = []
    const check = createAccessibilityTrustCheck((prompt) => { calls.push(prompt); return false })
    expect([check(), check(), check()]).toEqual([false, false, false])
    expect(calls).toEqual([false, true, false, false])
  })

  it('never prompts once trusted', () => {
    const calls: boolean[] = []
    const check = createAccessibilityTrustCheck((prompt) => { calls.push(prompt); return true })
    expect(check()).toBe(true)
    expect(calls).toEqual([false])
  })
})
