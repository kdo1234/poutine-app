import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { buildRecordOrchestratorsFromFlat, type RecordOrchestratorsFlatArgs } from './buildRecordOrchestrators'

// A plain object, not a Proxy: the shell spreads it. `records` is read at build time; every other member is read inside closures.
const stubs = { records: Object.fromEntries(objectKinds.map((kind) => [kind, []])), readModelView: { state: (_key: string, fallback: unknown) => fallback } } as unknown as RecordOrchestratorsFlatArgs

describe('buildRecordOrchestratorsFromFlat', () => {
  it("every kind's kindActions has createObject", () => {
    const { kindActions } = buildRecordOrchestratorsFromFlat(stubs)
    for (const kind of objectKinds) expect(typeof kindActions[kind].createObject).toBe('function')
  })

  it('keeps the Learn functions out of the kind actions', () => {
    const { kindActions, learnActions } = buildRecordOrchestratorsFromFlat(stubs)
    expect(Object.keys(learnActions)).toContain('learnEnsureCard')
    expect(Object.keys(kindActions.card)).not.toContain('learnEnsureCard')
  })
})
