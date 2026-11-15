import { fnv1a32 } from '../../domain/fnv1a'
import { deriveReadModelSchemaSql } from './schema'

/** A hash of the derived read-model DDL (diagnostics: the read-model status names it). */
export const readModelSchemaVersion = deriveReadModelSchemaVersion()

export function deriveReadModelSchemaVersion(schemaSql: readonly string[] = deriveReadModelSchemaSql()) {
  return fnv1a32(schemaSql.join('\n'))
}
