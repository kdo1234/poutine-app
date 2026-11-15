import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { Plus } from 'lucide-react'
import { quickCaptureAvailable } from '../../app/platformPolicy'
import { currentMobileKeyboardState, subscribeMobileKeyboardInsets } from '../../platform/mobileKeyboardInsets'
import { subscribePoutineDeepLink } from '../../platform/poutineDeepLinkListeners'
import { ActionIconButton } from '../ActionIconButton'
import { preloadableLazy } from '../preloadableLazy'
import { AppShellLayer } from '../overlayPortal'
import { decodeJsonOrThrow, isArrayOf, isOptional, isShape, isString } from '../../domain/jsonDecode'

type CaptureContext = [Array<{ root: string; name: string; currentUserId?: string }>, string | undefined]

const isCaptureContext = (value: unknown): value is CaptureContext =>
  Array.isArray(value) && isArrayOf(isShape<{ root: string; name: string; currentUserId?: string }>({ root: isString, name: isString, currentUserId: isOptional(isString) }))(value[0]) && isOptional(isString)(value[1])

import '../../styles/quick-capture.css'

const QuickCaptureSheet = preloadableLazy('QuickCaptureSheet', async () => (await import('./QuickCaptureSheet')).default)
// @capacitor/core stays out of the entry chunk (tests/perf/bundleBudget.perf.test.ts).
// Never resolve a promise WITH the plugin: Capacitor's proxy answers `then` with a
// native method, so the promise would call "PoutineCapture.then()" and never settle.
const withCapturePlugin = async <T,>(fn: (plugin: typeof import('../../platform/nativeQuickCapture').PoutineCapture) => Promise<T>) =>
  fn((await import('../../platform/nativeQuickCapture')).PoutineCapture)

type QuickCaptureVault = { name: string; path: string; primary: boolean }

type QuickCaptureLauncherProps = {
  /** This window's vaults; native merges every window's (one context owner per process, APP-5). */
  vaults: readonly QuickCaptureVault[]
  /** The primary vault's current user: a native capture saved there resolves "@me" to them. */
  currentUserId?: string
}

/** Deep links (Shortcuts, widgets, the native composer) that open the sheet. */
const openSheetLinks = ['poutine://capture/pending', 'poutine://capture/open']

function keyboardVisible() {
  return currentMobileKeyboardState().visible
}

/**
 * The always-available quick-capture button (Q1) on every iPhone/iPad
 * screen — see docs/ui-component-strategy.md "QuickCaptureLauncher". Tiny in
 * the startup chunk: the sheet is lazy but warmed after first paint so a tap
 * renders it synchronously and its text field gets the keyboard within the
 * tap gesture (press → typing ready well inside the 1 s budget).
 */
export function QuickCaptureLauncher({ vaults, currentUserId }: QuickCaptureLauncherProps) {
  const available = useMemo(() => quickCaptureAvailable(), [])
  const [open, setOpen] = useState(false)
  const [warm, setWarm] = useState(false)
  const keyboardUp = useSyncExternalStore(subscribeMobileKeyboardInsets, keyboardVisible, () => false)

  const vaultOptions = useMemo(() => vaults.map((vault) => ({ root: vault.path, name: vault.name, ...(vault.primary && currentUserId ? { currentUserId } : {}) })), [currentUserId, vaults])
  const lastUsedVaultRoot = vaults.find((vault) => vault.primary)?.path
  const contextKey = JSON.stringify([vaultOptions, lastUsedVaultRoot])
  const captureContextGeneration = useRef(0)
  const captureContextReport = useRef<Promise<unknown>>(Promise.resolve())

  useEffect(() => {
    if (!available) return
    const generation = captureContextGeneration.current + 1
    captureContextGeneration.current = generation
    const context = decodeJsonOrThrow(contextKey, isCaptureContext)
    const reportedVaults = context[0]
    const reportedRoot = context[1]
    const previous = captureContextReport.current
    // One report at a time. A list replaced before its report starts is not sent.
    captureContextReport.current = (async () => {
      await previous
      if (captureContextGeneration.current !== generation) return
      try {
        await withCapturePlugin((plugin) => plugin.setCaptureContext({
          vaults: reportedVaults,
          ...(reportedRoot ? { lastUsedVaultRoot: reportedRoot } : {}),
        }))
      } catch {
        // best-effort: the share sheet keeps the vault list it already has when the context cannot be set
      }
    })()
    return () => { captureContextGeneration.current += 1 }
  }, [available, contextKey])

  useEffect(() => {
    if (!available) return
    const timer = window.setTimeout(() => setWarm(true), 1_500)
    const unsubscribe = subscribePoutineDeepLink((url) => {
      if (openSheetLinks.some((link) => url.startsWith(link))) setOpen(true)
    })
    return () => {
      window.clearTimeout(timer)
      unsubscribe()
    }
  }, [available])

  if (!available) return null

  const openSheet = () => {
    // Synchronous so the sheet's autofocused field is focused inside the tap (iOS shows the keyboard).
    flushSync(() => setOpen(true))
  }

  return (
    <>
      {!open && !keyboardUp ? (
        // Inside .app-shell (like CenteredPopup): the theme and density tokens are scoped to it.
        <AppShellLayer>
          <div className="quick-capture-launcher">
            <ActionIconButton label="Quick capture" variant="toolbar" className="quick-capture-fab" onClick={openSheet}>
              <Plus aria-hidden="true" />
            </ActionIconButton>
          </div>
        </AppShellLayer>
      ) : null}
      <Suspense fallback={null}>
        {open ? (
          <QuickCaptureSheet key="open" open vaults={vaultOptions} onClose={() => setOpen(false)} />
        ) : warm ? (
          <QuickCaptureSheet key="warm" open={false} vaults={vaultOptions} onClose={() => undefined} />
        ) : null}
      </Suspense>
    </>
  )
}
