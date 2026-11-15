import type { ObjectReferenceKind, ObjectReferenceResolverInput } from '../domain/objectReferences'
import { objectReferenceKindFromId, resolveObjectReference } from '../domain/objectReferences'
import { objectReferenceIdsInMarkdown } from '../domain/objectReferenceLinks'
import { isObjectKind, objectKindUiLabel } from '../domain/objectKindConfig'
import type { NoteRecord } from '../domain/types'

type NoteEmbeddedObjectItem = {
  kind: ObjectReferenceKind
  id: string
  title: string
  subtitle?: string
  source: 'embedded' | 'metadata'
  blockKey?: string
  occurrenceIndex: number
}

export type NoteEmbeddedObjectsModel = {
  byBlockKey: Record<string, NoteEmbeddedObjectItem[]>
  metadataItems: NoteEmbeddedObjectItem[]
  totalCount: number
}

type NoteEmbeddedObjectsInput = {
  note: Pick<NoteRecord, 'body' | 'projectId' | 'taskId' | 'people' | 'transcriptId'>
  references?: ObjectReferenceResolverInput
}

type MarkdownBlock = {
  key: string
  text: string
}

export function buildNoteEmbeddedObjectsModel({
  note,
  references = {},
}: NoteEmbeddedObjectsInput): NoteEmbeddedObjectsModel {
  const byBlockKey: Record<string, NoteEmbeddedObjectItem[]> = {}
  let occurrenceIndex = 0

  for (const block of markdownBlocks(note.body)) {
    const seenInBlock = new Set<string>()
    const items: NoteEmbeddedObjectItem[] = []
    for (const id of objectReferenceIdsInMarkdown(block.text)) {
      const kind = objectReferenceKindFromId(id)
      if (!kind) continue
      const key = `${kind}:${id}`
      if (seenInBlock.has(key)) continue
      seenInBlock.add(key)
      items.push(linkedItem(kind, id, 'embedded', occurrenceIndex++, references, {
        blockKey: block.key,
        subtitle: labelForKind(kind),
      }))
    }
    if (items.length > 0) byBlockKey[block.key] = items
  }

  const metadataItems = noteMetadataItems(note, references, occurrenceIndex)
  const embeddedCount = Object.values(byBlockKey).reduce((total, items) => total + items.length, 0)
  return {
    byBlockKey,
    metadataItems,
    totalCount: embeddedCount + metadataItems.length,
  }
}

export function markdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.split(/\r?\n/)
  const blocks: MarkdownBlock[] = []
  let start = 0
  let buffer: string[] = []
  let blockIndex = 0

  const flush = (endLine: number) => {
    if (buffer.length === 0) return
    blocks.push({
      key: `block:${start + 1}:${endLine + 1}:${blockIndex++}`,
      text: buffer.join('\n'),
    })
    buffer = []
  }

  lines.forEach((line, index) => {
    if (!line.trim()) {
      flush(index - 1)
      start = index + 1
      return
    }
    if (buffer.length === 0) start = index
    buffer.push(line)
  })
  flush(lines.length - 1)
  return blocks
}

export { objectReferenceIdsInMarkdown } from '../domain/objectReferenceLinks'

function noteMetadataItems(
  note: Pick<NoteRecord, 'projectId' | 'taskId' | 'people' | 'transcriptId'>,
  references: ObjectReferenceResolverInput,
  startIndex: number,
): NoteEmbeddedObjectItem[] {
  const candidates: Array<{ kind: ObjectReferenceKind; id?: string; subtitle: string }> = [
    { kind: 'project', id: note.projectId, subtitle: 'Project' },
    { kind: 'task', id: note.taskId, subtitle: 'Task' },
    ...(note.people ?? []).map((id) => ({ kind: 'person' as const, id, subtitle: 'Person' })),
    { kind: 'transcript', id: note.transcriptId, subtitle: 'Transcript' },
  ]
  return candidates
    .filter((candidate): candidate is { kind: ObjectReferenceKind; id: string; subtitle: string } => Boolean(candidate.id))
    .map((candidate, offset) => linkedItem(candidate.kind, candidate.id, 'metadata', startIndex + offset, references, { subtitle: candidate.subtitle }))
}

function linkedItem(
  kind: ObjectReferenceKind,
  id: string,
  source: NoteEmbeddedObjectItem['source'],
  occurrenceIndex: number,
  references: ObjectReferenceResolverInput,
  extras: Pick<NoteEmbeddedObjectItem, 'blockKey' | 'subtitle'> = {},
): NoteEmbeddedObjectItem {
  const resolved = resolveObjectReference({ kind, id }, references)
  return {
    kind: resolved.kind,
    id: resolved.id,
    title: resolved.title,
    source,
    occurrenceIndex,
    ...extras,
  }
}

function labelForKind(kind: ObjectReferenceKind) {
  if (isObjectKind(kind)) return objectKindUiLabel(kind)
  if (kind === 'chat') return 'Chat'
  return 'Day'
}
