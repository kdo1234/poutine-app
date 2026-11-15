import { expect, it } from 'vitest'

it('fails while POUTINE_FIXTURE_FAIL is 1', () => {
  expect(process.env.POUTINE_FIXTURE_FAIL).not.toBe('1')
})
