/**
 * "Select these too" (plan 59): the pure part. `linksTo` holds, for every object gathered, the
 * ids it links to with a link that counts. A set can be deleted when nothing outside it links
 * into it. This keeps the largest such subset of `selected`.
 */
export type DeleteLinkGraph = ReadonlyMap<string, ReadonlySet<string>>

/**
 * The greatest fixed point: drop whatever is undeletable or has a linker outside the set; what it
 * links to then has an outside linker too, and so on. Cycles and mutual links stay deletable.
 * Linear in the edges (each object is dropped once).
 */
export function closedDeleteSet(selected: ReadonlySet<string>, linksTo: DeleteLinkGraph, undeletable: ReadonlySet<string> = new Set()): Set<string> {
  const kept = new Set(selected)
  const dropped: string[] = []
  const drop = (id: string) => {
    if (kept.delete(id)) dropped.push(id)
  }
  for (const id of undeletable) drop(id)
  for (const [from, targets] of linksTo) {
    if (kept.has(from)) continue
    for (const target of targets) drop(target)
  }
  for (let from = dropped.pop(); from !== undefined; from = dropped.pop()) {
    for (const target of linksTo.get(from) ?? []) drop(target)
  }
  return kept
}
