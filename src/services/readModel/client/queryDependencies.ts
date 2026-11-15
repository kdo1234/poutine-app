import type { ReadModelOpArgs, ReadModelOpName } from './ops'
import type { ReadModelChange } from './types'

/**
 * Which index changes can change an operation's answer (the query cache's invalidation).
 *
 * - `kinds: '*'` — any object or chat row (lists, search, rollups and anything reading
 *   joined or related rows: a task row carries its assignees' and project's names, a project
 *   row its task counts). Meta changes (`embedding`, `indexState`) do not count.
 * - `kinds: [...]` — only those kinds (object kinds or meta kinds); `ids` narrows it to
 *   changes of those objects (a change that names no id still matches).
 * A `*` change (the whole index replaced) matches every dependency.
 *
 * Kept conservative: a dependency may only be narrower than `*` when the operation reads
 * nothing but the named kind's own rows (the kind it is asked about, never a kind named
 * here: KIND-2) — the people and team indexes therefore depend on every object row.
 */
export type ReadModelDependency = { kinds: '*' | readonly string[]; ids?: readonly string[] }

const everyObjectRow: ReadModelDependency = { kinds: '*' }
const metaKinds = new Set(['embedding', 'indexState'])

type DependencyRule<N extends ReadModelOpName> = (args: ReadModelOpArgs<N>) => ReadModelDependency

const embeddings: ReadModelDependency = { kinds: ['*objects', 'embedding'] }

const rules: { [N in ReadModelOpName]?: DependencyRule<N> } = {
  objectIdsWithTitle: (args) => ({ kinds: [args.kind] }),
  objectTitleCandidates: (args) => ({ kinds: [args.kind] }),
  objectTitleMatches: (args) => ({ kinds: [args.kind] }),
  existingObjectIds: (args) => ({ kinds: [args.kind], ids: args.ids }),
  objectColumnValues: (args) => ({ kinds: [args.kind], ids: args.ids }),
  objectIdsWithColumnContaining: (args) => ({ kinds: [args.kind] }),
  fileLinkers: () => everyObjectRow,
  objectIdsWithColumnValue: (args) => ({ kinds: [args.kind] }),
  maxColumnValue: (args) => ({ kinds: [args.kind] }),
  objectAncestorIds: (args) => ({ kinds: [args.kind] }),
  objectDescendantIds: (args) => ({ kinds: [args.kind] }),
  objectSubtreeHeight: (args) => ({ kinds: [args.kind] }),
  objectIdsForKind: (args) => ({ kinds: [args.kind] }),
  indexedVaultCommit: () => ({ kinds: ['indexState'] }),
  pendingEmbeddingTargets: () => embeddings,
  objectEmbeddingStats: () => embeddings,
  semanticSearchRows: () => embeddings,
}

export function readModelDependency<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>): ReadModelDependency {
  const rule = rules[op]
  return rule ? rule(args) : everyObjectRow
}

/** Whether `change` can change an answer with `dependency`. */
export function changeAffects(change: ReadModelChange, dependency: ReadModelDependency): boolean {
  if (change.kind === '*') return true
  const meta = metaKinds.has(change.kind)
  if (dependency.kinds === '*') return !meta
  if (!dependency.kinds.includes(change.kind) && !(dependency.kinds.includes('*objects') && !meta)) return false
  if (!dependency.ids || !change.id) return true
  return dependency.ids.includes(change.id)
}
