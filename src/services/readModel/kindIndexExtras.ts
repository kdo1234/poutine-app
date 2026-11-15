import type { VaultWriteDb } from './vaultScope'

/** A kind's side tables: created with the schema, written with its row, cleared with it. */
export type IndexExtras = {
  schemaSql: () => string[]
  upsert?: (target: VaultWriteDb, record: Record<string, unknown>) => void
  remove?: (target: VaultWriteDb, id: string) => void
}
