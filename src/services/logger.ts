import { recordRuntimeDiagnostic, setRuntimeDiagnosticsFailureLogger } from './runtimeDiagnostics'
import { createPoutineLoggerAdapter } from './poutineLoggerAdapter'
import { redactLogDetails } from './logRedaction'
import type { PoutineLogDetails, PoutineLogLevel } from './poutineLoggerTypes'

function write(level: PoutineLogLevel, event: string, details?: PoutineLogDetails) {
  recordRuntimeDiagnostic({
    category: 'log',
    event,
    details: {
      level,
      ...(redactLogDetails(details ?? {}) as Record<string, unknown>),
    },
  })
}

export const poutineRuntimeLogger = createPoutineLoggerAdapter(write)

// A diagnostics write failure cannot import this module (that cycle). It calls the hook.
setRuntimeDiagnosticsFailureLogger((event, error) => {
  poutineRuntimeLogger.exception(event, error)
})

export function logRuntimeError(event: string, error: unknown, details?: PoutineLogDetails) {
  poutineRuntimeLogger.exception(event, error, details)
}
