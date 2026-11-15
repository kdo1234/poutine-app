/**
 * An error main's process-level handlers caught (OB1): an uncaught exception, an unhandled
 * rejection, or a window or child process that crashed or hung. Main logs it to main.log and sends
 * it to every window, which records it in its vault's diagnostics tail. Only redacted, token-shaped
 * fields: no message text, no paths.
 */
export type MainProcessError = {
  event: 'uncaught_exception' | 'unhandled_rejection' | 'render_process_gone' | 'unresponsive' | 'child_process_gone'
  ref: string
  errorClass?: string
  /** Electron's crash reason (`crashed`, `oom`, ...): a code, so the redaction owner keeps it. */
  reasonCode?: string
  exitCode?: number
  processType?: string
}
