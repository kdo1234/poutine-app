import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { transcriptListSql } from './transcript.listSql'

describe('transcript list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'transcript'> = transcriptListSql
    expect(Object.keys(transcriptListSql).sort()).toEqual(["filters","relatedNameSearch"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["dateFrom","dateTo","hasOpenTasks","hasUrgentOpenTasks","participantId","projectIds"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })
})
