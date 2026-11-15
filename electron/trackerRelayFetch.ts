import { fetchOnlySession } from './fetchOnlySession'
import type { TrackerFetch } from './trackerRelay'

/**
 * The tracker relay's network stack in the app (docs/tracker-mirror.md
 * "Credentials"; docs/technical-guide.md "Tracker Mirror"): Chromium's, through
 * a dedicated in-memory session, instead of Node's global `fetch`.
 *
 * - Certificates are verified by the OS, so a self-hosted GitLab or Jira Data
 *   Center behind a company's private CA works once that CA is trusted in the
 *   macOS keychain (Node's `fetch` trusts only its bundled CAs).
 * - The system proxy settings (PAC, corporate proxies) apply.
 * - The session is not persisted and shares nothing with the app window or
 *   the browser panel: no cookies, cache or webRequest handlers of theirs; the
 *   relay also sends `credentials: 'omit'`, so a tracker's session cookie is
 *   neither stored nor sent.
 *
 * Created on the first request (sessions need the app to be ready; the relay
 * IPC is registered before that), with the fetch-only session policy.
 */
const trackerRelayPartition = 'poutine-tracker-relay'

export const electronTrackerFetch: TrackerFetch = fetchOnlySession(trackerRelayPartition)
