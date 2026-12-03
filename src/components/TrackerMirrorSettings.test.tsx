import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serializeMirrorLinks } from '../domain/trackerMirror/mirrorLinks'
import { emptyMirrorRunCounts, type MirrorLink } from '../domain/trackerMirror/mirrorTypes'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { registerTrackerMirrorSyncNow } from '../app/trackerMirrorControl'
import type { TrackerRelayRequest, TrackerRelayResult } from '../services/trackerMirror/trackerRelayTypes'
import type { ReadModelView } from '../services/readModel/client/types'
import { fakeReadModelView } from '../test/readModelTestClient'
import * as appNoticeStore from '../app/appNoticeStore'
import * as logger from '../services/logger'
import * as vaultSettings from '../services/vaultSettings'
import * as remoteSyncConfig from '../services/remoteSyncConfig'
import TrackerMirrorSettings from './TrackerMirrorSettings'
import { testPlatformApi } from '../test/testPlatformApi'

const root = '/vault'
const readModel = vi.hoisted(() => ({ view: null as ReadModelView | null }))

vi.mock(import('../app/readModel/hooks'), async (importOriginal) => ({
  ...(await importOriginal()),
  useReadModelView: () => {
    if (!readModel.view) throw new Error('read model view is not installed')
    return readModel.view
  },
}))

readModel.view = fakeReadModelView({
  listRows: () => ({ rows: [{ id: 'project_alpha', name: 'Launch' }, { id: 'project_beta', name: 'Beta' }], totalCount: 2, page: { limit: 500, offset: 0 } }) as never,
})

const existing: MirrorLink = {
  id: 'mirror_one',
  tracker: 'mock',
  siteUrl: 'http://127.0.0.1:4010',
  external: { projectKey: 'MOCK', projectName: 'Mock project' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  createdAt: '2026-09-01T00:00:00Z',
}

/** Tracker connections this device holds no token for. */
const tokenless = new Set<string>()

function platform(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial).map(([path, text]) => [`${root}/${path}`, text]))
  // Main's relay sends only to a site the committed links name (electron/committedTrackerLinks.ts).
  const linksPath = `${root}/settings/tracker-mirror.json`
  const committed = { links: files.get(linksPath) ?? '' }
  const api = {
    readFile: vi.fn((path: string) => (files.has(path) ? Promise.resolve(files.get(path) as string) : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })))),
    writeFile: vi.fn((path: string, text: string) => {
      files.set(path, text)
      return Promise.resolve({ ok: true as const })
    }),
    deleteFile: vi.fn((path: string) => {
      files.delete(path)
      return Promise.resolve({ ok: true as const })
    }),
    trackerCredentialStatus: vi.fn((id: string) => Promise.resolve(tokenless.has(id) ? { saved: false as const } : { saved: true as const, siteUrl: 'http://127.0.0.1:4010', authType: 'bearer' as const })),
    setTrackerCredential: vi.fn(() => Promise.resolve({ ok: true as const })),
    deleteTrackerCredential: vi.fn(() => Promise.resolve({ ok: true as const })),
    flushVaultGitCommits: vi.fn(() => {
      committed.links = files.get(linksPath) ?? ''
      return Promise.resolve({ ok: true as const })
    }),
    trackerRequest: vi.fn((_id: string, request: TrackerRelayRequest) => Promise.resolve<TrackerRelayResult>(
      !committed.links.includes('http://127.0.0.1:4010')
        ? { ok: false, code: 'not-linked', error: 'http://127.0.0.1:4010 is not a tracker site an open vault links.' }
        : request.path === '/api/projects/NEW'
        ? { ok: true, status: 200, headers: {}, body: '{"key":"NEW","name":"New project"}' }
        : { ok: true, status: 404, headers: {}, body: '{"error":"No such project."}' },
    )),
    confirmDestructive: vi.fn(() => Promise.resolve({ confirmed: true })),
  } as unknown as PlatformApi
  initPlatformApi(api)
  return { api, files }
}

function renderSection() {
  return render(<TrackerMirrorSettings vaultPath={root} />)
}

afterEach(() => {
  tokenless.clear()
  initPlatformApi(testPlatformApi({}))
})

/** Opens the new-link form for the mock tracker with its address typed. */
async function startMockLink() {
  renderSection()
  await userEvent.click(await screen.findByRole('button', { name: 'Add Link' }))
  await userEvent.selectOptions(screen.getByLabelText('Tracker'), 'mock')
  await userEvent.type(screen.getByLabelText('Tracker address'), 'http://127.0.0.1:4010')
}

