/**
 * The one SQL walk of a project parent chain (READ-1). List queries pass in their
 * vault-scope fragments and run the text; they do not write a second recursive walk.
 * In-memory shaping stays in src/domain/selfParentTree.ts.
 */

/** Archived ancestors of the active page, so those children stay under a row. */
export function archivedProjectAncestorsSql(parts: {
  activeSql: string
  pageIdsSql: string
  ancestorSameVault: string
  shelfSameVault: string
  depthCap: number
  columns: string
}): string {
  return [
    'WITH RECURSIVE "archived_ancestors"("vault_id", "id", "depth") AS (',
    'SELECT active_project."vault_id", active_project."parentProjectId", 1 FROM "project" active_project',
    `WHERE ${parts.activeSql} AND ${parts.pageIdsSql} AND coalesce(active_project."parentProjectId", '') <> ''`,
    'UNION',
    'SELECT ancestor_project."vault_id", ancestor_project."parentProjectId", walk."depth" + 1',
    `FROM "project" ancestor_project JOIN "archived_ancestors" walk ON ${parts.ancestorSameVault} AND ancestor_project."id" = walk."id"`,
    `WHERE coalesce(ancestor_project."parentProjectId", '') <> '' AND walk."depth" < ${parts.depthCap}`,
    ')',
    `SELECT ${parts.columns} FROM "archived_ancestors" walk`,
    `JOIN "project" shelf ON ${parts.shelfSameVault} AND shelf."id" = walk."id"`,
    'WHERE shelf."archived" = 1',
  ].join(' ')
}

/** Open tasks on each page project and its active descendants. A cycle stops at the root. */
export function projectSubtreeTaskCountSql(parts: {
  rootsSql: string
  idPlaceholders: string
  childSameVault: string
  taskSameVault: string
  tasksSql: string
  activeTaskStatus: string
  depthCap: number
}): string {
  return [
    'WITH RECURSIVE project_tree("vault_id", "rootId", "id", "depth") AS (',
    `SELECT tree_root."vault_id", tree_root."id", tree_root."id", 0 FROM "project" tree_root WHERE ${parts.rootsSql} AND tree_root."id" IN (${parts.idPlaceholders})`,
    'UNION',
    'SELECT project_tree."vault_id", project_tree."rootId", child."id", project_tree."depth" + 1',
    `FROM project_tree JOIN "project" child ON ${parts.childSameVault} AND child."parentProjectId" = project_tree."id"`,
    `WHERE project_tree."depth" < ${parts.depthCap}`,
    'AND child."id" <> project_tree."rootId"',
    'AND (child."archived" = 0 OR child."archived" IS NULL)',
    ')',
    'SELECT t."vault_id", project_tree."rootId" AS "key", COUNT(DISTINCT t."id") AS "count"',
    `FROM project_tree JOIN "task" t ON ${parts.taskSameVault} AND t."projectId" = project_tree."id"`,
    `WHERE ${parts.tasksSql}`,
    `AND ${parts.activeTaskStatus}`,
    'AND (t."archived" = 0 OR t."archived" IS NULL)',
    'GROUP BY t."vault_id", project_tree."rootId"',
  ].join(' ')
}
