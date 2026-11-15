import { describe, expect, it } from 'vitest'
import { compileRuleSql, parsedRuleCacheEntries, parsedRuleCacheSize } from './ruleSql'

const scope = { root: 'task', kind: 'task' as const, alias: 't', bindings: {} }

describe('compileRuleSql parsed-rule cache (Y13)', () => {
  it('holds at most parsedRuleCacheSize parsed rules, and an evicted rule compiles the same again', () => {
    const expression = (index: number) => `task.priority == ${index}`
    const first = compileRuleSql(expression(0), scope)
    for (let index = 1; index <= parsedRuleCacheSize + 10; index += 1) compileRuleSql(expression(index), scope)
    expect(parsedRuleCacheEntries()).toBe(parsedRuleCacheSize)
    expect(compileRuleSql(expression(0), scope)).toEqual(first)
    expect(parsedRuleCacheEntries()).toBe(parsedRuleCacheSize)
  })
})
