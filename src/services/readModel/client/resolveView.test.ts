import { describe, expect, it } from 'vitest'
import { nodeTestIndex } from '../../../test/readModelTestDb'
import { taskRecordFixture } from '../../../test/recordFixtures'
import { fakeReadModelReader, testReadModelReader } from '../../../test/readModelTestClient'
import { resolveReadModelView } from './resolveView'
import { viewListRows } from './typedReads'

// READ-7: a view-based helper reused outside render — every question it asks is fetched
// through the reader and the helper re-runs until it has all its answers.

describe('resolveReadModelView (READ-7)', () => {
  it('answers dependent questions by re-running the helper', async () => {
    const index = nodeTestIndex({ vaultId: 'vault_resolve' })
    index.indexWorkspaceDelta({ root: '', objects: [taskRecordFixture({ id: 'task_one', name: 'One' }), taskRecordFixture({ id: 'task_two', name: 'Two' })] })
    let passes = 0
    const result = await resolveReadModelView(testReadModelReader(index), (view) => {
      passes += 1
      const count = viewListRows(view, { kind: 'task', page: { limit: 1, offset: 0 } })?.totalCount
      if (count === undefined) return null
      // A second question that depends on the first answer.
      return viewListRows(view, { kind: 'task', page: { limit: count, offset: 0 } })?.rows.map((row) => row.id).sort() ?? null
    })
    expect(result).toEqual(['task_one', 'task_two'])
    expect(passes).toBe(3)
  })

  it('answers a failed read as undefined (the helper\'s unavailable path)', async () => {
    const result = await resolveReadModelView(fakeReadModelReader({}), (view) => view.read('personRoster', {}) ?? 'unavailable')
    expect(result).toBe('unavailable')
  })

  it('reads another scope through the same client', async () => {
    const scopes: unknown[] = []
    const reader = fakeReadModelReader({ personRoster: (_args, scope) => { scopes.push(scope); return [] } }, 'vault_a')
    await resolveReadModelView(reader, (view) => view.withScope('vault_b').read('personRoster', {}))
    expect(scopes).toEqual(['vault_b'])
  })
})
