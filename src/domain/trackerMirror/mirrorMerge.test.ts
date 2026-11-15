import { describe, expect, it } from 'vitest'
import { decideMirrorField, mergeMirrorFields, mirrorValuesEqual } from './mirrorMerge'

describe('decideMirrorField — the three-way merge matrix', () => {
  it.each([
    // [case, base, local, remote, decision]
    ['nothing changed', 'a', 'a', 'a', 'none'],
    ['only Poutine changed → push', 'a', 'b', 'a', 'push'],
    ['only the tracker changed → pull', 'a', 'a', 'b', 'pull'],
    ['both changed to the same value → converged', 'a', 'b', 'b', 'converged'],
    ['both changed differently → clash', 'a', 'b', 'c', 'clash'],
    ['no base yet, equal values → converged', undefined, 'b', 'b', 'converged'],
    ['no base yet, different values → clash', undefined, 'b', 'c', 'clash'],
  ] as const)('%s', (_label, base, local, remote, decision) => {
    expect(decideMirrorField('title', base, local, remote)).toBe(decision)
  })

  it('treats a cleared date (null) and a missing date alike', () => {
    expect(decideMirrorField('dueDate', null, undefined, null)).toBe('none')
    expect(decideMirrorField('dueDate', '2026-10-01', null, '2026-10-01')).toBe('push')
  })

  it('compares list fields as sets', () => {
    expect(mirrorValuesEqual(['b', 'a'], ['a', 'b'])).toBe(true)
    expect(decideMirrorField('assignees', ['email:a@x.io'], ['email:a@x.io'], ['email:b@x.io', 'email:a@x.io'])).toBe('pull')
  })

  it('never turns an archive disagreement into a clash — archiving wins', () => {
    expect(decideMirrorField('archived', undefined, true, false)).toBe('push')
    expect(decideMirrorField('archived', undefined, false, true)).toBe('pull')
  })
})

describe('mergeMirrorFields', () => {
  it('applies different fields from both sides and reports same-field clashes', () => {
    const result = mergeMirrorFields({
      fields: ['title', 'status', 'dueDate', 'urgent', 'assignees'],
      base: { title: 'Old', status: 'new', dueDate: null, urgent: false, assignees: [] },
      local: { title: 'Poutine title', status: 'new', dueDate: '2026-10-01', urgent: false, assignees: [] },
      remote: { title: 'Old', status: 'open', dueDate: '2026-11-01', urgent: false, assignees: [] },
    })
    expect(result.remotePatch).toEqual({ title: 'Poutine title' })
    expect(result.localPatch).toEqual({ status: 'open' })
    expect(result.clashes).toEqual(['dueDate'])
    // The clashed field keeps its base until the conflict is resolved.
    expect(result.nextBase).toEqual({ title: 'Poutine title', status: 'open', dueDate: null, urgent: false, assignees: [] })
  })

  it('skips fields the caller does not merge', () => {
    const result = mergeMirrorFields({
      fields: ['title'],
      base: { title: 'a', urgent: false },
      local: { title: 'a', urgent: true },
      remote: { title: 'a', urgent: false },
    })
    expect(result.remotePatch).toEqual({})
    expect(result.localPatch).toEqual({})
    expect(result.nextBase).toEqual({ title: 'a', urgent: false })
  })
})

// Mutation-testing gaps (npm run test:mutation -- --only merge).
describe('mergeMirrorFields — bases and cleared values', () => {
  it('records a converged value as the new base, including agreement on an empty value with no base yet', () => {
    const converged = mergeMirrorFields({ fields: ['title'], base: { title: 'a' }, local: { title: 'b' }, remote: { title: 'b' } })
    expect(converged.decisions).toEqual({ title: 'converged' })
    expect(converged.nextBase).toEqual({ title: 'b' })
    const empty = mergeMirrorFields({ fields: ['dueDate'], base: {}, local: { dueDate: null }, remote: {} })
    expect(empty.decisions).toEqual({ dueDate: 'converged' })
    expect(empty.nextBase).toStrictEqual({ dueDate: null })
  })

  it('clashes when there is no base and only one side has a value', () => {
    expect(decideMirrorField('dueDate', undefined, null, '2026-10-01')).toBe('clash')
    expect(decideMirrorField('dueDate', undefined, '2026-10-01', undefined)).toBe('clash')
  })

  it('pulls a value the tracker cleared as an explicit null', () => {
    const result = mergeMirrorFields({ fields: ['dueDate'], base: { dueDate: '2026-10-01' }, local: { dueDate: '2026-10-01' }, remote: {} })
    expect(result.decisions).toEqual({ dueDate: 'pull' })
    expect(result.localPatch).toStrictEqual({ dueDate: null })
    expect(result.nextBase).toStrictEqual({ dueDate: null })
  })
})
