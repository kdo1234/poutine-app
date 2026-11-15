import { describe, expect, it } from 'vitest'
import { archivedProjectAncestorsSql, projectSubtreeTaskCountSql } from './projectParentWalk'

describe('project parent SQL walk (READ-1)', () => {
  it('follows parentProjectId with a depth cap for archived ancestors', () => {
    const sql = archivedProjectAncestorsSql({
      activeSql: 'active_project."vault_id" = ?',
      pageIdsSql: 'active_project."id" IN (?)',
      ancestorSameVault: 'ancestor_project."vault_id" = walk."vault_id"',
      shelfSameVault: 'shelf."vault_id" = walk."vault_id"',
      depthCap: 32,
      columns: 'shelf."id"',
    })
    expect(sql).toContain('WITH RECURSIVE "archived_ancestors"')
    expect(sql).toContain('active_project."parentProjectId"')
    expect(sql).toContain('walk."depth" < 32')
    expect(sql).toContain('WHERE shelf."archived" = 1')
  })

  it('counts open tasks on a project and its active descendants, and stops a cycle at the root', () => {
    const sql = projectSubtreeTaskCountSql({
      rootsSql: 'tree_root."vault_id" = ?',
      idPlaceholders: '?',
      childSameVault: 'child."vault_id" = project_tree."vault_id"',
      taskSameVault: 't."vault_id" = project_tree."vault_id"',
      tasksSql: 't."vault_id" = ?',
      activeTaskStatus: "t.\"status\" <> 'done'",
      depthCap: 32,
    })
    expect(sql).toContain('WITH RECURSIVE project_tree')
    expect(sql).toContain('child."parentProjectId" = project_tree."id"')
    expect(sql).toContain('child."id" <> project_tree."rootId"')
    expect(sql).toContain('COUNT(DISTINCT t."id")')
    expect(sql).toContain("t.\"status\" <> 'done'")
  })
})
