import { describe, expect, it } from 'vitest'
import { ServerConnectionError } from './aiCore'
import { ProviderRelayError } from './providerRelayClient'

describe('provider error messages', () => {
  it('never carry a credential', () => {
    const connection = new ServerConnectionError('Anthropic API', 'https://api.example.test', new Error('failed with x-api-key: sk-ant-0123456789abcdefgh'))
    expect(connection.message).toContain('x-api-key: [redacted]')
    expect(new ProviderRelayError('blocked', 'sent authorization: Bearer abcdefghijkl1234').message).toBe('sent authorization: [redacted]')
  })
})
