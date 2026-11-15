import { expect } from 'vitest'
import { appErrorText } from '../domain/appNotices'
import type { AppErrorEntry } from '../services/vaultFileErrorMessage'

/**
 * Matches the app-error entry a producer published by what the tray shows for it: the entry's path
 * and `appErrorText`. `expected` takes the same values `expect.objectContaining` does (a string, a
 * regex matcher, `expect.stringContaining(...)`), so a test names the words the user reads, not the code.
 */
export function shownAppError(expected: { path?: unknown; message?: unknown }) {
  const view = expect.objectContaining(expected) as unknown as { asymmetricMatch: (actual: unknown) => boolean }
  return {
    asymmetricMatch: (actual: unknown) => {
      const entry = actual as Partial<AppErrorEntry> | null
      if (!entry || typeof entry !== 'object' || !entry.code || !entry.subject) return false
      return view.asymmetricMatch({ path: entry.subject.path, message: appErrorText({ code: entry.code, subject: entry.subject, cause: entry.cause }) })
    },
    toString: () => 'shownAppError',
    getExpectedType: () => 'object',
    toAsymmetricMatcher: () => `shownAppError(${JSON.stringify(Object.keys(expected))})`,
  }
}
