import { describe, expect, it } from 'vitest'
import { commitGateKind, hasPlanItem } from './commitGateMode.mjs'

const item = ['Plan-Item: X1']
const done = ['Plan-Item: X1', 'Plan-Item-Done: X1']

describe('commitGateKind', () => {
  it.each([
    ['a batch branch is full, a pick or not', { branch: 'batch/m1', trailers: item, files: ['a'] }, 'full'],
    ['a clean pick on an item branch is a quick commit', { branch: 'item/x', trailers: item, files: ['a'] }, 'quick'],
    ['an item commit is quick', { branch: 'item/x', trailers: item, files: ['a'] }, 'quick'],
    ['a Done commit is quick', { branch: 'side/x', trailers: done, files: ['a'] }, 'quick'],
    ['a commit on fix/review-findings is quick', { branch: 'fix/review-findings', trailers: item, files: ['a'] }, 'quick'],
    ['a commit without a Plan-Item trailer is full', { branch: 'item/x', trailers: [], files: ['a'] }, 'full'],
    ['a commit with no staged file is full', { branch: 'item/x', trailers: item, files: [] }, 'full'],
    ['a detached HEAD is full', { branch: null, trailers: item, files: ['a'] }, 'full'],
    ['main is full', { branch: 'main', trailers: item, files: ['a'] }, 'full'],
  ])('%s', (_name, commit, kind) => {
    expect(commitGateKind(commit).kind).toBe(kind)
  })

  it('reads the trailers like the hook: a malformed Plan-Item line is not a plan commit', () => {
    expect(hasPlanItem(['Plan-Item: A.1-b'])).toBe(true)
    expect(hasPlanItem(['Plan-Item: A', 'Plan-Item-Done: A'])).toBe(true)
    expect(hasPlanItem(['Plan-Item-Done: A'])).toBe(false)
    expect(hasPlanItem(['Plan-Item: A', 'Plan-Item-Dne: A'])).toBe(false)
    expect(hasPlanItem(['Plan-Item: a b'])).toBe(false)
  })
})
