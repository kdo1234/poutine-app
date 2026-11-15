import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defaultRunMcpServers,
  emptyRunMcpServerDraft,
  parseRunMcpServers,
  runMcpServerFromDraft,
  runMcpServersFromSettings,
  runMcpServersNeedingConfirmation,
  runMcpServersSettingsKey,
  withoutRunMcpServer,
  withPoutineRunMcpServer,
  withRunMcpServer,
  type RunMcpServer,
} from './runMcpServers'

const files: RunMcpServer = { kind: 'command', name: 'files', command: 'npx', args: ['files-mcp'], trusted: false }
const docs: RunMcpServer = { kind: 'url', name: 'docs', url: 'https://docs.example/mcp', trusted: false }

describe('MCP servers for Poutine runs (SEC-10)', () => {
  it('defaults to Poutine\'s own chat tools and refuses a stored list that does not parse', () => {
    expect(runMcpServersFromSettings({})).toEqual({ ok: true, servers: defaultRunMcpServers })
    expect(runMcpServersFromSettings(null)).toEqual({ ok: true, servers: defaultRunMcpServers })
    expect(runMcpServersFromSettings({ [runMcpServersSettingsKey]: [] })).toEqual({ ok: true, servers: [] })
    expect(runMcpServersFromSettings({ [runMcpServersSettingsKey]: [files, docs] })).toEqual({ ok: true, servers: [files, docs] })
    const refused = runMcpServersFromSettings({ [runMcpServersSettingsKey]: [{ kind: 'command', name: 'x' }] })
    expect(refused).toEqual({ ok: false, reason: 'MCP servers for Poutine runs: An MCP server entry could not be read. Fix the list in Settings.' })
  })

  it.each([
    ['a list', 'nope', 'The MCP server list is not a list.'],
    ['a name with a dot', [{ ...files, name: 'a.b' }], 'A server name uses only letters, digits, - and _ (at most 64).'],
    ['the name poutine for an added server', [{ ...files, name: 'poutine' }], 'The name poutine is kept for Poutine\'s chat tools.'],
    ['an empty command', [{ ...files, command: ' ' }], 'files needs a command.'],
    ['a control character', [{ ...files, args: ['a\nb'] }], 'files has a control character in its command.'],
    ['a file address', [{ ...docs, url: 'file:///etc/passwd' }], 'docs needs an http or https address.'],
    ['a password in the address', [{ ...docs, url: 'https://me:pw@docs.example/mcp' }], 'docs\'s address must not carry a user name or password.'],
    ['a name used twice', [files, { ...docs, name: 'files' }], 'Two servers are named files.'],
  ])('refuses %s', (_case, value, reason) => {
    expect(parseRunMcpServers(value)).toEqual({ ok: false, reason })
  })

  it('asks before a server is added, changed or newly trusted, and not for a removal or a trust taken back', () => {
    const current = [...defaultRunMcpServers, files, { ...docs, trusted: true }]
    expect(runMcpServersNeedingConfirmation(current, current)).toEqual([])
    expect(runMcpServersNeedingConfirmation(current, [files])).toEqual([])
    expect(runMcpServersNeedingConfirmation(current, [files, { ...docs, trusted: false }])).toEqual([])
    expect(runMcpServersNeedingConfirmation(current, [{ ...files, trusted: true }])).toEqual([{ ...files, trusted: true }])
    expect(runMcpServersNeedingConfirmation(current, [{ ...files, args: ['other'] }])).toEqual([{ ...files, args: ['other'] }])
    expect(runMcpServersNeedingConfirmation(current, [{ ...docs, url: 'https://elsewhere.example/mcp', trusted: true }])).toHaveLength(1)
    const late: RunMcpServer = { kind: 'url', name: 'late', url: 'https://late.example', trusted: false }
    expect(runMcpServersNeedingConfirmation(current, [...current, late])).toEqual([late])
    expect(runMcpServersNeedingConfirmation([], defaultRunMcpServers)).toEqual([])
  })

  it('edits the list and reads the add form', () => {
    expect(withRunMcpServer(defaultRunMcpServers, files)).toEqual([...defaultRunMcpServers, files])
    expect(withRunMcpServer([files], { ...files, trusted: true })).toEqual([{ ...files, trusted: true }])
    expect(withoutRunMcpServer([files, docs], 'files')).toEqual([docs])
    expect(withPoutineRunMcpServer([files], true)).toEqual([...defaultRunMcpServers, files])
    expect(withPoutineRunMcpServer([...defaultRunMcpServers, files], false)).toEqual([files])
    expect(runMcpServerFromDraft({ ...emptyRunMcpServerDraft, name: ' files ', command: 'npx', args: 'files-mcp\n\n --root \n' }))
      .toEqual({ ok: true, server: { kind: 'command', name: 'files', command: 'npx', args: ['files-mcp', '--root'], trusted: false } })
    expect(runMcpServerFromDraft({ ...emptyRunMcpServerDraft, name: 'docs', kind: 'url', url: 'ftp://x' })).toEqual({ ok: false, reason: 'docs needs an http or https address.' })
  })
})

describe('MCP server addresses on iOS', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('refuses a plain-http address on iOS only', () => {
    const plain: RunMcpServer = { kind: 'url', name: 'lan', url: 'http://192.168.1.4/mcp', trusted: false }
    expect(parseRunMcpServers([plain]).ok).toBe(true)
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const refused = parseRunMcpServers([plain])
    expect(refused.ok).toBe(false)
    expect(JSON.stringify(refused)).toContain('https://')
  })
})
