import { localDateKey } from './dateKeys'
import { createNote, createTask } from './markdown'
import { checklistLineMarker } from './markdownChecklistMarker'
import { imageExtensionFor } from './mediaTypes'
import { inboxProjectId } from './inboxProject'
import { parseQuickAdd, withoutResolvedMentions } from './quickAddTokens'
import type { QuickAddCreatedRecord } from './inlineTaskScope'
import type { NoteRecord, TaskRecord } from './types'
import { tagsPatch } from './taskNoteTags'
import { base64ToBytes } from '../platform/base64Bytes'

export type InboxImportKind = 'note' | 'task' | 'task-list'

/** A shared file (a Mac share's staged image or file, SM3): the caller saves it as a source (`saveCapturedFiles`), never as a note asset. */
export type InboxImportFile = {
  name: string
  mimeType: string
  bytes: Uint8Array
}

export type InboxImportInput = {
  kind: InboxImportKind
  text: string
  imageDataUrl?: string
  projectId?: string
  /** Quick-add tokens the user turned back into text (`quickAddTokenKey`). */
  ignoredTokens?: readonly string[]
  /** Each @name that resolved to one person, with that person's id (KIND-3). */
  people?: ReadonlyMap<string, string>
  /** People picked from the `@` popup (their ids), for the task the first line makes. */
  assignees?: readonly string[]
  /** People the `@` popup's "Create person" row named (their ids are among `assignees`): saved with the capture. */
  created?: readonly QuickAddCreatedRecord[]
  today?: Date
}

type InboxImportAsset = {
  vaultRelativePath: string
  markdownPath: string
  bytes: Uint8Array
  /** The note links an image inline and any other file as a link. */
  link: 'image' | 'file'
  label: string
}

export type InboxImportObject =
  | { kind: 'note'; object: NoteRecord; assets?: InboxImportAsset[]; created?: undefined }
  | { kind: 'task'; object: TaskRecord; assets?: InboxImportAsset[]; /** The task a capture creates, for the Created · Open · Undo notice (a linked note has none). */ created?: { id: string; name: string } }

/** One line of a pasted list: its text without the bullet, number or checklist marker, and whether a `[x]` marker made it done. */
export type InboxImportLine = { text: string; done: boolean }

export function inboxImportLines(text: string): InboxImportLine[] {
  return text
    .split(/\r?\n/u)
    .map((line): InboxImportLine => {
      const checklist = checklistLineMarker(line)
      if (checklist) return { text: checklist.text, done: checklist.checked }
      return { text: line.trim().replace(/^[-*]\s+/u, '').replace(/^\d+[.)]\s+/u, ''), done: false }
    })
    .filter((line) => Boolean(line.text))
}

export function suggestedInboxImportKind(text: string, imageDataUrl?: string, fileCount = 0): InboxImportKind {
  if (imageDataUrl || fileCount > 0) return 'note'
  const lines = inboxImportLines(text)
  return lines.length > 1 ? 'task-list' : 'note'
}

function decodeImageDataUrl(imageDataUrl?: string) {
  const match = imageDataUrl?.match(/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/iu)
  if (!match) return null
  const [, mimeType = '', encoded = ''] = match
  const base64 = encoded.replace(/\s/gu, '')
  try {
    const bytes = base64ToBytes(base64)
    const extension = imageExtensionFor(bytes, mimeType)
    return extension ? { bytes, extension } : null
  } catch {
    // best-effort: image bytes that cannot be decoded yield no image
    return null
  }
}

function noteAsset(noteId: string, markdownPath: string, bytes: Uint8Array, link: InboxImportAsset['link'], label: string): InboxImportAsset {
  return { markdownPath, vaultRelativePath: `note/assets/${noteId}/${markdownPath}`, bytes, link, label }
}

/** The note's assets: the clipboard image clipping. A shared file is a source, saved by the caller. */
function noteAssetsForImport(noteId: string, imageDataUrl: string | undefined): InboxImportAsset[] {
  const decoded = decodeImageDataUrl(imageDataUrl)
  return decoded ? [noteAsset(noteId, `image-clipping.${decoded.extension}`, decoded.bytes, 'image', 'Image clipping')] : []
}

