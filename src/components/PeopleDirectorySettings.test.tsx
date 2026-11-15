import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inMemoryAppSettingsWriters } from '../test/fakeAppSettings'
import { initPlatformApi } from '../platform/platformApi'
import * as logger from '../services/logger'
import * as vaultSettings from '../services/vaultSettings'
import { PeopleDirectorySettings } from './PeopleDirectorySettings'
import * as fieldUndoSession from '../app/fieldUndoSession'
import type { PeopleDirectoryLookupRequest, PeopleDirectoryLookupResponse } from '../domain/peopleDirectoryWire'

const confirmMock = vi.fn<(options: { title: string; message: string }) => Promise<boolean>>()
vi.mock('../platform/confirmDestructive', () => ({
  confirmDestructiveAction: (options: { title: string; message: string }) => confirmMock(options),
}))

const vaultRoot = '/vaults/work'
const origin = 'https://directory.example.com'
const savedYaml = [
  'format: poutine.people-directory.v1',
  'enabled: true',
  `urlTemplate: "${origin}/people?email={email}"`,
  'method: GET',
  'headers:',
  '  Accept: application/json',
  'mapping:',
  '  root: results[0]',
  '  name: displayName',
  '  organization: org',
].join('\n')

function installPlatform(options: { yaml?: string; lookup?: (request: PeopleDirectoryLookupRequest) => PeopleDirectoryLookupResponse } = {}) {
  const files = new Map<string, string>([[`${vaultRoot}/settings/settings.yaml`, 'format: poutine.settings.v1\nvaultId: vault_work\nsystemPrompt: ""\n']])
  if (options.yaml !== undefined) files.set(`${vaultRoot}/settings/people-directory.yaml`, options.yaml)
  const appSettings: Record<string, unknown> = {}
  const api = {
    readFile: vi.fn(async (path: string) => {
      const content = files.get(path)
      if (content === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
      return content
    }),
    writeFile: vi.fn(async (path: string, content: string) => { files.set(path, content) }),
    readAppSettings: vi.fn(async () => ({ ...appSettings })),
    ...inMemoryAppSettingsWriters(() => appSettings, (next) => Object.assign(appSettings, next)),
    peopleDirectoryTokenStatus: vi.fn(async () => ({ saved: false })),
    setPeopleDirectoryToken: vi.fn(async (request: { origin: string }) => ({ ok: true as const, origin: request.origin })),
    deletePeopleDirectoryToken: vi.fn(async () => ({ ok: true as const })),
    peopleDirectoryLookup: vi.fn(async (request: PeopleDirectoryLookupRequest) => options.lookup?.(request)
      ?? { ok: true as const, status: 200, origin, body: { results: [{ displayName: 'Casey Morgan', org: 'Example Co' }] } }),
  }
  initPlatformApi(api as never)
  return { api, files, appSettings }
}

afterEach(() => {
  initPlatformApi(null as never)
  confirmMock.mockReset()
})

describe('PeopleDirectorySettings', () => {
  it('logs a failed vault settings read and still loads the directory form', async () => {
    installPlatform()
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    const load = vi.spyOn(vaultSettings, 'loadVaultSettings').mockRejectedValueOnce(new Error('unreadable'))
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect(screen.getByLabelText('Directory URL')).toBeEnabled())
    expect(logged).toHaveBeenCalledWith('settings.people_directory_vault_read_failed', expect.any(Error))
    load.mockRestore()
    logged.mockRestore()
  })

  it('loads the vault config into the form', async () => {
    installPlatform({ yaml: savedYaml })
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect((screen.getByLabelText('Directory URL') as HTMLInputElement).value).toBe(`${origin}/people?email={email}`))
    expect((screen.getByLabelText('Look people up when an email is entered') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Request headers') as HTMLTextAreaElement).value).toBe('Accept: application/json')
    expect((screen.getByLabelText('Response root') as HTMLInputElement).value).toBe('results[0]')
    expect((screen.getByLabelText('Full name') as HTMLInputElement).value).toBe('displayName')
  })

  it('ends the field undo session when a field loses focus', async () => {
    installPlatform()
    const finish = vi.spyOn(fieldUndoSession, 'finishFieldUndoSession').mockImplementation(() => undefined)
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect(screen.getByLabelText('Directory URL')).toBeTruthy())
    fireEvent.blur(screen.getByLabelText('Directory URL'))
    expect(finish).toHaveBeenCalledTimes(1)
    finish.mockRestore()
  })

  it('saves the config to settings/people-directory.yaml', async () => {
    const { files } = installPlatform()
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect(screen.getByLabelText('Directory URL')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('Look people up when an email is entered'))
    fireEvent.change(screen.getByLabelText('Directory URL'), { target: { value: `${origin}/people?email={email}` } })
    fireEvent.change(screen.getByLabelText('Organization'), { target: { value: 'org' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save directory settings' }))
    await waitFor(() => expect(files.get(`${vaultRoot}/settings/people-directory.yaml`)).toContain('organization: org'))
    expect(files.get(`${vaultRoot}/settings/people-directory.yaml`)).toContain('enabled: true')
  })

  it('refuses a plain-http public URL with a clear message', async () => {
    const { files } = installPlatform()
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect(screen.getByLabelText('Directory URL')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Directory URL'), { target: { value: 'http://directory.example.com/people?email={email}' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save directory settings' }))
    await waitFor(() => expect(screen.getByText('The URL must use https unless it points at this device or your local network.')).toBeTruthy())
    expect(files.has(`${vaultRoot}/settings/people-directory.yaml`)).toBe(false)
  })

  it('asks consent naming the host before a test lookup, then shows the mapped result', async () => {
    const { api, appSettings } = installPlatform({ yaml: savedYaml })
    confirmMock.mockResolvedValue(true)
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect((screen.getByLabelText('Directory URL') as HTMLInputElement).value).not.toBe(''))
    fireEvent.change(screen.getByLabelText('Test email'), { target: { value: 'casey.morgan@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test Lookup' }))
    await waitFor(() => expect(screen.getByText('Casey')).toBeTruthy())
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Send email addresses to directory.example.com?' }))
    expect(appSettings.peopleDirectoryConsentByVault).toEqual({ vault_work: [origin] })
    expect(api.peopleDirectoryLookup).toHaveBeenCalledWith(expect.objectContaining({ vaultKey: 'vault_work', vaultRoot, email: 'casey.morgan@example.com' }))
    expect(screen.getByText('Morgan')).toBeTruthy()
    expect(screen.getByText('Example Co')).toBeTruthy()
  })

  it('sends nothing when consent is declined', async () => {
    const { api } = installPlatform({ yaml: savedYaml })
    confirmMock.mockResolvedValue(false)
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect((screen.getByLabelText('Directory URL') as HTMLInputElement).value).not.toBe(''))
    fireEvent.change(screen.getByLabelText('Test email'), { target: { value: 'casey.morgan@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test Lookup' }))
    await waitFor(() => expect(screen.getByText('No lookup sent — this device has not allowed directory.example.com.')).toBeTruthy())
    expect(api.peopleDirectoryLookup).not.toHaveBeenCalled()
  })

  it('shows a failed test lookup', async () => {
    installPlatform({ yaml: savedYaml, lookup: () => ({ ok: false, reason: 'unauthorized', status: 401, origin }) })
    confirmMock.mockResolvedValue(true)
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect((screen.getByLabelText('Directory URL') as HTMLInputElement).value).not.toBe(''))
    fireEvent.change(screen.getByLabelText('Test email'), { target: { value: 'casey.morgan@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test Lookup' }))
    await waitFor(() => expect(screen.getByText('directory.example.com refused the lookup (401) — check the token saved on this device.')).toBeTruthy())
  })

  it('saves the token on this device for the configured origin', async () => {
    const { api } = installPlatform({ yaml: savedYaml })
    render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    await waitFor(() => expect((screen.getByLabelText('Directory URL') as HTMLInputElement).value).not.toBe(''))
    fireEvent.change(screen.getByLabelText('Directory token'), { target: { value: 'tok-123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Token' }))
    await waitFor(() => expect(api.setPeopleDirectoryToken).toHaveBeenCalledWith({ vaultKey: 'vault_work', vaultRoot, origin, token: 'tok-123' }))
    await waitFor(() => expect(screen.getByText('Token saved on this device for directory.example.com.')).toBeTruthy())
  })

  it('renders nothing where lookups are unavailable', () => {
    initPlatformApi({ readFile: vi.fn() } as never)
    const { container } = render(<PeopleDirectorySettings vaultPath={vaultRoot} workspaceReady />)
    expect(container.innerHTML).toBe('')
  })
})
