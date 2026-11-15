/**
 * How long a timed notice stays (`appNoticeTimesOut`), read from the device-local app settings and
 * shared by every screen: the Settings choice takes effect at once for the tray, and a change
 * another window makes arrives through the settings broadcast.
 */
import type { NoticeTimeoutSeconds } from '../domain/appNotices'
import { settingStore } from './settingStore'

const store = settingStore('noticeTimeoutSeconds')

export function noticeTimeoutSeconds(): NoticeTimeoutSeconds { return store.get() }
export function subscribeNoticeTimeout(listener: () => void): () => void { return store.subscribe(listener) }
export function loadNoticeTimeout(): Promise<void> { return store.load() }
export function resetNoticeTimeoutStoreForTests(): void { store.resetForTests() }