function noteBodyForImport(text: string, assets: readonly InboxImportAsset[]) {
  const links = assets.map((asset) => `${asset.link === 'image' ? '!' : ''}[${asset.label}](${asset.markdownPath})`)
  return [text.trim(), ...links].filter(Boolean).join('\n\n')
}

function inboxNoteWithAssets(text: string, imageDataUrl: string | undefined, projectId: string) {
  const note = createNote('', text.trim())
  const assets = noteAssetsForImport(note.id, imageDataUrl)
  return { note: { ...note, body: noteBodyForImport(text, assets), projectId }, assets }
}

function inboxTaskFromImport(line: InboxImportLine, projectId = inboxProjectId) {
  return createTask(line.text.trim(), line.done ? { projectId, status: 'done', completedAt: localDateKey() } : { projectId })
}

/** Where the line that becomes a task's title is in `text`: its first non-blank line, as typed. */
export function quickEntryTitleRange(text: string): { start: number; text: string } {
  for (const line of text.matchAll(/[^\r\n]+/gu)) {
    if (line[0].trim() !== '') return { start: line.index, text: line[0] }
  }
  return { start: text.length, text: '' }
}

/** The @names a task capture's lines mention, for the save to resolve once (KIND-3). */
export function quickEntryMentions(input: Pick<InboxImportInput, 'kind' | 'text' | 'ignoredTokens' | 'today'>): string[] {
  if (input.kind === 'note') return []
  const lines = input.kind === 'task' ? inboxImportLines(input.text).slice(0, 1) : inboxImportLines(input.text)
  const names = lines.flatMap((line) => parseQuickAdd(line?.text ?? '', { today: input.today, ignore: input.ignoredTokens }).mentions)
  return [...new Set(names)]
}

/** One captured line as a task: its date, urgency and resolved people read out of the title. */
function quickEntryTask(line: InboxImportLine, input: InboxImportInput, projectId: string, picked: readonly string[] = []): TaskRecord {
  // A task has a tags field: `#tag` leaves the title for it.
  const parsed = parseQuickAdd(line.text, { today: input.today, ignore: input.ignoredTokens, cutTags: true })
  const resolved = parsed.mentions.filter((name) => input.people?.has(name))
  const assignees = [...new Set([...picked, ...resolved.map((name) => input.people?.get(name) ?? '')])].filter(Boolean)
  // A line that is only a date ("tomorrow") keeps its words as the title.
  const title = withoutResolvedMentions(parsed.title, resolved) || line.text
  const task = inboxTaskFromImport({ text: title, done: line.done }, projectId)
  return {
    ...task,
    ...(parsed.dueDate ? { dueDate: parsed.dueDate } : {}),
    ...(parsed.urgent ? { urgent: true } : {}),
    ...(assignees.length > 0 ? { assignees } : {}),
    ...tagsPatch(parsed.tags),
  }
}

export function inboxObjectsFromImport(input: InboxImportInput): InboxImportObject[] {
  const text = input.text.trim()
  const projectId = input.projectId?.trim() || inboxProjectId
  if (!text && !input.imageDataUrl) return []
  if (input.kind === 'task') {
    // The first line is the title, later lines are the linked note.
    const [first, ...rest] = inboxImportLines(text)
    if (!first) return []
    const task = quickEntryTask(first, input, projectId, input.assignees)
    const entries: InboxImportObject[] = [{ kind: 'task', object: task, created: task }]
    const noteBody = rest.map((line) => line.text).join('\n')
    if (noteBody) {
      entries.push({ kind: 'note', object: { ...createNote('', noteBody), taskId: task.id, projectId } })
    }
    return entries
  }
  if (input.kind === 'task-list') {
    return inboxImportLines(text).map((line) => {
      const task = quickEntryTask(line, input, projectId)
      return { kind: 'task' as const, object: task, created: task }
    })
  }
  const { note, assets } = inboxNoteWithAssets(text, input.imageDataUrl, projectId)
  return [{ kind: 'note', object: note, assets: assets.length > 0 ? assets : undefined }]
}
