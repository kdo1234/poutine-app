import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { sourceListSql } from './source.listSql'

describe('source list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'source'> = sourceListSql
    expect(Object.keys(sourceListSql).sort()).toEqual(['filters'])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(['fromChats', 'personId'])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })

  it('"From chats" keeps only sources with a chat, and "all" adds no clause', () => {
    const filter = sourceListSql.filters.fromChats
    const context = { alias: 'd' } as Parameters<typeof filter>[1]
    expect(filter('yes', context)).toEqual({ where: `coalesce(d."chatId", '') != ''` })
    expect(filter('all', context)).toBeUndefined()
  })
})
