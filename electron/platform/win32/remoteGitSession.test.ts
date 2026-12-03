import { expect, it } from 'vitest'
import { remoteGitRoundTimeoutMs } from './remoteGitSession'

it('bounds one remote round at fifteen minutes', () => {
  expect(remoteGitRoundTimeoutMs).toBe(15 * 60_000)
})
