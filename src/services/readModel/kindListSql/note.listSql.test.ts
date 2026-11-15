import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { noteListSql } from './note.listSql'

describe('note list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'note'> = noteListSql
    expect(Object.keys(noteListSql).sort()).toEqual(["filters","rowFields"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["personId","projectIds","tag","updatedFrom","updatedTo"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })
})
