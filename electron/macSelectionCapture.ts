import { decodeJsonOrThrow, isPartialRecord } from '../src/domain/jsonDecode'
/**
 * "Poutine: Send to Inbox" on the Mac: the selection of the app the user is in, captured
 * without leaving their clipboard changed. Runs in Electron main on darwin only (PORT-1,
 * APP-3: every caller sits behind a darwin host check).
 *
 * 1. The frontmost app's focused element is asked for its selected text through the
 *    Accessibility API (`AXSelectedText`, via System Events): the clipboard is not touched.
 * 2. Only when that answers nothing (an app that does not expose it, or an image selection)
 *    is Cmd-C sent. The whole pasteboard (every item and every type: files, RTF, images,
 *    other apps' private types) is snapshotted first and written back afterwards, and when
 *    the copy changed nothing (no selection) the old clipboard is not mistaken for one.
 * 3. SM7: a clipboard that carries an nspasteboard.org marker (`ConcealedType`, a password
 *    manager's secret; `TransientType`, content meant to stay out of clipboard history) is
 *    never snapshotted, read or rewritten: step 2 is skipped and the user is told to use
 *    Share > Poutine instead. Rewriting it would give the secret a new change count and defeat
 *    the password manager's auto-clear. A copy that itself comes back concealed is not read.
 *
 * Electron's `clipboard` can't do step 2's restore: each `writeBuffer` replaces the whole
 * pasteboard, so only one format would survive. The pasteboard work runs as JavaScript for
 * Automation over AppKit (`NSPasteboard`), behind the injectable `MacPasteboard` port.
 */

type MacPasteboardEntry = { type: string; base64: string }
export type MacPasteboardSnapshot = { changeCount: number; items: MacPasteboardEntry[][] }

/** The nspasteboard.org markers Send to Inbox honours (SM7), by the pasteboard type that carries each. */
export const nsPasteboardMarkerTypes = {
  concealed: 'org.nspasteboard.ConcealedType',
  transient: 'org.nspasteboard.TransientType',
} as const
export type NsPasteboardMarker = keyof typeof nsPasteboardMarkerTypes

/** A pasteboard whose content carries a marker: only its types were looked at, no data was read. */
type MarkedPasteboard = { marked: NsPasteboardMarker }

/** The pasteboard's change count and the marker its content carries, read from its types alone. */
type MacPasteboardState = { changeCount: number; marker: NsPasteboardMarker | null }

export type MacPasteboard = {
  /** Every item and type's bytes, or `{ marked }` without reading any data when the content is marked. */
  snapshot(): Promise<MacPasteboardSnapshot | MarkedPasteboard>
  restore(snapshot: MacPasteboardSnapshot): Promise<void>
  state(): Promise<MacPasteboardState>
}

export type MacSelection = { text?: string; imageDataUrl?: string; via: 'accessibility' | 'copy' }

export type MacSelectionCaptureDeps = {
  pasteboard: MacPasteboard
  /**
   * IN14: whether macOS trusts Poutine with Accessibility (System Events reads the selection and
   * sends the keystroke through it). Asking may show the system's own prompt.
   */
  accessibilityTrusted(): boolean
  /** The frontmost app's selected text through the Accessibility API ('' when it has none or can't say). */
  accessibilitySelectedText(): Promise<string>
  /** Sends Cmd-C to the frontmost app. */
  sendCopy(): Promise<void>
  delay(ms: number): Promise<void>
  readText(): Promise<string>
  readImageDataUrl(): Promise<string | undefined>
  copySettleMs?: number
}

/**
 * IN14: the trust check Send to Inbox uses. It asks silently first and shows the system's
 * Accessibility prompt at most once per session, so a denied user is not prompted on every use.
 */
export function createAccessibilityTrustCheck(isTrusted: (prompt: boolean) => boolean): () => boolean {
  let prompted = false
  return () => {
    if (isTrusted(false)) return true
    if (prompted) return false
    prompted = true
    return isTrusted(true)
  }
}

/** IN14: what Send to Inbox says when macOS has not given Poutine Accessibility. */
export const accessibilityDeniedMessage = 'Send to Inbox needs Accessibility permission to read the selection of the app you are in. Turn on Poutine in System Settings > Privacy & Security > Accessibility, then try again.'

