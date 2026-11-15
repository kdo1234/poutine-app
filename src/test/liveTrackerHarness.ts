import { createTrackerRelay } from '../../electron/trackerRelay'
import { memorySecretStore } from '../../electron/testFixtures/memorySecretStore'
import { deviceAssignmentField } from '../domain/deviceAssignment'
import type { MirrorLink } from '../domain/trackerMirror/mirrorTypes'
import type { TrackerTransport } from '../services/trackerMirror/trackerHttp'
import { relayTrackerTransport } from '../services/trackerMirror/trackerRelayTransport'
import { allowLiveNetwork } from './networkGuard'

/**
 * Shared setup of the GitLab live gate (`*.live.test.ts`, run only by
 * scripts/gitlab-live-test.mjs, which starts a throwaway GitLab and passes its
 * address, the provisioned fixture and the NON-admin user's tokens in the
 * environment). Requests go through the real tracker relay (Node's fetch here;
 * Chromium's in the app) with a token held in an in-memory secret store.
 */
export type GitLabLiveFixture = {
  projectId: number
  projectPath: string
  rootId: number
  users: { ana: { id: number; email: string }; bo: { id: number; publicEmail: string }; cy: { id: number } }
}

export const liveBaseUrl = process.env.POUTINE_GITLAB_LIVE_URL ?? ''
export const liveEnabled = Boolean(liveBaseUrl && process.env.POUTINE_GITLAB_LIVE_TOKEN)
// AI10: a live run opts in to the network explicitly (POUTINE_LIVE=1, set by scripts/gitlab-live-test.mjs).
if (liveEnabled) allowLiveNetwork()
export const liveFixture = JSON.parse(process.env.POUTINE_GITLAB_LIVE_FIXTURE ?? '{}') as GitLabLiveFixture

export type LiveToken = 'api' | 'readApi' | 'expired' | 'revoked'
const tokenEnv: Record<LiveToken, string> = {
  api: 'POUTINE_GITLAB_LIVE_TOKEN',
  readApi: 'POUTINE_GITLAB_LIVE_TOKEN_READ_API',
  expired: 'POUTINE_GITLAB_LIVE_TOKEN_EXPIRED',
  revoked: 'POUTINE_GITLAB_LIVE_TOKEN_REVOKED',
}

export type LiveRequestLog = Array<{ method: string; path: string; status: number }>

/** A transport through the tracker relay for one of the fixture's tokens, logging every exchange. */
export async function liveTransport(token: LiveToken = 'api', exchanges: LiveRequestLog = []): Promise<TrackerTransport> {
  const relay = createTrackerRelay({ store: memorySecretStore(), fetch })
  await relay.setCredential('gitlab-live', { siteUrl: liveBaseUrl, authType: 'bearer', token: process.env[tokenEnv[token]] ?? '' })
  const transport = relayTrackerTransport('gitlab-live', { trackerRequest: (connectionId, request) => relay.request(connectionId, request) })
  if (!transport) throw new Error('no relay transport')
  return async (request) => {
    const response = await transport(request)
    exchanges.push({ method: request.method, path: request.path, status: response.status })
    return response
  }
}

export function liveLink(overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_gitlablive',
    tracker: 'gitlab',
    siteUrl: liveBaseUrl,
    external: { projectKey: String(liveFixture.projectId) },
    poutineProjectId: 'project_live',
    ...deviceAssignmentField('device_live'),
    enabled: true,
    createdAt: '2026-10-01T00:00:00Z',
    ...overrides,
  }
}

/** A raw GitLab API read as the token user (to check what GitLab itself stored). */
export async function gitlabGet<T>(path: string): Promise<T> {
  const response = await fetch(`${liveBaseUrl}/api/v4${path}`, { headers: { 'PRIVATE-TOKEN': process.env.POUTINE_GITLAB_LIVE_TOKEN ?? '' } })
  if (!response.ok) throw new Error(`GET ${path}: ${response.status}`)
  return await response.json() as T
}
