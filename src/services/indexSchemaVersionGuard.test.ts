import { describe, expect, it } from 'vitest'
import { fnv1a32 } from '../domain/fnv1a'
import { workspaceIndexSchemaSql, workspaceIndexSchemaVersion } from './sqliteIndex'

// STORE-7: an index is rebuilt, never migrated, and only a new file version
// (index-v<N>.sqlite) rebuilds it. A table or column change without a new version reuses an
// existing index whose tables lack the change, and every write to them fails (the task and note
// tags field did this: "table notes has no column named tags"). So the DDL's hash is pinned
// beside the version. When this fails because the DDL changed, raise workspaceIndexSchemaVersion
// (with its comment in sqliteIndex.ts) and pin both values here; never re-pin the hash alone.
describe('workspace index file version (STORE-7)', () => {
  it('names a new file version whenever the index DDL changes', () => {
    expect({ version: workspaceIndexSchemaVersion, ddl: fnv1a32(workspaceIndexSchemaSql().join('\n')) }).toEqual({ version: 37, ddl: 2129283792 })
  })
})
