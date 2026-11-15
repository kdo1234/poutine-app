import type { ReadModelListKind } from './types'
import type { ReadModelReader, ReadModelView } from './client/types'
import { logRuntimeError } from '../logger'

/**
 * Is `id` an indexed object of `kind` (archived included)? `null` when the
 * index can't say: no read model, or a failing or unavailable read (the
 * `existingObjectIds` operation rejects). The one wrapper for "is this id in
 * the index?" (READ-2): a caller that would create or overwrite on `false`
 * must treat `null` as unknown and refuse, never as absent.
 */
export async function indexHasObject(reader: ReadModelReader | null | undefined, kind: ReadModelListKind, id: string): Promise<boolean | null> {
  if (!reader) return null
  try {
    return (await reader.query('existingObjectIds', { kind, ids: [id] })).length > 0
  } catch (error) {
    logRuntimeError('index.object_presence_read_failed', error)
    return null
  }
}

/**
 * The render-time form of `indexHasObject`: `null` while the view has no
 * answer yet (loading) or the read failed — unknown, never absent (READ-2).
 */
export function indexHasObjectInView(view: ReadModelView | null | undefined, kind: ReadModelListKind, id: string): boolean | null {
  const ids = view?.read('existingObjectIds', { kind, ids: [id] })
  return ids ? ids.length > 0 : null
}
