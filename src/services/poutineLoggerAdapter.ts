import { redactError } from './logRedaction'
import type { PoutineLogger, PoutineLogDetails, PoutineLogLevel } from './poutineLoggerTypes'

export function createPoutineLoggerAdapter(
  write: (level: PoutineLogLevel, event: string, details?: PoutineLogDetails) => void,
): PoutineLogger {
  return {
    debug: (event: string, details?: PoutineLogDetails) => write('debug', event, details),
    info: (event: string, details?: PoutineLogDetails) => write('info', event, details),
    warn: (event: string, details?: PoutineLogDetails) => write('warn', event, details),
    error: (event: string, details?: PoutineLogDetails) => write('error', event, details),
    exception: (event: string, error: unknown, details?: PoutineLogDetails) => write('error', event, {
      ...(details ?? {}),
      error: redactError(error),
    }),
  }
}
