import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { taskListSql } from './task.listSql'

describe('task list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'task'> = taskListSql
    expect(Object.keys(taskListSql).sort()).toEqual(["computedColumns","filters","leadingOrder","relatedNameSearch","rowFields","sortColumn"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["assigneeId","due","dueFrom","dueTo","hasRecurrence","mode","priority","projectIds","status","tag"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual(["openSubtaskCount"])
  })
})
