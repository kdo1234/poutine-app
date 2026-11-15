import type { SyncErrorCode } from './errorCodes'

export const syncErrorText = {
  'sync.offline': "You're offline. Poutine will retry when you're back online.",
  'sync.rate-limited': 'The tracker is rate limiting requests; retry in {seconds} s.',
} as const satisfies Record<SyncErrorCode, string>