describe('TrackerMirrorSettings', () => {
  it('logs a failed vault settings read and still offers a new link', async () => {
    platform()
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    const loadSettings = vi.spyOn(vaultSettings, 'loadVaultSettings').mockRejectedValueOnce(new Error('unreadable'))
    const loadRemote = vi.spyOn(remoteSyncConfig, 'loadRemoteSyncConfig').mockResolvedValue(null)
    renderSection()
    expect(await screen.findByRole('button', { name: 'Add Link' })).toBeInTheDocument()
    await waitFor(() => expect(logged).toHaveBeenCalledWith('settings.tracker_mirror_vault_read_failed', expect.any(Error)))
    expect(loadRemote).toHaveBeenCalled()
    loadSettings.mockRestore()
    loadRemote.mockRestore()
    logged.mockRestore()
  })

  it('lists links with their status and a working "Sync Now", and asks for this person\'s token where it is missing', async () => {
    tokenless.add('mock-127_0_0_2_4010')
    platform({
      'settings/tracker-mirror.json': serializeMirrorLinks([existing, { ...existing, id: 'mirror_two', siteUrl: 'http://127.0.0.2:4010', external: { projectKey: 'OTHER' } }]),
      '.poutine/tracker-mirror/state.json': JSON.stringify({ format: 'poutine.tracker-mirror-state.v1', links: { mirror_one: { failures: 0, lastRunAt: 1, lastSummary: { linkId: 'mirror_one', startedAt: '2026-09-27T10:00:00Z', finishedAt: '2026-09-27T10:00:01Z', full: true, counts: { ...emptyMirrorRunCounts(), createdLocal: 2 }, openConflicts: 1, itemErrors: [] } } } }),
    })
    const syncNow = vi.fn(() => Promise.resolve([]))
    const unregister = registerTrackerMirrorSyncNow(root, syncNow)
    renderSection()

    const row = await screen.findByRole('listitem', { name: /Launch ↔ Mock tracker Mock project \(MOCK\)/u })
    expect(within(row).getByText('Up to date')).toBeTruthy()
    expect(within(row).getByText('1 conflict')).toBeTruthy()
    expect(within(row).getByText(/2 created/u)).toBeTruthy()
    const other = screen.getByRole('listitem', { name: /OTHER/u })
    expect(await within(other).findByText('Save your own token below to mirror this link from this device.')).toBeTruthy()
    expect(within(other).queryByRole('button', { name: 'Sync Now' })).toBeNull()

    await userEvent.click(within(row).getByRole('button', { name: 'Sync Now' }))
    expect(syncNow).toHaveBeenCalledWith('mirror_one')
    unregister()
  })

  it('adds a link: saves the token on this device, checks access and stores the link', async () => {
    const { api, files } = platform()
    await startMockLink()
    await userEvent.type(screen.getByLabelText('Tracker project'), 'NEW')
    await userEvent.selectOptions(screen.getByLabelText('Poutine project'), 'project_beta')
    await userEvent.type(screen.getByLabelText('Access token'), 'mock-token')
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))

    await waitFor(() => expect(files.has(`${root}/settings/tracker-mirror.json`)).toBe(true))
    expect(api.setTrackerCredential).toHaveBeenCalledWith('mock-127_0_0_1_4010', { siteUrl: 'http://127.0.0.1:4010', authType: 'bearer', token: 'mock-token' })
    const saved = JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{}') as { links: MirrorLink[] }
    expect(saved.links[0]).toMatchObject({ tracker: 'mock', poutineProjectId: 'project_beta', external: { projectKey: 'NEW', projectName: 'New project' } })
    expect(await screen.findByRole('listitem', { name: /Beta ↔ Mock tracker New project \(NEW\)/u })).toBeTruthy()
  })

  it('adds a GitLab link from a pasted project link: stores the numeric project id, the server version and edition', async () => {
    const { api, files } = platform()
    const answers: Record<string, unknown> = {
      '/api/v4/version': { version: '19.4.1', revision: 'abc', enterprise: true },
      '/api/v4/projects/garden%2Ftasks': { id: 42, name: 'tasks', path_with_namespace: 'garden/tasks', permissions: { project_access: { access_level: 30 }, group_access: null } },
      '/api/v4/user': { id: 7, username: 'demo', name: 'Demo User', email: 'demo@example.com' },
      '/api/graphql': { data: { project: { workItems: { nodes: [] } } } },
    }
    vi.mocked(api.trackerRequest!).mockImplementation((_id: string, request: TrackerRelayRequest) => Promise.resolve<TrackerRelayResult>(
      request.path in answers
        ? { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(answers[request.path]) }
        : { ok: true, status: 404, headers: {}, body: '{"message":"404 Not found"}' },
    ))
    renderSection()
    await userEvent.click(await screen.findByRole('button', { name: 'Add Link' }))
    await userEvent.selectOptions(screen.getByLabelText('Tracker'), 'gitlab')
    expect(screen.getByLabelText('Access token').getAttribute('placeholder')).toMatch(/api scope/u)
    await userEvent.type(screen.getByLabelText('Tracker project'), 'https://gitlab.corp.example/garden/tasks/-/issues')
    await userEvent.type(screen.getByLabelText('Issue filter'), 'labels=team-garden')
    await userEvent.selectOptions(screen.getByLabelText('Poutine project'), 'project_beta')
    await userEvent.type(screen.getByLabelText('Access token'), 'test-pat-value')
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))

    await waitFor(() => expect(files.has(`${root}/settings/tracker-mirror.json`)).toBe(true))
    expect(api.setTrackerCredential).toHaveBeenCalledWith('gitlab-gitlab_corp_example', { siteUrl: 'https://gitlab.corp.example', authType: 'bearer', token: 'test-pat-value' })
    const saved = JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{}') as { links: MirrorLink[] }
    expect(saved.links[0]).toMatchObject({
      tracker: 'gitlab',
      siteUrl: 'https://gitlab.corp.example',
      external: { projectKey: '42', projectName: 'garden/tasks' },
      options: { filterLabels: 'team-garden', projectPath: 'garden/tasks', serverVersion: '19.4.1', edition: 'ee' },
    })
    expect(JSON.stringify(saved)).not.toContain('test-pat-value')
    const row = await screen.findByRole('listitem', { name: /Beta ↔ GitLab garden\/tasks \(42\)/u })
    expect(within(row).getByRole('button', { name: 'People' })).toBeTruthy()
  })

  it('edits a Jira link\'s status map and team groups', async () => {
    const jira: MirrorLink = { ...existing, id: 'mirror_jira', tracker: 'jira', siteUrl: 'https://acme.atlassian.net', external: { projectKey: 'ED', projectName: 'Delivery' }, statusMap: { Blocked: 'new' } }
    const { files } = platform({ 'settings/tracker-mirror.json': serializeMirrorLinks([jira]) })
    renderSection()
    const row = await screen.findByRole('listitem', { name: /Delivery \(ED\)/u })
    await userEvent.click(within(row).getByRole('button', { name: 'Mapping' }))
    const statusField = within(row).getByLabelText('Status map')
    expect((statusField as HTMLInputElement).value).toBe('Blocked=new')
    await userEvent.clear(statusField)
    await userEvent.type(statusField, 'In Review=finished')
    await userEvent.click(within(row).getByRole('button', { name: 'Save Mapping' }))
    expect(await within(row).findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('new, open or done') as unknown)
    await userEvent.clear(statusField)
    await userEvent.type(statusField, 'In Review=done')
    await userEvent.type(within(row).getByLabelText('Team groups'), 'Platform=platform-devs')
    await userEvent.click(within(row).getByRole('button', { name: 'Save Mapping' }))
    await waitFor(() => {
      const saved = JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{}') as { links: MirrorLink[] }
      expect(saved.links[0]).toMatchObject({ statusMap: { 'In Review': 'done' }, options: { teamGroups: ['Platform=platform-devs'] } })
    })
  })

  it('refuses a second link to a tracker project the vault already mirrors (each would adopt the other\'s tasks)', async () => {
    const { api, files } = platform({ 'settings/tracker-mirror.json': serializeMirrorLinks([existing]) })
    renderSection()
    await userEvent.click(await screen.findByRole('button', { name: 'Add Link' }))
    await userEvent.selectOptions(screen.getByLabelText('Tracker'), 'mock')
    await userEvent.type(screen.getByLabelText('Tracker address'), 'http://127.0.0.1:4010/')
    await userEvent.type(screen.getByLabelText('Tracker project'), 'mock')
    await userEvent.selectOptions(screen.getByLabelText('Poutine project'), 'project_beta')
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('already mirrors') as unknown)
    const saved = JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{}') as { links: MirrorLink[] }
    expect(saved.links.map((link) => link.id)).toEqual(['mirror_one'])
    expect(api.trackerRequest).not.toHaveBeenCalled()
  })

  it('ties a missing field\'s error to that field and moves focus to it (A11-14)', async () => {
    platform()
    await startMockLink()
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))
    const project = screen.getByLabelText('Tracker project')
    await waitFor(() => expect(project).toHaveFocus())
    expect(project).toHaveAttribute('aria-invalid', 'true')
    expect(document.getElementById(project.getAttribute('aria-describedby') ?? '')).toHaveTextContent('Enter the Mock tracker project to mirror.')
    expect(screen.getByLabelText('Tracker address')).not.toHaveAttribute('aria-invalid')
  })

  it('does not store a link the tracker refuses', async () => {
    const { files } = platform()
    await startMockLink()
    await userEvent.type(screen.getByLabelText('Tracker project'), 'MISSING')
    await userEvent.selectOptions(screen.getByLabelText('Poutine project'), 'project_alpha')
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('not found') as unknown)
    // Stored while it was checked (main sends only to a linked site, SEC-1), then taken out.
    expect((JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{"links":[]}') as { links: MirrorLink[] }).links).toEqual([])
  })

  it('deletes the token of a refused new link, and keeps one another link on the site uses', async () => {
    const { api } = platform()
    await startMockLink()
    await userEvent.type(screen.getByLabelText('Tracker project'), 'MISSING')
    await userEvent.selectOptions(screen.getByLabelText('Poutine project'), 'project_alpha')
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))
    await screen.findByRole('alert')
    expect(api.deleteTrackerCredential).toHaveBeenCalledWith('mock-127_0_0_1_4010')
  })

  it('keeps the token of a refused new link when another link on the site uses it', async () => {
    const { api, files } = platform({ 'settings/tracker-mirror.json': serializeMirrorLinks([{ ...existing, external: { projectKey: 'OTHER', projectName: 'Other' }, poutineProjectId: 'project_beta' }]) })
    await startMockLink()
    await userEvent.type(screen.getByLabelText('Tracker project'), 'MISSING')
    await userEvent.selectOptions(screen.getByLabelText('Poutine project'), 'project_alpha')
    await userEvent.click(screen.getByRole('button', { name: 'Save link' }))
    await screen.findByRole('alert')
    expect((JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{}') as { links: { id: string }[] }).links.map((link) => link.id)).toEqual(['mirror_one'])
    expect(api.deleteTrackerCredential).not.toHaveBeenCalled()
  })

  it('unlinking deletes that site\'s stored token after the link is gone', async () => {
    const { api, files } = platform({ 'settings/tracker-mirror.json': serializeMirrorLinks([existing]) })
    renderSection()
    const row = await screen.findByRole('listitem', { name: /MOCK/u })
    await userEvent.click(within(row).getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(api.deleteTrackerCredential).toHaveBeenCalledWith('mock-127_0_0_1_4010'))
    expect((JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{}') as { links: unknown[] }).links).toEqual([])
    expect(api.deleteTrackerCredential).toHaveBeenCalledTimes(1)
  })

  it('unlinking keeps the token another link on the same site still uses', async () => {
    const other: MirrorLink = { ...existing, id: 'mirror_two', external: { projectKey: 'TWO', projectName: 'Two' }, poutineProjectId: 'project_beta' }
    const { api, files } = platform({ 'settings/tracker-mirror.json': serializeMirrorLinks([existing, other]) })
    renderSection()
    const row = await screen.findByRole('listitem', { name: /MOCK/u })
    await userEvent.click(within(row).getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(screen.queryByRole('listitem', { name: /MOCK/u })).toBeNull())
    expect((JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{}') as { links: { id: string }[] }).links.map((link) => link.id)).toEqual(['mirror_two'])
    expect(api.deleteTrackerCredential).not.toHaveBeenCalled()
  })

  it('tells the user which site\'s saved sign-in could not be removed', async () => {
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    const published = vi.spyOn(appNoticeStore, 'publishAppNotice')
    const { api } = platform({ 'settings/tracker-mirror.json': serializeMirrorLinks([existing]) })
    vi.mocked(api.deleteTrackerCredential as NonNullable<typeof api.deleteTrackerCredential>).mockRejectedValueOnce(new Error('keychain locked'))
    renderSection()
    const row = await screen.findByRole('listitem', { name: /MOCK/u })
    await userEvent.click(within(row).getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(published).toHaveBeenCalledWith(expect.objectContaining({ message: "Couldn't remove the saved sign-in for 127.0.0.1:4010. Remove it with your system's credential tools (Keychain Access on a Mac)." })))
    expect(logged).toHaveBeenCalledWith('tracker_mirror.credential_delete_failed', expect.objectContaining({ message: 'keychain locked' }))
  })

  it('unlinks after confirmation and keeps both copies', async () => {
    const { api, files } = platform({ 'settings/tracker-mirror.json': serializeMirrorLinks([existing]), '.poutine/tracker-mirror/records/mirror_one.json': '{}' })
    renderSection()
    const row = await screen.findByRole('listitem', { name: /MOCK/u })
    await userEvent.click(within(row).getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(screen.queryByRole('listitem', { name: /MOCK/u })).toBeNull())
    expect(api.confirmDestructive).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('stay') as unknown }))
    expect((JSON.parse(files.get(`${root}/settings/tracker-mirror.json`) ?? '{}') as { links: unknown[] }).links).toEqual([])
    expect(files.has(`${root}/.poutine/tracker-mirror/records/mirror_one.json`)).toBe(false)
  })
})
