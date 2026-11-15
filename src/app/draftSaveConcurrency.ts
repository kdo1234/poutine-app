import { deepEqual } from '../domain/deepEqual'
import type { MutableRefObject } from 'react'

export type DraftFieldsByKey = Record<string, Record<string, unknown>>

export type DraftSaveToken = {
  objectKey: string
  generation: number
  snapshot: Record<string, unknown>
}

export type DraftSaveGenerationOptions = {
  shouldTrackField?: (field: string) => boolean
  shouldTrackEntry?: (field: string, value: unknown) => boolean
}

export type IncomingBaseReconciliation<T> =
  | {
    action: 'unchanged'
    base: T
    dirtyDraftBaseChanged: false
  }
  | {
    action: 'adopt-clean-base'
    base: T
    dirtyDraftBaseChanged: false
  }
  | {
    action: 'preserve-dirty-draft'
    base: T
    dirtyDraftBaseChanged: true
  }

export type ReconcileIncomingBaseOptions<T> = {
  currentBase?: T
  incomingBase: T
  objectKey: string
  draftFieldsByKey: DraftFieldsByKey
  hasDraftChanges?: (draft: Record<string, unknown>, currentBase: T | undefined, incomingBase: T) => boolean
  basesEqual?: (left: T | undefined, right: T) => boolean
}

export function createDraftSaveGenerationTracker() {
  const latestGenerationByObjectKey = new Map<string, number>()

  function beginSave(
    objectKey: string,
    draftFieldsByKey: DraftFieldsByKey,
    options: DraftSaveGenerationOptions = {},
  ): DraftSaveToken {
    const generation = (latestGenerationByObjectKey.get(objectKey) ?? 0) + 1
    latestGenerationByObjectKey.set(objectKey, generation)
    return {
      objectKey,
      generation,
      snapshot: draftSnapshotForObject(draftFieldsByKey, objectKey, options),
    }
  }

  function isLatest(token: DraftSaveToken) {
    return latestGenerationByObjectKey.get(token.objectKey) === token.generation
  }

  function nextGeneration(objectKey: string) {
    const generation = (latestGenerationByObjectKey.get(objectKey) ?? 0) + 1
    latestGenerationByObjectKey.set(objectKey, generation)
    return generation
  }

  return { beginSave, isLatest, nextGeneration }
}

function draftSnapshotForObject(
  draftFieldsByKey: DraftFieldsByKey,
  objectKey: string,
  options: DraftSaveGenerationOptions = {},
): Record<string, unknown> {
  const draft = draftFieldsByKey[objectKey] ?? {}
  const entries = Object.entries(draft)
    .filter(([field]) => options.shouldTrackField?.(field) ?? true)
    .filter(([field, value]) => options.shouldTrackEntry?.(field, value) ?? true)
  return Object.fromEntries(entries)
}

export function reconcileIncomingBaseForDraft<T>({
  currentBase,
  incomingBase,
  objectKey,
  draftFieldsByKey,
  hasDraftChanges = (draft) => Object.keys(draft).length > 0,
  basesEqual = (left, right) => left === right,
}: ReconcileIncomingBaseOptions<T>): IncomingBaseReconciliation<T> {
  if (basesEqual(currentBase, incomingBase)) {
    return { action: 'unchanged', base: currentBase ?? incomingBase, dirtyDraftBaseChanged: false }
  }
  const draft = draftFieldsByKey[objectKey] ?? {}
  if (hasDraftChanges(draft, currentBase, incomingBase)) {
    return { action: 'preserve-dirty-draft', base: incomingBase, dirtyDraftBaseChanged: true }
  }
  return { action: 'adopt-clean-base', base: incomingBase, dirtyDraftBaseChanged: false }
}

export function clearSavedDraftFieldsIfUnchanged(
  draftFieldsByKey: DraftFieldsByKey,
  token: DraftSaveToken,
  isLatest: (token: DraftSaveToken) => boolean,
): DraftFieldsByKey {
  if (!isLatest(token)) return draftFieldsByKey
  const currentDraft = draftFieldsByKey[token.objectKey]
  if (!currentDraft) return draftFieldsByKey
  const nextDraft = { ...currentDraft }
  let changed = false

  for (const [field, savedValue] of Object.entries(token.snapshot)) {
    if (deepEqual(currentDraft[field], savedValue)) {
      delete nextDraft[field]
      changed = true
    }
  }

  if (!changed) return draftFieldsByKey
  const nextDrafts = { ...draftFieldsByKey }
  if (Object.keys(nextDraft).length === 0) {
    delete nextDrafts[token.objectKey]
  } else {
    nextDrafts[token.objectKey] = nextDraft
  }
  return nextDrafts
}

export function clearSavedDraftFieldsRefIfUnchanged(
  draftFieldsRef: MutableRefObject<DraftFieldsByKey>,
  setDraftFields: (updater: (current: DraftFieldsByKey) => DraftFieldsByKey) => void,
  token: DraftSaveToken,
  isLatest: (token: DraftSaveToken) => boolean,
) {
  const nextRefValue = clearSavedDraftFieldsIfUnchanged(draftFieldsRef.current, token, isLatest)
  if (nextRefValue === draftFieldsRef.current) return
  draftFieldsRef.current = nextRefValue
  setDraftFields((current) => clearSavedDraftFieldsIfUnchanged(current, token, isLatest))
}

