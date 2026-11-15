import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { projectListSql } from './project.listSql'

describe('project list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'project'> = projectListSql
    expect(Object.keys(projectListSql).sort()).toEqual(["extraRows","filters","rowFields","sortExpressions"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["hasNotes","hasOpenTasks","hasOverdueTasks","hasTranscripts","hasUrgentOpenTasks","personId","pinned"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })
})