/** SM7: what Send to Inbox says when the clipboard holds marked content, so the Cmd-C fallback was skipped. */
export const markedClipboardMessage = 'Your clipboard holds a password or other private item, so Send to Inbox left it alone and copied nothing. Select the text and choose Share > Poutine instead.'

/** SM7: what Send to Inbox says when the copied selection came back marked as a password or other secret. */
export const concealedSelectionMessage = 'The selection was copied as a password or other private item, so Send to Inbox did not read it.'

/**
 * The frontmost app's selection, or null when there is none. The clipboard ends as it began.
 * Without Accessibility nothing is read or sent: no keystroke, no clipboard snapshot (IN14).
 * A marked clipboard (SM7) gets no keystroke and no snapshot either: it is left exactly as it is.
 */
export async function captureMacSelection(deps: MacSelectionCaptureDeps): Promise<MacSelection | null> {
  if (!deps.accessibilityTrusted()) throw new Error(accessibilityDeniedMessage)
  let accessibilityText: string
  try {
    accessibilityText = (await deps.accessibilitySelectedText()).trim()
  } catch {
    accessibilityText = ''
  }
  if (accessibilityText) return { text: accessibilityText, via: 'accessibility' }

  const before = await deps.pasteboard.snapshot()
  if ('marked' in before) throw new Error(markedClipboardMessage)
  try {
    await deps.sendCopy()
    await deps.delay(deps.copySettleMs ?? 140)
    const after = await deps.pasteboard.state()
    // Nothing was copied: what the clipboard holds is the user's, not a selection.
    if (after.changeCount === before.changeCount) return null
    if (after.marker === 'concealed') throw new Error(concealedSelectionMessage)
    const text = (await deps.readText()).trim()
    const imageDataUrl = await deps.readImageDataUrl()
    if (!text && !imageDataUrl) return null
    return { ...(text ? { text } : {}), ...(imageDataUrl ? { imageDataUrl } : {}), via: 'copy' }
  } finally {
    await deps.pasteboard.restore(before)
  }
}

/** Runs one JavaScript-for-Automation script (`osascript -l JavaScript`), `stdin` piped in; resolves its output. */
export type JxaRunner = (script: string, args: readonly string[], stdin?: string) => Promise<string>

// `ObjC['import']`: the JXA bridge's import, spelled so no scan mistakes it for a module import.
const pasteboardPrelude = `ObjC['import']('AppKit');
function pasteboard(name) {
  return name ? $.NSPasteboard.pasteboardWithName(name) : $.NSPasteboard.generalPasteboard;
}
const markerTypes = ${JSON.stringify(nsPasteboardMarkerTypes)};
function marker(pb) {
  const types = [];
  const pbTypes = pb.types;
  if (!pbTypes.isNil()) for (let i = 0; i < pbTypes.count; i++) types.push(ObjC.unwrap(pbTypes.objectAtIndex(i)));
  const pbItems = pb.pasteboardItems;
  const count = pbItems.isNil() ? 0 : pbItems.count;
  for (let i = 0; i < count; i++) {
    const itemTypes = pbItems.objectAtIndex(i).types;
    for (let j = 0; j < itemTypes.count; j++) types.push(ObjC.unwrap(itemTypes.objectAtIndex(j)));
  }
  for (const name of Object.keys(markerTypes)) if (types.includes(markerTypes[name])) return name;
  return null;
}`

/**
 * Every item of the pasteboard and every type's bytes, base64 (JSON on stdout). A marked
 * pasteboard (SM7) answers `{ marked }` from its types alone: its data is never read.
 */
export const jxaPasteboardSnapshotScript = `${pasteboardPrelude}
function run(argv) {
  const pb = pasteboard(argv[0]);
  const marked = marker(pb);
  if (marked) return JSON.stringify({ marked: marked });
  const items = [];
  const pbItems = pb.pasteboardItems;
  const count = pbItems.isNil() ? 0 : pbItems.count;
  for (let i = 0; i < count; i++) {
    const item = pbItems.objectAtIndex(i);
    const types = item.types;
    const entries = [];
    for (let j = 0; j < types.count; j++) {
      const type = types.objectAtIndex(j);
      const data = item.dataForType(type);
      if (!data || data.isNil()) continue;
      entries.push({ type: ObjC.unwrap(type), base64: ObjC.unwrap(data.base64EncodedStringWithOptions(0)) });
    }
    items.push(entries);
  }
  return JSON.stringify({ changeCount: Number(pb.changeCount), items: items });
}`

