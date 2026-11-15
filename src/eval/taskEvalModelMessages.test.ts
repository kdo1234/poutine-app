// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ollamaOptionPresets } from '../services/aiCore'
import { taskEvalMessagesForModel } from './taskEvalModelMessages'
import { at } from '../test/at';

const message = { id: 'm', role: 'user' as const, content: 'Extract the tasks.', createdAt: '2026-10-04T00:00:00.000Z' }
const deterministic = { ollamaOptions: ollamaOptionPresets.deterministic }

describe('task-eval /no_think guard', () => {
  it('prefixes deterministic extraction for hybrid-thinking Qwen3 on Ollama', () => {
    const guarded = at(taskEvalMessagesForModel({ provider: 'ollama', model: 'qwen3.6:27b' }, [message], deterministic), 0)
    expect(guarded.content).toMatch(/^\/no_think\nReturn the final YAML or JSON answer immediately/)
    expect(guarded.content).toContain('Extract the tasks.')
  })

  it('leaves other models (the gemma4:12b Mac default) and non-deterministic calls alone', () => {
    expect(at(taskEvalMessagesForModel({ provider: 'ollama', model: 'gemma4:12b' }, [message], deterministic), 0).content).toBe('Extract the tasks.')
    expect(at(taskEvalMessagesForModel({ provider: 'ollama', model: 'qwen3.6:27b' }, [message], {}), 0).content).toBe('Extract the tasks.')
  })
})
