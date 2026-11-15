import { describe, expect, it } from 'vitest'
import { providerKeyTestUrl } from './providerApiKeys'

describe('providerKeyTestUrl', () => {
  it.each([
    ['anthropic', null, 'https://api.anthropic.com/v1/models?limit=1'],
    ['openai', null, 'https://api.openai.com/v1/models'],
    ['azure', 'https://res.openai.azure.com/openai/deployments/gpt', 'https://res.openai.azure.com/openai/models?api-version=2024-10-21'],
    ['openaiCompatible', 'http://127.0.0.1:4000/', 'http://127.0.0.1:4000/v1/models'],
    ['openaiCompatible', 'https://gw.example.com/v1/', 'https://gw.example.com/v1/models'],
    ['azure', null, null],
    ['openaiCompatible', '', null],
    ['azure', 'not a url', null],
  ] as const)('%s with %s is %s', (provider, base, expected) => {
    expect(providerKeyTestUrl(provider, base)).toBe(expected)
  })
})
