import { expect, it } from 'vitest'
import { limit } from './limit.fixture.mjs'

it('limit is ten', () => {
  expect(limit).toBe(10)
})