/** Writes a snapshot (JSON on stdin) back as the pasteboard's whole content. */
const jxaPasteboardRestoreScript = `${pasteboardPrelude}
function run(argv) {
  const input = $.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding);
  const snapshot = JSON.parse(ObjC.unwrap(input));
  const pb = pasteboard(argv[0]);
  pb.clearContents;
  const objects = $.NSMutableArray.array;
  for (const entries of snapshot.items) {
    if (entries.length === 0) continue;
    const item = $.NSPasteboardItem.alloc.init;
    for (const entry of entries) {
      item.setDataForType($.NSData.alloc.initWithBase64EncodedStringOptions(entry.base64, 0), entry.type);
    }
    objects.addObject(item);
  }
  if (objects.count > 0) pb.writeObjects(objects);
  return String(Number(pb.changeCount));
}`

/** The change count and the marker of the pasteboard's content (JSON on stdout), from its types alone. */
const jxaPasteboardStateScript = `${pasteboardPrelude}
function run(argv) {
  const pb = pasteboard(argv[0]);
  return JSON.stringify({ changeCount: Number(pb.changeCount), marker: marker(pb) });
}`

/** The frontmost process's focused element's selected text, or '' (no Accessibility answer). */
export const jxaAccessibilitySelectedTextScript = `function run() {
  try {
    const systemEvents = Application('System Events');
    const front = systemEvents.processes.whose({ frontmost: true })[0];
    const focused = front.attributes.byName('AXFocusedUIElement').value();
    const text = focused.attributes.byName('AXSelectedText').value();
    return typeof text === 'string' ? text : '';
  } catch (error) {
    return '';
  }
}`

function isMarker(value: unknown): value is NsPasteboardMarker {
  return typeof value === 'string' && Object.hasOwn(nsPasteboardMarkerTypes, value)
}

/** The marker a list of pasteboard types carries, if any. */
function markerOfTypes(types: readonly string[]): NsPasteboardMarker | null {
  return (Object.keys(nsPasteboardMarkerTypes) as NsPasteboardMarker[]).find((marker) => types.includes(nsPasteboardMarkerTypes[marker])) ?? null
}

function parseSnapshot(output: string): MacPasteboardSnapshot | MarkedPasteboard {
  const parsed = decodeJsonOrThrow(output, isPartialRecord<Partial<MacPasteboardSnapshot> & { marked?: unknown }>)
  if (isMarker(parsed.marked)) return { marked: parsed.marked }
  const items = (Array.isArray(parsed.items) ? parsed.items : []).map((entries) => (Array.isArray(entries) ? entries : [])
    .filter((entry): entry is MacPasteboardEntry => typeof entry?.type === 'string' && typeof entry?.base64 === 'string'))
  // A marker type among the bytes (the script's own check raced a writer): the snapshot is dropped, never kept.
  const marked = markerOfTypes(items.flat().map((entry) => entry.type))
  if (marked) return { marked }
  return { changeCount: Number(parsed.changeCount ?? -1), items }
}

function parseState(output: string): MacPasteboardState {
  const parsed = decodeJsonOrThrow(output, isPartialRecord<{ changeCount?: unknown; marker?: unknown }>)
  return { changeCount: Number(parsed.changeCount ?? -1), marker: isMarker(parsed.marker) ? parsed.marker : null }
}

/** The pasteboard port over JXA. `name`: a private named pasteboard (tests); default the general one. */
export function createJxaPasteboard(run: JxaRunner, name = ''): MacPasteboard {
  const args = name ? [name] : []
  return {
    snapshot: async () => parseSnapshot(await run(jxaPasteboardSnapshotScript, args)),
    restore: async (snapshot) => {
      await run(jxaPasteboardRestoreScript, args, JSON.stringify(snapshot))
    },
    state: async () => parseState(await run(jxaPasteboardStateScript, args)),
  }
}
