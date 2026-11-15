import { isHttpError } from '../httpClient'

/** Run-stopping errors: the whole run backs off instead of skipping an item. */
export function isRunStoppingTrackerError(error: unknown): boolean {
  return isHttpError(error) && (error.code === 'auth' || error.code === 'rate-limited' || error.code === 'network' || error.code === 'tls' || error.code === 'no-credential')
}
