import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { paperListSql } from './paper.listSql'

describe('paper list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'paper'> = paperListSql
    expect(Object.keys(paperListSql).sort()).toEqual(["filters","rowFields"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["dateFrom","dateTo","hasOpenTasks","hasUrgentOpenTasks","participantId"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })
})
