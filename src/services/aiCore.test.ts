import { describe, expect, it } from 'vitest'
import { defaultAnthropicModel as configAnthropicModel, defaultOllamaBaseUrl as configOllamaBaseUrl, catalogRemoteModels } from '../config/appConfig'
import { defaultTaskEvalJudgeModelBaseUrl } from '../eval/taskEvalJudgeModel'
import { defaultOllamaBaseUrl, estimateTokens, mobileMlxGenerationDefaults, mobileMlxPrompt, mobileMlxPromptBudgetTokens } from './aiCore'
import type { ChatMessage } from '../domain/types'

describe('estimateTokens', () => {
  it('counts one token per 4 characters, rounded up', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abc')).toBe(1)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('x'.repeat(4001))).toBe(1001)
  })
})

describe('default endpoints and model ids (owned by config/appConfig.ts)', () => {
  it('keeps the shipped values and shares one definition', () => {
    expect(configOllamaBaseUrl).toBe('http://localhost:11434')
    expect(Number(new URL(configOllamaBaseUrl).port)).toBe(11434)
    expect(configAnthropicModel).toBe('claude-sonnet-4-6')
    expect(defaultOllamaBaseUrl).toBe(configOllamaBaseUrl)
    expect(defaultTaskEvalJudgeModelBaseUrl).toBe(configOllamaBaseUrl)
    expect(catalogRemoteModels).toContainEqual({ provider: 'anthropic', model: 'claude-sonnet-4-6' })
  })
})

describe('mobileMlxPrompt (AI1: one budget, the system text and the newest message always kept)', () => {
  const at = new Date(0).toISOString()
  const message = (role: ChatMessage['role'], content: string, id = `${role}_${content.length}`): ChatMessage => ({ id, role, content, createdAt: at })
  const chat = { contextTokenLimit: mobileMlxGenerationDefaults.contextTokenLimit, maxNewTokens: mobileMlxGenerationDefaults.chatMaxNewTokens }
  const budgetCharacters = mobileMlxPromptBudgetTokens(chat.contextTokenLimit, chat.maxNewTokens) * 4

  it('reserves the reply and the template overhead out of the context window', () => {
    expect(budgetCharacters).toBe((2048 - 512 - 32) * 4)
  })

  it('sends the system text as instructions, the earlier turns as history and the newest message as the prompt', () => {
    const result = mobileMlxPrompt([message('system', 'Be brief.'), message('user', 'hi'), message('assistant', 'hello'), message('user', 'and now?')], chat)
    expect(result).toMatchObject({
      instructions: 'Be brief.',
      history: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }],
      prompt: 'and now?',
      newestTruncated: false,
      omittedMessages: 0,
    })
  })

  it('keeps a 5000-character question whole behind a 20000-character system prompt', () => {
    const question = `${'q'.repeat(4990)}QUESTION_END`
    const result = mobileMlxPrompt([message('system', 's'.repeat(20_000)), message('user', question)], chat)
    expect(result.prompt).toBe(question)
    expect(result.instructions).toContain('[Instructions shortened to fit the on-device model.]')
  })

  it('cuts a newest message over the whole budget with a visible marker and says so', () => {
    const result = mobileMlxPrompt([message('system', 'Be brief.'), message('user', `${'w'.repeat(9000)}QUESTION_END`)], chat)
    expect(result.newestTruncated).toBe(true)
    expect(result.instructions).toBe('Be brief.')
    expect(result.prompt.startsWith('w'.repeat(1000))).toBe(true)
    expect(result.prompt).toMatch(/\[Message shortened: the on-device model read only the first [\d,]+ characters\.\]$/u)
    expect(result.instructions.length + result.prompt.length).toBeLessThanOrEqual(budgetCharacters)
  })

  it('drops the oldest history first and counts what it left out', () => {
    const older = Array.from({ length: 6 }, (_, index) => message(index % 2 ? 'assistant' : 'user', `${index}`.repeat(1500), `m${index}`))
    const result = mobileMlxPrompt([...older, message('user', 'last')], chat)
    expect(result.prompt).toBe('last')
    expect(result.history.at(-1)?.content).toBe('5'.repeat(1500))
    expect(result.omittedMessages).toBe(6 - result.history.length)
    expect(result.omittedMessages).toBeGreaterThan(0)
  })
})
