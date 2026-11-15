import { quickAddTriggerKind } from '../domain/quickAddChips'
import { parseQuickAdd, withoutResolvedMentions } from '../domain/quickAddTokens'
import { inlineNoteRecord, type InlineNoteCreateOptions, type InlineNoteScope } from '../domain/inlineNoteScope'
import { vaultPathForObject } from '../domain/objectSchemas'
import type { NoteRecord } from '../domain/types'
import type { ReadModelReader } from '../services/readModel/client/types'
import { saveObjectRequest, throwIfMutationFailed, type ObjectMutationReport, type SaveManyRequest, type SaveObjectRequest } from './objectMutationCoordinator'
import { resolveTypedMentions } from './personDirectory'
import { quickAddCreatedMutations } from './quickAddRecords'

export type InlineQuickAddNoteDeps = {
  readModel: ReadModelReader | null
  currentUserId: string
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  openNotePanel: (id: string) => void
}

/**
 * An "Add note…" row's note (docs/quick-add-design.md, unit 5). The row cut its tags and merged
 * its picks into `scope`; an @name typed but not picked resolves once, here, as for tasks
 * (KIND-3). Created people and projects are saved first, then the note; ⌘↩ opens it.
 */
export async function createInlineQuickAddNote(
  body: string,
  scope: InlineNoteScope,
  options: InlineNoteCreateOptions,
  deps: InlineQuickAddNoteDeps,
): Promise<NoteRecord | null> {
  const [first = '', ...rest] = body.split(/\r?\n/u)
  const mentions = parseQuickAdd(first, { ignore: options.ignoredTokens, readDueAndUrgency: false }).mentions
  const people = mentions.length > 0 ? await resolveTypedMentions(deps.readModel, mentions, { currentUserId: deps.currentUserId }) : []
  const resolvedNames: string[] = []
  const peopleIds = [...(scope.people ?? [])]
  mentions.forEach((mention, index) => {
    const person = people[index]
    if (!person?.id || person.ambiguousIds?.length) return
    resolvedNames.push(mention)
    if (!peopleIds.includes(person.id)) peopleIds.push(person.id)
  })
  const text = [withoutResolvedMentions(first, resolvedNames) || first, ...rest].join('\n')
  const note = inlineNoteRecord(text, { ...scope, people: peopleIds })
  if (!note) return null
  const created = (options.created ?? []).map((item) => ({ kind: quickAddTriggerKind(item.trigger), id: item.id, name: item.name }))
  if (created.length > 0) {
    throwIfMutationFailed(await deps.saveManyObjectMutations({ source: 'orchestrator', mutations: quickAddCreatedMutations(created) }))
  }
  throwIfMutationFailed(await deps.saveObjectMutation(saveObjectRequest('note', note, undefined, 'orchestrator', vaultPathForObject('note', note.id))))
  if (options.open) deps.openNotePanel(note.id)
  return note
}
