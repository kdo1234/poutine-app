import type { PeopleFieldTarget } from '../components/panelComposition'
import { isPoutineId } from '../domain/ids'
import { peopleFieldDraftBinding } from '../domain/objectKindPeopleConfig'
import { insertTranscriptValue, type TextSelectionRange } from '../domain/transcriptText'
import { peopleFieldDraftValue, peopleFieldDraftValues } from './peopleFieldDraft'
import { debugPeoplePickerFlow, peoplePickerTargetSummary } from './peoplePickerFlowDebug'
import type { PersonReferenceResolution } from './personDirectory'

export interface PeopleArrayActionsContext {
  draftField: <T>(objectKey: string, field: string, fallback: T) => T
  patchDraft: (objectKey: string, field: string, value: unknown) => void
  /** A choosing moment's resolution (a dictated name): the one person resolver, through the reader. */
  resolvePersonReferences: (texts: readonly string[]) => Promise<PersonReferenceResolution[]>
}

/**
 * Adds and removes people in any kind's people field (KIND-2): which field comes from the
 * kind's schema binding, never a kind branch. A people draft holds person ids (KIND-3):
 * a pick adds the picked person's id, and nothing here matches a name.
 */
export function makePeopleArrayActions(ctx: PeopleArrayActionsContext) {
  /** Adds the person `personId` (a picked option, a created person) to the field. */
  function addPeopleToField(target: PeopleFieldTarget, personId: string) {
    debugPeoplePickerFlow('peopleArrayActions:addPeopleToField:start', { personId, target: peoplePickerTargetSummary(target) })
    const binding = peopleFieldDraftBinding(target.kind, target.field)
    const id = personId.trim()
    if (!binding || !isPoutineId(id, 'person')) return
    const current = peopleFieldDraftValues(binding, target, ctx)
    if (!current.includes(id)) ctx.patchDraft(target.draftKey, binding.field, peopleFieldDraftValue(binding, [...current, id]))
    ctx.patchDraft(target.draftKey, binding.inputDraftField, '')
  }

  function removePersonFromField(target: PeopleFieldTarget, personId: string) {
    const binding = peopleFieldDraftBinding(target.kind, target.field)
    if (!binding) return
    const current = peopleFieldDraftValues(binding, target, ctx)
    ctx.patchDraft(target.draftKey, binding.field, peopleFieldDraftValue(binding, current.filter((existing) => existing !== personId)))
  }

  /**
   * A dictated name, at its choosing moment: resolved once through the person resolver.
   * The person it names is added by id; otherwise (ambiguous, nobody) the text goes into
   * the field's input, where it shows as unresolved until the user picks a person. `ambiguous`
   * says several people matched, so the field can say so.
   */
  async function dictatePersonIntoField(target: PeopleFieldTarget, text: string, selection?: TextSelectionRange | null, currentInput?: string): Promise<{ ambiguous: boolean }> {
    const binding = peopleFieldDraftBinding(target.kind, target.field)
    if (!binding || !text.trim()) return { ambiguous: false }
    const [person] = await ctx.resolvePersonReferences([text])
    if (person?.id) {
      addPeopleToField(target, person.id)
      return { ambiguous: false }
    }
    const input = currentInput ?? ctx.draftField(target.draftKey, binding.inputDraftField, '')
    ctx.patchDraft(target.draftKey, binding.inputDraftField, insertTranscriptValue(input, text.trim(), ' ', selection))
    return { ambiguous: Boolean(person?.ambiguousIds?.length) }
  }

  return { addPeopleToField, removePersonFromField, dictatePersonIntoField }
}
