/**
 * The error-code union (HUB1). Types only: area tables and the lookup live in
 * their own modules, and nothing re-exports them through a barrel.
 */

export type HttpErrorCode =
  | 'http.timeout'
  | 'http.network-unreachable'
  | 'http.rate-limited'
  | 'http.rate-limit-wait'
  | 'http.rate-limit-hint'

export type IpcErrorCode = 'ipc.incomplete-install' | 'ipc.bad-argument'

export type ModelErrorCode =
  | 'model.not-installed'
  | 'model.incomplete'
  | 'model.stream-error'
  | 'model.refused-key'
  | 'model.missing'
  | 'model.not-found'
  | 'model.rate-limited'
  | 'model.server'
  | 'model.status'

export type SyncErrorCode = 'sync.offline' | 'sync.rate-limited'

export type VaultErrorCode =
  | 'vault.missing'
  | 'vault.permission'
  | 'vault.disk-full'
  | 'vault.read-only'
  | 'vault.not-directory'
  | 'vault.io'

export type ErrorCode = HttpErrorCode | IpcErrorCode | ModelErrorCode | SyncErrorCode | VaultErrorCode
