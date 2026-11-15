import type { TrackerConnector, TrackerKind } from '../../domain/trackerMirror/mirrorTypes'
import { deviceStorage, deviceStorageKeys } from '../deviceStore'
import type { TrackerTransport } from './trackerHttp'

/**
 * Tracker connectors, each loaded on demand (none is in the startup chunk).
 * J2 adds `jira` (Cloud REST v3 + Data Center REST v2), J3 `asana`, and
 * `gitlab` (REST v4, self-managed or gitlab.com); the mock tracker connector
 * is offered in development builds only.
 */
type ConnectorFactory = (transport: TrackerTransport) => TrackerConnector

const loaders: Partial<Record<TrackerKind, () => Promise<ConnectorFactory>>> = {
  jira: async () => (await import('./jiraConnector')).createJiraConnector,
  asana: async () => (await import('./asanaConnector')).createAsanaConnector,
  gitlab: async () => (await import('./gitlabConnector')).createGitLabConnector,
  mock: async () => (await import('./mockTrackerConnector')).createMockTrackerConnector,
}

/** Mock tracker in development builds, builds made with
 *  VITE_POUTINE_MOCK_TRACKER=1, or after the device-local opt-in. */
function mockTrackerEnabled(): boolean {
  if (import.meta.env.DEV || import.meta.env.VITE_POUTINE_MOCK_TRACKER === '1') return true
  try {
    return deviceStorage()?.getItem(deviceStorageKeys.mockTracker.name) === '1'
  } catch {
    // best-effort: device storage that cannot be read leaves the mock tracker off
    return false
  }
}

export function availableTrackerKinds(allowMock: boolean = mockTrackerEnabled()): TrackerKind[] {
  return (Object.keys(loaders) as TrackerKind[]).filter((tracker) => tracker !== 'mock' || allowMock)
}

export async function loadTrackerConnector(tracker: TrackerKind, transport: TrackerTransport): Promise<TrackerConnector | null> {
  const load = loaders[tracker]
  return load ? (await load())(transport) : null
}
