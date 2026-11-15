import { describe, expect, it } from 'vitest'
import { defaultRunMcpServers, runMcpServersSettingsKey, type RunMcpServer } from '../src/domain/runMcpServers'
import { assertRendererLeavesRunMcpServers, runMcpSignInQuestion, runMcpToolQuestion, saveRunMcpServers, type NativeQuestion } from './runMcpServerSettings'

const files: RunMcpServer = { kind: 'command', name: 'files', command: 'npx', args: ['files-mcp'], trusted: true }

function store(settings: Record<string, unknown>, answer: boolean) {
  const questions: NativeQuestion[] = []
  const writes: Array<Record<string, unknown>> = []
  const forgotten: RunMcpServer[][] = []
  return {
    questions,
    writes,
    forgotten,
    save: (value: unknown) => saveRunMcpServers({
      value,
      settings,
      confirm: async (question) => { questions.push(question); return answer },
      write: async (patch) => { writes.push(patch) },
      forgetCredentials: async (servers) => { forgotten.push([...servers]) },
    }),
  }
}

describe('saving MCP servers for Poutine runs (SEC-1, SEC-10)', () => {
  it('stores an added server only after the native question is answered yes', async () => {
    const yes = store({}, true)
    await expect(yes.save([...defaultRunMcpServers, files])).resolves.toEqual({ ok: true, servers: [...defaultRunMcpServers, files] })
    expect(yes.questions).toHaveLength(1)
    expect(yes.questions[0]?.message).toBe('Let coding-agent runs start files?')
    expect(yes.questions[0]?.detail).toContain('files: npx files-mcp (trusted: its tools run without asking)')
    expect(yes.writes).toEqual([{ [runMcpServersSettingsKey]: [...defaultRunMcpServers, files] }])

    const no = store({}, false)
    await expect(no.save([...defaultRunMcpServers, files])).resolves.toEqual({ ok: false, reason: 'declined' })
    expect(no.writes).toEqual([])
  })

  it('has the credentials of every server the stored list does not keep forgotten, after storing it, even when the old list did not parse (S14e, S14f)', async () => {
    const docs: RunMcpServer = { kind: 'url', name: 'docs', url: 'https://docs.example/mcp', trusted: false }
    const kept: RunMcpServer = { kind: 'url', name: 'kept', url: 'https://kept.example/mcp', trusted: false }
    const moved = store({ [runMcpServersSettingsKey]: [docs, kept] }, true)
    await moved.save([{ ...docs, url: 'https://other.example/mcp' }, kept])
    expect(moved.forgotten).toEqual([[{ ...docs, url: 'https://other.example/mcp' }, kept]])
    const unparsed = store({ [runMcpServersSettingsKey]: [docs, { kind: 'url', name: 'broken' }] }, true)
    await unparsed.save([kept])
    expect(unparsed.forgotten).toEqual([[kept]])
    const refused = store({ [runMcpServersSettingsKey]: [docs] }, false)
    await refused.save([{ ...docs, url: 'https://other.example/mcp' }])
    expect(refused.forgotten).toEqual([])
    expect(runMcpSignInQuestion('docs', 'auth.example').message).toBe('Sign in to docs at auth.example?')
  })

  it('stores a removal without asking and refuses a list that does not parse', async () => {
    const quiet = store({ [runMcpServersSettingsKey]: [...defaultRunMcpServers, files] }, false)
    await expect(quiet.save([files])).resolves.toEqual({ ok: true, servers: [files] })
    expect(quiet.questions).toEqual([])
    await expect(quiet.save([{ kind: 'url', name: 'x', url: 'file:///etc' }])).rejects.toThrow('x needs an http or https address.')
    expect(quiet.writes).toHaveLength(1)
  })

  it('refuses a renderer settings write that names the key', () => {
    expect(() => assertRendererLeavesRunMcpServers(['theme', runMcpServersSettingsKey])).toThrow(/change only through Settings/)
    expect(() => assertRendererLeavesRunMcpServers(['theme'])).not.toThrow()
  })

  it('shows the tool and its arguments before an untrusted server\'s tool runs', () => {
    const question = runMcpToolQuestion('GitHub Copilot', { server: 'files', tool: 'read_file', args: { path: '/a' } })
    expect(question.message).toBe('GitHub Copilot wants to run read_file from files.')
    expect(question.detail).toContain('"path": "/a"')
    expect(runMcpToolQuestion('OpenAI Codex', { server: 'f', tool: 't', args: { big: 'x'.repeat(5000) } }).detail).toContain('(cut)')
  })
})
