import { describe, expect, it } from 'vitest'
import { harnessRegistry } from './harnessRegistry'
import { modelSwitchDividerText, modelSwitchFromCommandResult } from './modelResponseLog'
import type { ChatMessage } from './types'
import {
  claudeCodeNotInstalledMessage,
  claudeSandboxMessage,
  linuxBubblewrapMessage,
  codingAgentHostFromPlatform,
  codingAgentLabel,
  codingAgentNotInstalledMessage,
  codingAgentPrompt,
  codingAgentReadiness,
  codingAgentSandboxRefusal,
  codingAgentSessionDropNote,
  codingAgentSignedOutMessage,
  isCodingAgentId,
} from './codingAgentHarness'

function message(role: ChatMessage['role'], content: string, attachments?: ChatMessage['attachments']): ChatMessage {
  return { id: role, role, content, createdAt: '2026-10-26T00:00:00.000Z', ...(attachments ? { attachments } : {}) }
}

describe('coding agent harness', () => {
  it('names each agent once', () => {
    expect(codingAgentLabel('claude-code')).toBe('Claude Code')
    expect(codingAgentLabel('copilot')).toBe('GitHub Copilot')
    expect(codingAgentLabel('codex')).toBe('OpenAI Codex')
    expect(isCodingAgentId('agent')).toBe(false)
  })

  it('maps darwin, win32, and linux onto hosts', () => {
    expect(codingAgentHostFromPlatform('darwin')).toBe('mac')
    expect(codingAgentHostFromPlatform('win32')).toBe('windows')
    expect(codingAgentHostFromPlatform('linux')).toBe('linux')
    expect(codingAgentHostFromPlatform('freebsd')).toBe('other')
  })

  it('keeps Codex Mac, Windows, and Linux in the one registry', () => {
    expect(harnessRegistry.codex.desktopHosts).toEqual(['mac', 'windows', 'linux'])
    expect(harnessRegistry.codex.platforms).toEqual(['mac'])
    expect(harnessRegistry['claude-code'].desktopHosts).toEqual(['mac', 'windows', 'linux'])
    expect(harnessRegistry.copilot.desktopHosts).toEqual(['mac', 'windows', 'linux'])
    expect(harnessRegistry.codex.dispatch).toBe('coding-agent')
    expect(harnessRegistry.anthropic.desktopHosts).toBeUndefined()
  })

  it('lets the Mac and Windows run all three, and keeps Claude Code seatbelted on the Mac', () => {
    expect(codingAgentReadiness('claude-code', { host: 'mac', sandboxReady: true })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('copilot', { host: 'mac' })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('codex', { host: 'windows' })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('claude-code', { host: 'windows', sandboxReady: false })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('copilot', { host: 'windows' })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('copilot', { host: 'linux' })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('codex', { host: 'linux', sandboxReady: false })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('claude-code', { host: 'linux', sandboxReady: true })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('claude-code', { host: 'linux', sandboxReady: false })).toEqual({
      state: 'unsandboxed',
      message: linuxBubblewrapMessage,
    })
    expect(codingAgentSandboxRefusal('claude-code', false, 'windows')).toBeNull()
    expect(codingAgentSandboxRefusal('claude-code', false, 'linux')).toBe(linuxBubblewrapMessage)
    expect(codingAgentSandboxRefusal('codex', false, 'linux')).toBeNull()
    expect(codingAgentReadiness('codex', { host: 'other' })).toEqual({
      state: 'unavailable',
      message: 'OpenAI Codex is only available in the Mac desktop app.',
    })
  })

  it('reports a missing pinned CLI, a known sign-out, and a missing Claude sandbox, in that order', () => {
    expect(codingAgentReadiness('claude-code', { host: 'mac', installed: false, sandboxReady: false })).toEqual({
      state: 'not-installed',
      message: claudeCodeNotInstalledMessage,
    })
    expect(codingAgentNotInstalledMessage('copilot')).toBe('The GitHub Copilot CLI is not installed.')
    expect(codingAgentReadiness('codex', { host: 'mac', signedIn: false })).toEqual({
      state: 'signed-out',
      message: codingAgentSignedOutMessage('codex'),
    })
    expect(codingAgentReadiness('claude-code', { host: 'mac', signedIn: null, sandboxReady: false })).toEqual({
      state: 'unsandboxed',
      message: claudeSandboxMessage,
    })
    expect(codingAgentReadiness('copilot', { host: 'mac', signedIn: null })).toEqual({ state: 'ready' })
    expect(codingAgentSandboxRefusal('claude-code', false)).toBe(claudeSandboxMessage)
    expect(codingAgentSandboxRefusal('codex', false)).toBeNull()
  })

  it('sends the system text and the whole conversation, names attachments by id, and never sends their bytes or paths', () => {
    expect(codingAgentPrompt([
      message('system', 'Be terse.'),
      message('user', 'Summarize my notes.'),
    ])).toBe('Be terse.\n\nSummarize my notes.')
    const followUp = codingAgentPrompt([
      message('system', 'Be terse.'),
      message('user', 'First question'),
      message('assistant', 'First answer'),
      message('user', 'Follow-up question', [{
        sourceId: 'attachment_secret',
        fileName: 'secret.png',
        name: 'secret.png',
        type: 'image',
        text: 'SECRET_TEXT',
        image: 'data:image/png;base64,AAAA',
      }]),
    ])
    expect(followUp).toBe('Be terse.\n\nUser: First question\n\nAssistant: First answer\n\nUser: Follow-up question\nAttached: secret.png (attachment_secret). Use list_message_sources and read_source to read them.')
    expect(followUp).not.toBe('Follow-up question')
    // History without a system message: labelled turns, no system prefix (T1357).
    expect(codingAgentPrompt([
      message('user', 'Hi'),
      message('assistant', 'Hello'),
      message('user', 'Continue'),
    ])).toBe('User: Hi\n\nAssistant: Hello\n\nUser: Continue')
    expect(followUp).not.toContain('SECRET_TEXT')
    expect(followUp).not.toContain('base64')
    expect(followUp).not.toContain('/Users/me')
    const chipTurn = codingAgentPrompt([
      message('user', 'Look', [{
        sourceId: 'source_chip_1',
        fileName: 'Guide',
        name: 'Guide',
        type: 'document',
        text: 'SECRET_TEXT',
        sourceChip: { sourceId: 'source_1', title: 'Guide', prompt: 'Source “Guide”:\nfull text', note: '' },
      }]),
    ])
    expect(chipTurn).toBe('Look\nSource “Guide”:\nfull text')
    expect(chipTurn).not.toContain('SECRET_TEXT')
    expect(chipTurn).not.toContain('read_source')
  })

  it('names a dropped coding-agent session for the divider', () => {
    const note = codingAgentSessionDropNote('Claude Code')
    expect(note).toBe('(new Claude Code session)')
    expect(modelSwitchDividerText({
      provider: 'claude-code',
      model: 'claude-code',
      label: 'Claude Code',
      sessionDropped: true,
      sessionNote: note,
    })).toBe('Now using Claude Code · from this message on (new Claude Code session)')
    expect(modelSwitchDividerText({ provider: 'ollama', model: 'm', label: 'ollama · m' })).toBe('Now using ollama · m · from this message on')
    expect(modelSwitchFromCommandResult({ ok: true, command: '/model', message: 'This chat now uses Claude Code.', modelSwitch: {
      provider: 'claude-code', model: 'claude-code', label: 'Claude Code', sessionDropped: true, sessionNote: note,
    } })).toEqual({
      provider: 'claude-code', model: 'claude-code', label: 'Claude Code', sessionDropped: true, sessionNote: note,
    })
    expect(modelSwitchFromCommandResult({ ok: true, command: '/context', message: 'Chat context.' })).toBeNull()
    expect(modelSwitchFromCommandResult(null)).toBeNull()
  })
})
