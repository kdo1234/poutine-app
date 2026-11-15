import { describe, expect, it } from 'vitest'
import type { ListSqlExtension } from '../listSqlExtensionTypes'
import { cardListSql } from './card.listSql'

describe('card list SQL', () => {
  it("the extension's filters and columns are declared", () => {
    const declared: ListSqlExtension<'card'> = cardListSql
    expect(Object.keys(cardListSql).sort()).toEqual(["emptyDatesFirst","filters","rowFields"])
    expect(Object.keys(declared.filters ?? {}).sort()).toEqual(["dueOn","dueOnOrBefore","excludeSourceIdPrefix","notBuriedOn","reachedLearnCardsOnly","sourceIdPrefix","tag"])
    expect(Object.keys(declared.computedColumns ?? {}).sort()).toEqual([])
  })
})
