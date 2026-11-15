import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { routineListSql } from './routine.listSql'

describe('routine list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'routine'> = routineListSql
    expect(Object.keys(routineListSql).sort()).toEqual(["filters"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["enabled"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })
})
