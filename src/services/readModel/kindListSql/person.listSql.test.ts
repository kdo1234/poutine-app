import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { personListSql } from './person.listSql'

describe('person list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'person'> = personListSql
    expect(Object.keys(personListSql).sort()).toEqual(["filters","rowFields","sortExpressions"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["hasNotes","hasOpenTasks","hasOverdueTasks","hasTranscripts","hasUrgentOpenTasks","projectRole"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })
})
