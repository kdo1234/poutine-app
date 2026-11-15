/**
 * The ReferencesContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { PersonReferenceResolution } from '../personDirectory'
import type { ObjectKind } from '../../domain/types'

/**
 * Core slice owned by the outer ReferencesProvider (lifted to outer AppShell).
 *
 * Self-sourcing: depends only on VaultRecords and the workspace read model. A reference
 * is its id (KIND-3): personNamesForIds is display only (loaded people first, for unsaved
 * edits, then single-object read-model lookups). The two choosing-moment resolvers turn
 * a non-interactive chooser's text (dictation, an added name) into an id once, through
 * the reader. (Picker options: see referenceOptionSearch.ts.)
 */
export interface ReferencesCoreApi {
  personNamesForIds: (ids: readonly string[]) => string[]
  /** A choosing moment's person resolution (a dictated name): through the reader,
   *  waiting for the answers (the one person resolver, src/domain/personResolver.ts). */
  resolvePersonReferences: (texts: readonly string[]) => Promise<PersonReferenceResolution[]>
  /** A choosing moment for any kind (src/app/referenceChoosing.ts): the draft value the text
   *  stores — the id it names, else the text itself, which then shows as unresolved. */
  chooseReferenceDraftValue: (kind: ObjectKind, text: string, mode?: 'exact' | 'closest') => Promise<string>
}

/**
 * Combined References API exposed to consumers: id → label and id → current id (a merged
 * person follows its survivor) on top of the owned core slice. Nothing here turns a
 * name into an id.
 */
export interface ReferencesApi extends ReferencesCoreApi {
  /** The live id of a person id: itself, or the survivor of a merged-away id ('' for a non-id). */
  personCurrentId: (id: string) => string
  personReferenceLabel: (value: string) => string
  /** The shared READ-5 message while the person lookups behind labels can't be answered, else ''. */
  personLookupUnavailableMessage: () => string
}

/**
 * Bridge slice injected by AppShellInner (closes over the app shell's person directory).
 */
export interface ReferencesBridgeSlice {
  personCurrentId: ReferencesApi['personCurrentId']
  personReferenceLabel: ReferencesApi['personReferenceLabel']
  personLookupUnavailableMessage: ReferencesApi['personLookupUnavailableMessage']
}
