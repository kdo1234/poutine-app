import { describe, expect, it } from 'vitest'
import {
  codingAgentSignInDetail,
  codingAgentSignInSummary,
  findClaudeOAuthToken,
  isClaudeOAuthToken,
  redactSignInSecrets,
  type CodingAgentSignInStatus,
} from './codingAgentSignIn'

const token = `sk-ant-oat01-${'Ab3_-'.repeat(20)}AA`

describe('coding-agent sign-in sentences (src/domain/codingAgentSignIn.ts)', () => {
  it.each<[CodingAgentSignInStatus, string]>([
    [{ agent: 'copilot', state: 'signed-in', via: 'cli', account: 'octocat', tokenSaved: false }, 'Signed in as octocat'],
    [{ agent: 'claude-code', state: 'signed-in', via: 'poutine', tokenSaved: true }, 'Signed in with a token saved in Poutine'],
    [{ agent: 'claude-code', state: 'signed-in', via: 'environment', variable: 'ANTHROPIC_API_KEY', tokenSaved: false }, 'Signed in through ANTHROPIC_API_KEY'],
    [{ agent: 'codex', state: 'signed-in', via: 'cli', tokenSaved: false }, 'Signed in'],
    [{ agent: 'codex', state: 'signed-in', via: 'cli', account: 'ChatGPT', tokenSaved: false }, 'Signed in with ChatGPT'],
    [{ agent: 'codex', state: 'signed-out', tokenSaved: false }, 'Signed out'],
    [{ agent: 'copilot', state: 'unknown', tokenSaved: true }, 'Unknown'],
  ])('%j reads %s', (status, summary) => {
    expect(codingAgentSignInSummary(status)).toBe(summary)
  })

  it('says where each agent\'s login lives', () => {
    expect(codingAgentSignInDetail({ agent: 'claude-code', state: 'signed-out', tokenSaved: false })).toContain('cannot use the Claude login saved in your Keychain')
    const windows = codingAgentSignInDetail({ agent: 'claude-code', state: 'signed-out', tokenSaved: false }, 'windows')
    expect(windows).not.toContain('macOS')
    expect(windows).not.toContain('Keychain')
    expect(windows).toContain('this device')
    expect(codingAgentSignInDetail({ agent: 'copilot', state: 'signed-in', via: 'cli', tokenSaved: false })).toContain('your own Copilot CLI or gh login')
    expect(codingAgentSignInDetail({ agent: 'copilot', state: 'signed-in', via: 'poutine', tokenSaved: true })).toBe('Runs use the GitHub token saved in Poutine.')
    expect(codingAgentSignInDetail({ agent: 'codex', state: 'signed-in', via: 'environment', variable: 'OPENAI_API_KEY', tokenSaved: false })).toContain('exported in the environment')
  })

  it('knows the setup-token shape and redacts tokens from shown text', () => {
    expect(isClaudeOAuthToken(token)).toBe(true)
    expect(isClaudeOAuthToken(` ${token}`)).toBe(false)
    expect(isClaudeOAuthToken('sk-ant-api03-abcdefghijklmnopqrstuvwxyz')).toBe(false)
    expect(findClaudeOAuthToken(`token: ${token} done`)).toBe(token)
    expect(redactSignInSecrets(`a ${token} b ghp_abcdefghijklmnop github_pat_11AB_cd`)).toBe('a [token] b [token] [token]')
  })
})
