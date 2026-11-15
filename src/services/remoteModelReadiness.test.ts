import { afterEach, describe, expect, it } from 'vitest'
import { remoteModelSetupError } from './remoteModelReadiness'

describe('remoteModelSetupError', () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')

  afterEach(() => {
    if (descriptor) Object.defineProperty(process, 'platform', descriptor)
  })

  it('does not read win32: the send preflight stays bridge-only until the shell reports Windows', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    expect(await remoteModelSetupError({ provider: 'claude-code', model: 'claude-code' })).toBe('')
    expect(await remoteModelSetupError({ provider: 'codex', model: 'codex' })).toBe('')
    expect(await remoteModelSetupError({ provider: 'copilot', model: 'copilot' })).toBe('')
  })
})
