/**
 * Wire types of the tracker relay IPC (electron/trackerRelay.ts ↔
 * platformApi). Kept in src so the renderer and main share one definition.
 */
export type TrackerAuthType = 'basic' | 'bearer'

export type TrackerCredentialInput = {
  siteUrl: string
  /** `basic` = Jira Cloud (email + API token); `bearer` = Jira Data Center
   *  personal access token, Asana personal access token, mock tracker. */
  authType: TrackerAuthType
  username?: string
  token: string
}

export type TrackerCredentialStatus =
  | { saved: false }
  | { saved: true; siteUrl: string; authType: TrackerAuthType; username?: string }

export type TrackerRelayRequest = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  query?: Record<string, string | number | boolean | undefined>
  body?: string
  headers?: Record<string, string>
}

export type TrackerRelayResult =
  | { ok: true; status: number; headers: Record<string, string>; body: string }
  /** `network`: the host could not be reached (retried); `tls`: its
   *  certificate is not trusted (not retried). */
  | { ok: false; code: 'no-credential' | 'invalid' | 'network' | 'tls' | 'too-large' | 'not-linked'; error: string }
