import { inboxImportLines, type InboxImportFile, type InboxImportKind } from './inboxImport'
import { extractReadableFromHtml } from './readableHtml'

export type QuickEntrySource = 'manual' | 'mac-selection' | 'mac-clipboard' | 'windows-clipboard' | 'linux-clipboard' | 'share' | 'dock' | 'smart-add'

export type QuickEntryInput = {
  text?: string
  html?: string
  url?: string
  imageDataUrl?: string
  /** A Mac share's files (SM3). */
  files?: readonly InboxImportFile[]
  /** Camera captures kept beside the files: each is one source (counted like a file for the suggested kind). */
  captureCount?: number
  requestedKind?: InboxImportKind
  projectId?: string
  source: QuickEntrySource
}

export type NormalizedQuickEntry = {
  text?: string
  imageDataUrl?: string
  files?: readonly InboxImportFile[]
  suggestedKind: InboxImportKind
  projectId?: string
  source: QuickEntrySource
}

export function normalizeQuickEntryInput(input: QuickEntryInput): NormalizedQuickEntry {
  const { text, withUrl } = normalizedText(input)
  const imageDataUrl = clean(input.imageDataUrl)
  return {
    text: text || undefined,
    imageDataUrl: imageDataUrl || undefined,
    ...(input.files?.length ? { files: input.files } : {}),
    // Text with its link is a clipping (a note), however many lines it has.
    suggestedKind: input.requestedKind ?? (withUrl ? 'note' : suggestedQuickEntryKind({ text, imageDataUrl, fileCount: (input.files?.length ?? 0) + (input.captureCount ?? 0) })),
    projectId: clean(input.projectId) || undefined,
    source: input.source,
  }
}

export function planSmartQuickEntry(input: QuickEntryInput): NormalizedQuickEntry {
  return normalizeQuickEntryInput({ ...input, source: input.source || 'smart-add' })
}

export function suggestedQuickEntryKind(input: { text?: string; imageDataUrl?: string; fileCount?: number }): InboxImportKind {
  if (clean(input.imageDataUrl) || (input.fileCount ?? 0) > 0) return 'note'
  const text = clean(input.text)
  // Empty text stays a note here. Quick Entry's dialog defaults a blank capture to Task.
  if (!text) return 'note'
  if (inboxImportLines(text).length > 1) return 'task'
  if (singleLineLooksTaskLike(text)) return 'task'
  return 'note'
}

/**
 * The entry's text: the shared text, or else the shared HTML as readable text (parsed into an
 * inert document and flattened, never rendered: SEC-2), with the shared URL kept beside it.
 */
function normalizedText(input: QuickEntryInput): { text: string; withUrl: boolean } {
  const text = clean(input.text) || readableHtmlText(input.html)
  const url = clean(input.url)
  if (!url) return { text, withUrl: false }
  if (!text) return { text: url, withUrl: false }
  // Already beside its link: still a clipping, so the kind stays a note. Do not append the url again.
  if (text.includes(url)) return { text, withUrl: true }
  return { text: `${text}\n\n${url}`, withUrl: true }
}

function readableHtmlText(html: string | undefined) {
  const source = clean(html)
  if (!source) return ''
  const readable = extractReadableFromHtml(source)
  return (readable.markdown || readable.text || readable.title).trim()
}

function clean(value: string | undefined) {
  return value?.trim() ?? ''
}

function singleLineLooksTaskLike(text: string) {
  if (/\n/u.test(text)) return false
  const normalized = text.trim()
  if (!normalized) return false
  if (/^(todo|task|reminder):\s+\S/iu.test(normalized)) return true
  if (/^(call|email|text|send|write|review|schedule|book|buy|pick up|finish|fix|ship|follow up|submit|pay|check|make|create|update|ask)\b/iu.test(normalized)) return true
  return /(?:\bby\b|\bdue\b|\btomorrow\b|\btoday\b|\btonight\b)$/iu.test(normalized) && normalized.length <= 120
}
