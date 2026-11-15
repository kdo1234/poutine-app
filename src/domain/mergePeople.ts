import type { PersonRecord, WorkspaceObject } from './types'
import {
  earliestCreatedAt,
  mergeObjects,
  sortedById,
} from './mergeHelpers'
import { combinedRecord } from './kindRecordPolicies'
import { mergePersonGroup } from './personAutoMerge'

export type PersonMergeProvenance = {
  mergedAt: string
  survivorId: string
  survivorName: string
  mergedPeople: Array<{ id: string; name: string }>
}

export type MergePeopleInput = {
  people: PersonRecord[]
  allObjects: WorkspaceObject[]
  vaultSettings: { currentUserId?: string }
  now: string
  /** Chosen survivor. The smallest id when this is absent or not in the set. */
  chosenId?: string
}

export type MergePeopleResult = {
  survivor: PersonRecord
  deletedPersonIds: string[]
  idRedirects: Record<string, string>
  updatedReferencingObjects: WorkspaceObject[]
  updatedVaultSettings?: { currentUserId: string }
  provenance: PersonMergeProvenance
}

export function mergePeople({ people, allObjects, vaultSettings, now, chosenId }: MergePeopleInput): MergePeopleResult {
  const merged = mergeObjects('person', people, allObjects, now, {
    chosenId,
    compose: ({ survivorBase, ordered }) => {
      const combined = combinedRecord('person', survivorBase, ordered)
      // Emails, phones, organization/title, provenance and the `mergedIds`
      // redirect map merge like the post-sync auto-merge; names, flags and
      // timestamps keep this user-chosen merge's rules.
      return {
        ...mergePersonGroup(people, survivorBase.id),
        archived: survivorBase.archived,
        createdAt: earliestCreatedAt(people),
        updatedAt: now,
        pinned: people.some((person) => person.pinned),
        favorite: combined.favorite,
        firstName: combined.firstName ?? '',
        lastName: combined.lastName ?? '',
      }
    },
  })
  const deletedIdsSet = new Set(merged.deletedIds)
  const others = sortedById(people).filter((person) => deletedIdsSet.has(person.id))

  let updatedVaultSettings: { currentUserId: string } | undefined
  if (vaultSettings.currentUserId && deletedIdsSet.has(vaultSettings.currentUserId)) {
    updatedVaultSettings = { currentUserId: merged.survivor.id }
  }

  return {
    survivor: merged.survivor,
    deletedPersonIds: merged.deletedIds,
    idRedirects: merged.idRedirects,
    updatedReferencingObjects: merged.updatedReferencingObjects,
    updatedVaultSettings,
    provenance: {
      mergedAt: now,
      survivorId: merged.survivor.id,
      survivorName: personDisplayName(people.find((person) => person.id === merged.survivor.id) ?? merged.survivor),
      mergedPeople: others.map((person) => ({ id: person.id, name: personDisplayName(person) })),
    },
  }
}

export function buildProvenanceNoteBody(provenance: PersonMergeProvenance): string {
  const lines = [
    'Person merge provenance',
    '',
    `- Merged on ${provenance.mergedAt}`,
    `- Survivor: ${provenance.survivorId}`,
    `- Survivor name: ${provenance.survivorName}`,
    '- Merged people:',
    ...provenance.mergedPeople.map((p) => `  - ${p.id}: ${p.name}`),
  ]
  return lines.join('\n')
}

function personDisplayName(p: PersonRecord): string {
  return [p.firstName, p.lastName].filter(Boolean).join(' ')
}
