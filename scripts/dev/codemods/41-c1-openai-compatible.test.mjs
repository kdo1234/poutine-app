import { describe, expect, it } from 'vitest'
import { renameProviderId, skipProviderRename } from './41-c1-openai-compatible.mjs'

describe('item 41 C1 provider id', () => {
  it('renames the stored id and the key account, and drops the compat sentence', () => {
    const source = [
      "export type ProviderKind = 'openai' | 'litellm' | 'ollama'",
      'apiKey_litellm: [4000, 11434],',
      "provider === 'litellm'",
      'case litellm',
      'case .litellm:',
      'https://litellm.example.com',
      'llama.cpp…); the id is kept for vault/settings compatibility. Azure',
      "openaiCompatible: 'LiteLLM'",
    ].join('\n')
    const renamed = renameProviderId(source, 'src/domain/types.ts')
    expect(renamed).not.toMatch(/\blitellm\b/)
    expect(renamed).not.toContain('apiKey_litellm')
    expect(renamed).toContain("'openaiCompatible'")
    expect(renamed).toContain('apiKey_openaiCompatible')
    expect(renamed).toContain('case openaiCompatible')
    expect(renamed).toContain('case .openaiCompatible:')
    expect(renamed).toContain('https://openaiCompatible.example.com')
    expect(renamed).not.toContain('compatibility')
    expect(renamed).toContain("openaiCompatible: 'OpenAI-compatible'")
  })

  it('leaves the LiteLLM product name and generated files', () => {
    expect(renameProviderId('OSS LiteLLM stays', 'docs/technical-guide.md')).toBe('OSS LiteLLM stays')
    const product = 'a learn concept named litellm'
    expect(renameProviderId(product, 'packs/ai/content/concepts/litellm/concept.md')).toBe(product)
    expect(renameProviderId("enumValues: ['litellm']", 'src/domain/objectSchemas.ts')).toBe("enumValues: ['litellm']")
    expect(renameProviderId('litellm', 'swift/PoutineIndexCore/Sources/PoutineIndexEngine/PoutineIndexBundle.generated.swift')).toBe('litellm')
    expect(skipProviderRename('src/domain/__snapshots__/kindRegistryParity/objectSchemas/routine.snap')).toBe(true)
  })

  it('moves the roadmap parenthetical onto the new id and keeps the OSS mention', () => {
    const roadmap = [
      'LiteLLM OSS stays.',
      'Azure; Bedrock was planned but is not built), LiteLLM, or local Ollama/MLX.',
      'has eight kinds: `openai`',
      '(any OpenAI-compatible endpoint), `litellm`, `ollama`, `mlx`, `anthropic`,',
    ].join('\n')
    const renamed = renameProviderId(roadmap, 'docs/product-roadmap.md')
    expect(renamed).toContain('LiteLLM OSS stays.')
    expect(renamed).toContain('an OpenAI-compatible endpoint, or local Ollama/MLX.')
    expect(renamed).toContain('has eight kinds: `openai`, `openaiCompatible`')
    expect(renamed).toContain('(any OpenAI-compatible endpoint), `ollama`')
    expect(renamed).not.toMatch(/\blitellm\b/)
  })

  it('makes the key hint name the configured base URL', () => {
    const hint = "hint: 'Sent as a bearer token to the configured OpenAI-compatible endpoint (vLLM, LM Studio, llama.cpp, a proxy…).'"
    const renamed = renameProviderId(hint, 'src/services/apiKeys.ts')
    expect(renamed).toBe("hint: 'Sent as a bearer token to the OpenAI-compatible base URL configured for the model.'")
  })
})
