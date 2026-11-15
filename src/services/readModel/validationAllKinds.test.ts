import { describe, expect, it } from 'vitest'
import { installReadModelSchema, validateConfiguredReadModelRows } from './index'
import { validateReadModelRow } from './validation'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'

// KIND-2: per-row and table-wide validation cover every configured kind, not a hand-listed six.
describe('read-model validation covers every configured kind', () => {
  async function teamDb() {
    const index = nodeTestIndex()
    installReadModelSchema(testReadModelDb(index))
    const db = testReadModelDb(index)
    db.run('INSERT INTO "team" ("vault_id", "id", "path", "name", "description", "pinned", "archived", "createdAt", "updatedAt") VALUES (\'vault_test\', ?, ?, ?, ?, 0, 0, ?, ?)', [
      'team_bad', 'team/team_bad.toml', 'Platform', '', '2026-06-27 10:00', '2026-06-27T10:05:00.000Z',
    ])
    db.run('INSERT INTO "team_members" ("vault_id", "teamId", "personId") VALUES (\'vault_test\', ?, ?)', ['team_bad', 'person_missing'])
    return db
  }

  it('validates the row an upsert wrote for a generated kind', async () => {
    const db = await teamDb()
    expect(validateReadModelRow(db, 'team', 'team_bad').issues.map((issue) => [issue.severity, issue.code, issue.id])).toEqual(expect.arrayContaining([
      ['error', 'invalid-utc-instant', 'team_bad'],
    ]))
  })

  it('reports table-wide issues and join reference warnings for a generated kind', async () => {
    const db = await teamDb()
    const issues = validateConfiguredReadModelRows(db).issues.filter((issue) => issue.kind === 'team')
    expect(issues.map((issue) => [issue.severity, issue.code, issue.id])).toEqual(expect.arrayContaining([
      ['error', 'invalid-utc-instant', 'team_bad'],
      ['error', 'fts-index-mismatch', ''],
      ['warning', 'missing-reference', 'team_bad'],
    ]))
  })
})
