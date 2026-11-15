import { useEffect, useRef } from 'react'
import { isMobileBuild } from './deviceClass'
import { handlePoutineNavigationUrl, type PoutineNavigationHandlerDeps } from './poutineNavigationHandler'
import { logRuntimeError } from '../services/logger'

export type UseIosNavigationLinksDeps = PoutineNavigationHandlerDeps

/**
 * Wires poutine:// navigation links (App Shortcuts like Today's Tasks /
 * Urgent Tasks; see docs/mobile-ios-architecture.md) to the workspace's
 * existing open-list/open-object actions. Dynamically imports the iOS
 * bridge so it stays out of the desktop startup bundle (npm run
 * test:perf) — on desktop this subscribes to a bridge that never
 * receives a poutine:// deep link, so it is a harmless no-op.
 */
export function useIosNavigationLinks(deps: PoutineNavigationHandlerDeps) {
  const openVaultGeneration = useRef(0)
  const openVaultReport = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => {
    if (!isMobileBuild()) return
    let unsubscribe: (() => void) | undefined
    let cancelled = false
    import('../platform/iosNativeBridge').then((bridge) => {
      if (cancelled) return
      unsubscribe = bridge.subscribePoutineNavigation((url) => {
        try {
          handlePoutineNavigationUrl(url, deps)
        } catch (error) {
          logRuntimeError('ios_navigation.handle_failed', error, { url })
          deps.showMessage("Poutine couldn't open that link.")
        }
      })
    }).catch((error) => {
      logRuntimeError('ios_navigation.bridge_import_failed', error)
    })
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [deps])
  // The window's open vault, for native's window choice: a link naming a vault opens in a
  // window showing it (ScenePresentationTarget), not in one that would refuse it.
  const { vaultId } = deps
  useEffect(() => {
    if (!isMobileBuild()) return
    // A newer vault, or an unmount, must not be overwritten by a report that started earlier.
    const generation = openVaultGeneration.current + 1
    openVaultGeneration.current = generation
    const previous = openVaultReport.current
    openVaultReport.current = (async () => {
      await previous
      if (openVaultGeneration.current !== generation) return
      try {
        const { PoutineCapture } = await import('../platform/nativeQuickCapture')
        if (openVaultGeneration.current !== generation) return
        await PoutineCapture.setOpenVault({ vaultId })
      } catch (error: unknown) {
        logRuntimeError('ios_navigation.open_vault_report_failed', error)
      }
    })()
    return () => { openVaultGeneration.current += 1 }
  }, [vaultId])
}
