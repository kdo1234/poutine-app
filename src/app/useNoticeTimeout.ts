/** The notice timeout store's React view (src/services/noticeTimeoutStore.ts); the first mount reads the setting. */
import { useEffect, useSyncExternalStore } from 'react'
import type { NoticeTimeoutSeconds } from '../domain/appNotices'
import { loadNoticeTimeout, noticeTimeoutSeconds, subscribeNoticeTimeout } from '../services/noticeTimeoutStore'

export function useNoticeTimeoutSeconds(): NoticeTimeoutSeconds {
  const seconds = useSyncExternalStore(subscribeNoticeTimeout, noticeTimeoutSeconds)
  useEffect(() => { void loadNoticeTimeout() }, [])
  return seconds
}
