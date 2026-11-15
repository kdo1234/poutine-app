import { useEffect } from 'react'
import { mainNoticeInput } from '../domain/appNotices'
import { parseNoticeEvent } from '../platform/noticeChannel'
import { platformMethod } from '../platform/platformApi'
import { publishAppNotice, resolveAppNotice, showVaultReadErrors } from './appNoticeStore'

/**
 * Main's notice channel (`app:notice`): a validated event raises or resolves the notice with its key.
 * An event that is not exactly a `NoticeEvent` with a known code is dropped (SEC-1).
 */
export function useMainNotices() {
  useEffect(
    () =>
      platformMethod('onNotice')?.((raw: unknown) => {
        const event = parseNoticeEvent(raw)
        if (!event) return
        // A sweep (a read of every file): clears every read-error notice of the vault, whoever raised it.
        if (event.op === 'resolve' && event.code === 'vault-read-failed' && event.subject?.root && !event.subject.path) showVaultReadErrors(event.subject.root, null, [])
        else if (event.op === 'resolve') resolveAppNotice(event.key)
        else publishAppNotice(mainNoticeInput(event, { canRevealFile: Boolean(platformMethod('revealVaultFile')) }))
      }),
    [],
  )
}
