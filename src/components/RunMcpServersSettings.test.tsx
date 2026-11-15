import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultRunMcpServers, runMcpServersSettingsKey, type RunMcpServer } from '../domain/runMcpServers'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { RunMcpServersSettings } from './RunMcpServersSettings'

function installPlatform(stored: unknown, answer: (servers: RunMcpServer[]) => { ok: true; servers: RunMcpServer[] } | { ok: false; reason: 'declined' } = (servers) => ({ ok: true, servers })) {
  const setRunMcpServers = vi.fn(async (servers: RunMcpServer[]) => answer(servers))
  const writeAppSettings = vi.fn(async () => ({ ok: true as const }))
  initPlatformApi(testPlatformApi({
    readAppSettings: vi.fn(async () => (stored === undefined ? {} : { [runMcpServersSettingsKey]: stored })),
    setRunMcpServers,
    writeAppSettings,
  }))
  return { setRunMcpServers, writeAppSettings }
}

afterEach(() => { initPlatformApi(null as never) })

describe('RunMcpServersSettings (SEC-10)', () => {
  it('shows Poutine\'s chat tools on by default and adds a command server through main', async () => {
    const api = installPlatform(undefined)
    render(<RunMcpServersSettings />)
    expect(await screen.findByRole('checkbox', { name: "Poutine's chat tools" })).toBeChecked()
    fireEvent.change(screen.getByRole('textbox', { name: 'Server name' }), { target: { value: 'files' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Server command' }), { target: { value: 'npx' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Server arguments, one per line' }), { target: { value: 'files-mcp\n--root' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }))
    await waitFor(() => expect(api.setRunMcpServers).toHaveBeenCalledWith([...defaultRunMcpServers, { kind: 'command', name: 'files', command: 'npx', args: ['files-mcp', '--root'], trusted: false }]))
    expect(await screen.findByText('files added.')).toBeInTheDocument()
    expect(screen.getByText('npx files-mcp --root')).toBeInTheDocument()
    expect(api.writeAppSettings).not.toHaveBeenCalled()
  })

  it('keeps the list as it was when main refuses the change', async () => {
    const files: RunMcpServer = { kind: 'url', name: 'docs', url: 'https://docs.example/mcp', trusted: false }
    const api = installPlatform([...defaultRunMcpServers, files], () => ({ ok: false, reason: 'declined' }))
    render(<RunMcpServersSettings />)
    const trusted = await screen.findByRole('checkbox', { name: 'Trusted', description: /Run docs's tools/ })
    fireEvent.click(trusted)
    await waitFor(() => expect(api.setRunMcpServers).toHaveBeenCalledWith([...defaultRunMcpServers, { ...files, trusted: true }]))
    expect(await screen.findByText('That change is not allowed.')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Trusted', description: /Run docs's tools/ })).not.toBeChecked()
  })

  it('saves a header and signs in to an address server through main, and shows only which credentials are saved (S14e)', async () => {
    const docs: RunMcpServer = { kind: 'url', name: 'docs', url: 'https://docs.example/mcp', trusted: false }
    const saveRunMcpServerHeader = vi.fn(async (_name: string, header: string) => ({ ok: true as const, status: { headerNames: [header], signedIn: false } }))
    const signInRunMcpServer = vi.fn(async () => ({ ok: true as const, status: { headerNames: ['Authorization'], signedIn: true } }))
    initPlatformApi(testPlatformApi({
      readAppSettings: vi.fn(async () => ({ [runMcpServersSettingsKey]: [...defaultRunMcpServers, docs] })),
      setRunMcpServers: vi.fn(async (servers: RunMcpServer[]) => ({ ok: true as const, servers })),
      runMcpServerCredentials: vi.fn(async () => ({ ok: true as const, status: { headerNames: [], signedIn: false } })),
      saveRunMcpServerHeader,
      signInRunMcpServer,
    }))
    render(<RunMcpServersSettings />)
    expect(await screen.findByText('No sign-in or headers saved.')).toBeInTheDocument()
    const value = screen.getByLabelText('docs header value')
    fireEvent.change(value, { target: { value: 'Bearer abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save header' }))
    await waitFor(() => expect(saveRunMcpServerHeader).toHaveBeenCalledWith('docs', 'Authorization', 'Bearer abc'))
    expect(await screen.findByText('Headers: Authorization.')).toBeInTheDocument()
    expect(value).toHaveValue('')
    fireEvent.change(screen.getByLabelText('docs client id'), { target: { value: 'poutine-app' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Signed in. Headers: Authorization.')).toBeInTheDocument()
    expect(signInRunMcpServer).toHaveBeenCalledWith('docs', 'poutine-app')
    expect(screen.getByRole('button', { name: 'Forget sign-in and headers' })).toBeInTheDocument()
  })

  it('shows why a stored list cannot be read', async () => {
    installPlatform([{ kind: 'url', name: 'x' }])
    render(<RunMcpServersSettings />)
    expect(await screen.findByText(/could not be read/)).toBeInTheDocument()
  })
})
