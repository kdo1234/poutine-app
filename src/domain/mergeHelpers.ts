import type { ObjectKind, WorkspaceObject } from './types'
import { isConfiguredObjectId } from './objectStorage'
import { markdownMayContainObjectReference, maxObjectReferenceDepth, rewriteObjectLinksInMarkdown } from './objectReferenceLinks'
import { compareCodePoints } from './compareCodePoints'

export function sortedById<T extends { id: string }>(records: readonly T[]): T[] {
  return [...records].sort((a, b) => compareCodePoints(a.id, b.id))
}

function buildIdRedirects(deletedIds: readonly string[], survivorId: string): Record<string, string> {
  const redirects: Record<string, string> = {}
  for (const id of deletedIds) redirects[id] = survivorId
  return redirects
}

export function earliestCreatedAt<T extends { createdAt: string }>(records: readonly T[]): string {
  const [first] = records
  if (!first) throw new Error('earliestCreatedAt requires at least one record')
  return records.reduce((earliest, record) => (record.createdAt < earliest ? record.createdAt : earliest), first.createdAt)
}

/** The one survivor rule: the chosen id when it is in the set, otherwise the smallest id.
 *  `createdAt` is the earliest in the set and `updatedAt` is `now`. Input order does not matter. */
export function mergeSurvivor<T extends { id: string; createdAt: string; updatedAt: string }>(
  records: readonly T[],
  now: string,
  chosenId?: string,
): T {
  if (records.length === 0) throw new Error('mergeSurvivor requires at least one record')
  const sorted = sortedById(records)
  const chosen = chosenId ? sorted.find((record) => record.id === chosenId) : undefined
  const base = chosen ?? sorted[0]
  if (!base) throw new Error('mergeSurvivor requires at least one record')
  return { ...base, createdAt: earliestCreatedAt(records), updatedAt: now }
}

/** `survivorId` first, then the rest in id order. Id order when `survivorId` is absent. */
export function recordsWithSurvivorFirst<T extends { id: string }>(records: readonly T[], survivorId: string): T[] {
  const sorted = sortedById(records)
  const survivor = sorted.find((record) => record.id === survivorId)
  if (!survivor) return sorted
  return [survivor, ...sorted.filter((record) => record.id !== survivorId)]
}

/** Id order, excluding `survivorId`. Never "everyone after the smallest id". */
export function deletedIdsInOrder(records: readonly { id: string }[], survivorId: string): string[] {
  return sortedById(records).flatMap((record) => record.id === survivorId ? [] : [record.id])
}

/** Prior `mergedIds` plus ids deleted by this merge, without the survivor, sorted. Empty when there are none. */
export function mergedIdsForSurvivor(
  records: readonly { mergedIds?: readonly string[] | undefined }[],
  survivorId: string,
  deletedIds: readonly string[],
): string[] {
  const ids = new Set<string>()
  for (const record of records) {
    for (const id of record.mergedIds ?? []) if (id !== survivorId) ids.add(id)
  }
  for (const id of deletedIds) if (id !== survivorId) ids.add(id)
  return [...ids].sort((a, b) => compareCodePoints(a, b))
}

export function mergeIdArrays(arrays: readonly string[][]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const arr of arrays) {
    for (const id of arr) {
      if (!seen.has(id)) {
        seen.add(id)
        result.push(id)
      }
    }
  }
  return result
}

export function firstNonEmptyString(values: readonly (string | undefined)[]): string | undefined {
  return values.find((v) => v !== undefined && v !== '') ?? undefined
}

export function appendUniqueNonEmpty(values: readonly (string | undefined)[]): string | undefined {
  const seen = new Set<string>()
  const parts: string[] = []
  for (const v of values) {
    if (v && !seen.has(v)) {
      seen.add(v)
      parts.push(v)
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

/** Every configured id in `idRedirects`, and every markdown object link, anywhere in `object`.
 *  The same object when nothing changes. `updatedAt` becomes `now` unless the object is already newer. */
export function rewriteReferences<T extends WorkspaceObject>(
  object: T,
  idRedirects: Readonly<Record<string, string>>,
  now: string,
): T {
  if (Object.keys(idRedirects).length === 0) return object
  const record = object as unknown as Record<string, unknown>
  let changed = false
  const visit = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') {
      const target = isConfiguredObjectId(value) ? idRedirects[value] : undefined
      if (target && target !== value) {
        changed = true
        return target
      }
      if (markdownMayContainObjectReference(value)) {
        const rewritten = rewriteObjectLinksInMarkdown(value, (id) => idRedirects[id])
        if (rewritten !== value) {
          changed = true
          return rewritten
        }
      }
      return value
    }
    if (depth > maxObjectReferenceDepth || value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) {
      const items = value.map((item) => visit(item, depth + 1))
      const allIds = items.length > 0 && items.every((item): item is string => typeof item === 'string' && isConfiguredObjectId(item))
      return allIds ? [...new Set(items)] : items
    }
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, visit(entry, depth + 1)]))
  }
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    next[key] = key === 'id' || key === 'mergedIds' ? value : visit(value, 0)
  }
  if (!changed) return object
  const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt > now ? record.updatedAt : now
  return { ...next, updatedAt } as T
}

export type MergeObjectsComposeContext<T extends { id: string }> = {
  survivorBase: T
  ordered: T[]
  deletedIds: string[]
  idRedirects: Record<string, string>
}

/** One survivor rule, then one reference rewrite. `compose` fills the survivor's own fields. */
export function mergeObjects<T extends { id: string; createdAt: string; updatedAt: string }>(
  kind: ObjectKind,
  records: readonly T[],
  allObjects: readonly WorkspaceObject[],
  now: string,
  options: {
    chosenId?: string
    compose: (context: MergeObjectsComposeContext<T>) => T
  },
): {
  survivor: T
  deletedIds: string[]
  idRedirects: Record<string, string>
  updatedReferencingObjects: WorkspaceObject[]
} {
  if (records.length < 2) throw new Error(`mergeObjects(${kind}) requires at least 2 records`)
  const survivorBase = mergeSurvivor(records, now, options.chosenId)
  const ordered = recordsWithSurvivorFirst(records, survivorBase.id)
  const deletedIds = deletedIdsInOrder(records, survivorBase.id)
  const idRedirects = buildIdRedirects(deletedIds, survivorBase.id)
  const survivor = options.compose({ survivorBase, ordered, deletedIds, idRedirects })
  const excludeIds = new Set<string>([survivorBase.id, ...deletedIds])
  const updatedReferencingObjects: WorkspaceObject[] = []
  for (const object of allObjects) {
    if (excludeIds.has(object.id)) continue
    const rewritten = rewriteReferences(object, idRedirects, now)
    if (rewritten !== object) updatedReferencingObjects.push(rewritten)
  }
  return { survivor, deletedIds, idRedirects, updatedReferencingObjects }
}

