import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { studyListSql } from './study.listSql'

describe('study list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'study'> = studyListSql
    expect(Object.keys(studyListSql).sort()).toEqual(["filters"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["listenedLatest","upNextQueued"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })
})
