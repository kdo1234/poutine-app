import { expect, it } from 'vitest'
import { macComponents } from './components'

it('starts Claude, Copilot, the Python agent and Learn from the Mac component list', () => {
  expect(macComponents.available).toBe(true)
  expect(macComponents.startClaude).toBe(true)
  expect(macComponents.startCopilot).toBe(true)
  expect(macComponents.startPythonAgent).toBe(true)
  expect(macComponents.startLearnKernel).toBe(true)
  expect(macComponents.lock).not.toBeNull()
})
