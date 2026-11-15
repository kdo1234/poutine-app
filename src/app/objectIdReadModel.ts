import type { ObjectKind } from '../domain/types'
import { indexHasObject } from '../services/readModel/indexPresence'
import type { ReadModelReader } from '../services/readModel/client/types'

/**
 * Whether a new object id is used by an object in hand (`loaded`, e.g. one just created and
 * not indexed yet). Synchronous: id minting (`createPageIdForTime`, `createRandomPersonId`)
 * skips loaded candidates with it; the whole vault answers through the reader — a sequential
 * id through `resolveReadModelView` (pages, transcripts), a random one through
 * `unusedObjectId`.
 */
export type ObjectIdTaken = (kind: ObjectKind, id: string) => boolean

export function loadedObjectIdTaken(loaded: (id: string) => boolean = () => false): ObjectIdTaken {
  return (_kind, id) => loaded(id)
}

/** A new id of `kind` unused anywhere in the vault, minted by `mint` (which skips loaded ids). */
export type UnusedObjectId = (kind: ObjectKind, mint: () => string) => Promise<string>

/**
 * A random id unused anywhere in the vault: each candidate `mint` draws is checked through the
 * reader when the id is created (an indexed file, archived included). A candidate the read
 * model cannot answer for is taken as free: minting is not destructive, the save boundary's
 * create-if-absent still refuses to overwrite an existing file.
 */
export async function unusedObjectId(reader: ReadModelReader | null | undefined, kind: ObjectKind, mint: () => string, attempts = 16): Promise<string> {
  let candidate = mint()
  for (let attempt = 1; attempt < attempts; attempt += 1) {
    if (await indexHasObject(reader, kind, candidate) !== true) return candidate
    candidate = mint()
  }
  return candidate
}

export function unusedObjectIdIn(reader: ReadModelReader | null | undefined): UnusedObjectId {
  return (kind, mint) => unusedObjectId(reader, kind, mint)
}
