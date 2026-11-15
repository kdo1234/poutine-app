import { describe, expect, it } from 'vitest'
import { isPlannedTest } from './plannedTest.mjs'

describe('isPlannedTest', () => {
  it.each([
    ['src/app/foo.test.ts', true],
    ['src/test/readModelTestDb.ts', true],
    ['tests/electron/a.e2e.ts', true],
    ['ios/App/AppTests/FooTests.swift', true],
    ['src/app/foo.ts', false],
  ])('%s is %s', (rel, planned) => {
    expect(isPlannedTest(rel)).toBe(planned)
  })
})
