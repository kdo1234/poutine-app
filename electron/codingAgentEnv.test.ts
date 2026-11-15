import { BUILTIN_TOOL_NAMES, LEGACY_TOOL_NAME_ALIASES } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { codingAgentDisallowedTools, codingAgentEndpoint, codingAgentEnv, codingAgentNetworkEnv } from './codingAgentEnv'

describe('codingAgentEnv tool policy (SEC-3)', () => {
  it('disallows every built-in Claude Code tool, including Read, Grep, Glob, and Bash', () => {
    expect([...codingAgentDisallowedTools]).toEqual([...BUILTIN_TOOL_NAMES, ...Object.keys(LEGACY_TOOL_NAME_ALIASES)])
    for (const tool of ['Read', 'Grep', 'Glob', 'Bash']) expect(codingAgentDisallowedTools).toContain(tool)
  })
})

describe('codingAgentEnv', () => {
  const app = {
    PATH: '/usr/bin', HOME: '/h', LANG: 'en_US.UTF-8', LC_ALL: 'C', HTTPS_PROXY: 'http://p',
    ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: '/c', AWS_SECRET_ACCESS_KEY: 'a', VERTEX_REGION_CLAUDE_4_0_SONNET: 'us',
    OPENAI_API_KEY: 'sk', CODEX_API_KEY: 'cx', GH_TOKEN: 'gh', GITHUB_TOKEN: 'ght', COPILOT_HOME: '/copilot',
    NODE_OPTIONS: '--require /evil.js', DYLD_INSERT_LIBRARIES: '/evil.dylib', ELECTRON_RUN_AS_NODE: '1', GIT_DIR: '/evil', POUTINE_SECRET: 'x',
    GITHUB_ACTIONS_RUNTIME_TOKEN: 'ci', GOOGLE_API_KEY: 'x', OPENAI_UNLISTED: '1', LC_UNLISTED: 'x',
  }
  const base = { PATH: '/usr/bin', HOME: '/h', LANG: 'en_US.UTF-8', LC_ALL: 'C', HTTPS_PROXY: 'http://p' }

  it.each([
    ['claude-code', { ...base, ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: '/c', AWS_SECRET_ACCESS_KEY: 'a', VERTEX_REGION_CLAUDE_4_0_SONNET: 'us' }],
    ['codex', { ...base, OPENAI_API_KEY: 'sk', CODEX_API_KEY: 'cx' }],
    ['copilot', { ...base, GH_TOKEN: 'gh', GITHUB_TOKEN: 'ght', COPILOT_HOME: '/copilot' }],
  ] as const)('gives a %s run only the base names and its own auth variables', (agent, expected) => {
    expect(codingAgentEnv(agent, app)).toEqual(expected)
  })

  it('gives a sign-in CLI the base names and no agent\'s login', () => {
    expect(codingAgentNetworkEnv(app)).toEqual(base)
  })

  it('keeps one agent\'s provider keys out of another agent\'s run', () => {
    const claude = Object.keys(codingAgentEnv('claude-code', app))
    const codex = Object.keys(codingAgentEnv('codex', app))
    expect(claude.filter((name) => /^(OPENAI_|CODEX_|GH_|GITHUB_|COPILOT_)/u.test(name))).toEqual([])
    expect(codex.filter((name) => /^(ANTHROPIC_|CLAUDE_|AWS_|VERTEX_)/u.test(name))).toEqual([])
  })
})

describe('codingAgentEndpoint', () => {
  it('is the configured base URL, else the provider API', () => {
    expect(codingAgentEndpoint('claude-code', {})).toBe('https://api.anthropic.com')
    expect(codingAgentEndpoint('claude-code', { ANTHROPIC_BASE_URL: 'https://gateway.corp.test' })).toBe('https://gateway.corp.test')
    expect(codingAgentEndpoint('codex', { OPENAI_BASE_URL: 'https://llm.corp.test/v1' })).toBe('https://llm.corp.test/v1')
    expect(codingAgentEndpoint('copilot', {})).toBe('https://api.githubcopilot.com')
  })
})
