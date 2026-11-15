import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { expectPerKindSnapshots } from '../../test/perKindSnapshot'
import { readModelConfigForKind, readModelKindConfigs } from './config'
import { deriveReadModelSchemaSql } from './schema'
import { readModelSchemaVersion } from './version'

/**
 * The read-model half of kind-registry parity. The domain half
 * (`src/domain/kindRegistryParity.test.ts`) snapshots schemas, rules, storage
 * and merge policy. These snapshots stay in that directory so the files do not move.
 */

function visible(value: unknown) {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => {
    if (item === undefined) return '<undefined>'
    if (item instanceof RegExp) return `<regexp ${item.source} ${item.flags}>`
    return item
  })) as unknown
}

const domainDir = path.resolve(__dirname, '../../domain')
const snapshotsOf = (group: string, entries: Record<string, unknown>) => expectPerKindSnapshots(domainDir, 'kindRegistryParity', group, entries)

describe('kind registry read-model parity', () => {
  it('keeps every read-model config', async () => {
    await snapshotsOf('readModelConfigs', Object.fromEntries(readModelKindConfigs.map((config) => [config.kind, visible(readModelConfigForKind(config.kind))])))
  })

  it('keeps the derived SQLite schema and its hash (the index file version is pinned in indexSchemaVersionGuard.test.ts)', async () => {
    await snapshotsOf('sqliteSchema', { schema: deriveReadModelSchemaSql() })
    expect(readModelSchemaVersion).toBe(2219377584)
  })
})
