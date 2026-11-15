export type PoutineLogLevel = 'debug' | 'info' | 'warn' | 'error'

export type PoutineLogDetails = Record<string, unknown>

export type PoutineLogger = {
  debug(event: string, details?: PoutineLogDetails): void
  info(event: string, details?: PoutineLogDetails): void
  warn(event: string, details?: PoutineLogDetails): void
  error(event: string, details?: PoutineLogDetails): void
  exception(event: string, error: unknown, details?: PoutineLogDetails): void
}
