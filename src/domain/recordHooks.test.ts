import { describe, expect, it } from 'vitest'
import { recordHooks } from './recordHooks.generated'
import { objectKinds } from './objectKindConfig'

describe('record hooks', () => {
  it('every kind has an entry', () => {
    expect(Object.keys(recordHooks).sort()).toEqual([...objectKinds].sort())
  })

  it('person normalizes its contact fields through the registry', () => {
    const out = recordHooks.person.recordNormalize?.({ id: 'person_1', emails: ['X@Y.co'] })
    expect(out?.emails).toEqual(['x@y.co'])
  })

  it('task drops statusBeforeCheck once the task is reopened', () => {
    expect(recordHooks.task.recordNormalize?.({ status: 'done', statusBeforeCheck: 'open' })).toEqual({ status: 'done', statusBeforeCheck: 'open' })
    expect(recordHooks.task.recordNormalize?.({ status: 'open', statusBeforeCheck: 'open' })).toEqual({ status: 'open' })
  })

  it('a kind with no hook keeps the record as is', () => {
    const plain = objectKinds.filter((kind) => kind !== 'person' && kind !== 'task')
    expect(plain.length).toBeGreaterThan(0)
    for (const kind of plain) expect(recordHooks[kind].recordNormalize, kind).toBeUndefined()
  })
})
