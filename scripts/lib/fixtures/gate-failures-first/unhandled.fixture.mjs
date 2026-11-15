import { expect, it } from 'vitest'

it('leaves a rejection unhandled', async () => {
  void Promise.reject(new Error('down'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(true).toBe(true)
})
