import type { ObjectKind } from '../domain/types'
import type { ReferenceSearches } from './referenceOptionSearch'
import { objectPickerSizes } from '../domain/objectPickerSizes'

type ChatContextOption = { id: string; label: string }

/** The options of one chat-context switcher (person, project, task, …). */
export type ChatContextOptions = (kind: ObjectKind, currentId: string) => readonly ChatContextOption[]

/**
 * Chat-context switcher options from the read model: the current object
 * first (its label by a single-object lookup), then the kind's most recently
 * updated objects from the generic reference search (bounded, whole vault,
 * labelled like reference pickers). No loaded-record lists; without a read
 * model only the current object is offered.
 */
export function chatContextOptionsFromReadModel(searches: ReferenceSearches): ChatContextOptions {
  return (kind, currentId) => {
    const options = searches.forKind(kind)('', objectPickerSizes.chatContext).map((reference) => ({ id: reference.id, label: reference.title || reference.id }))
    const current = currentId.trim()
    if (current && !options.some((option) => option.id === current)) {
      options.unshift({ id: current, label: searches.labelForId(kind, current) })
    }
    return options
  }
}
