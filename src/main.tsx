// First: window.poutine is the preload bridge with IPC rejections decoded (R14).
import './platform/ipcBridgeInstall'
import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { isMobileBuild, registerDeviceClassReader, setDeviceClass } from './app/deviceClass'
import { escapeKeyName } from './app/keyboardMatch'
import { initPlatformApi, platformApi } from './platform/platformApi'
import { registerPlatformSpeechEngines } from './services/engines/speechEngines'
import { withDesktopSpeech } from './platform/desktopSpeech'
import { diagnosticUserAgent, installRuntimeDiagnosticHandlers, recordRuntimeDiagnostic } from './services/runtimeDiagnostics'
import { logRuntimeError } from './services/logger'
import { preloadCommonWorkspacePanels } from './components/lazyPanels'
import { preloadCommonObjectPanels } from './components/lazyObjectPanels'
import { MarkdownBodyEditor } from './components/lazyEditors'
import { preloadChatChrome } from "./components/lazyChatChromePreload";
import { preloadShellOverlays } from './components/lazyOverlays'
import { preloadFieldInputs } from './components/lazyFieldInputs'
import { preloadListViews } from './components/lazyListViews'
import { preloadAssistantChatAdapter } from './app/useAssistantChat'
import { retainHostPowerBridge } from './app/hostPowerBridge'
import { enableOllamaResidencyGuard } from './services/ollamaResidency'
import { registerLlmEngine } from './services/engines/engineRegistry'
import { createOllamaLlmEngine } from './services/engines/ollamaLlmEngine'
import { applyDocumentTheme, currentSystemTheme } from './components/useTheme'
import { invariantMonitorsRequested } from './platform/invariantProbe'
import { startNetworkReachabilityFeed } from './platform/networkReachabilityFeed'
import { parseCaptureWindowHash, type CaptureWindowParams } from './platform/captureWindowHash'

/** Warm the everyday panel chunks after first paint so opening them does not flash a loader. */
function preloadPanelChunksWhenIdle() {
  const preload = () => {
    preloadCommonObjectPanels()
    // The note panel's editor is its own chunk: without this the first note opened waits for it (PERF-1).
    // best-effort: the editor still loads on first open
    void MarkdownBodyEditor.preload().catch(() => undefined)
    // best-effort: field inputs still load on first open
    void preloadFieldInputs().catch(() => undefined)
    // best-effort: list views still load on first open
    void preloadListViews().catch(() => undefined)
    preloadCommonWorkspacePanels()
    // best-effort: chat chrome still loads on first open
    void preloadChatChrome().catch(() => undefined)
    // best-effort: shell overlays still load on first open
    void preloadShellOverlays().catch(() => undefined)
    // best-effort: the assistant chat adapter still loads on first open
    void preloadAssistantChatAdapter().catch(() => undefined)
  }
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(preload, { timeout: 5_000 })
  else window.setTimeout(preload, 2_000)
}

/**
 * Dev/test runs start the invariant monitors (a lazy chunk, docs/testing-strategy.md
 * "Invariant monitors") before React mounts, so they see the whole boot; production
 * renders at once.
 */
function renderApp() {
  if (!invariantMonitorsRequested()) {
    mountApp()
    return
  }
  import('./app/devInvariants')
    .then(({ startInvariantMonitors }) => { startInvariantMonitors() })
    .catch((err) => { logRuntimeError('invariants.start_failed', err) })
    .finally(mountApp)
}

function renderIntoRoot(node: ReactNode) {
  const root = document.getElementById('root')
  if (!root) throw new Error('The page has no #root element.')
  createRoot(root).render(<StrictMode>{node}</StrictMode>)
}

function mountApp() {
  // SM4: the first paint already has the theme (main set nativeTheme.themeSource from the setting).
  applyDocumentTheme(currentSystemTheme())
  installRuntimeDiagnosticHandlers()
  // D2: the one OS reachability signal, after initPlatformApi so iOS takes the native path monitor.
  startNetworkReachabilityFeed()
  recordRuntimeDiagnostic({
    category: 'app',
    event: 'render_start',
    details: { mobileBuild: isMobileBuild(), userAgent: diagnosticUserAgent() },
  })
  renderIntoRoot(<App />)
  preloadPanelChunksWhenIdle()
}

// Before the first platformApi read; deviceClass.ts no longer registers itself at import.
registerDeviceClassReader()

/** The docked Mac capture window (electron/captureWindow.ts) shows the camera, not the workspace: no vault, no engines. */
async function mountCaptureWindow(params: CaptureWindowParams, bridge: NonNullable<typeof window.poutine>) {
  try {
    applyDocumentTheme(currentSystemTheme())
    const { finishCapture, cancelCapture, dockCaptureWindow } = bridge
    if (!finishCapture || !cancelCapture || !dockCaptureWindow) throw new Error('The capture window needs the desktop bridge.')
    const { correctDocumentImage } = bridge
    const [{ CameraCaptureWindow }] = await Promise.all([import('./components/CameraCaptureWindow'), import('./App.css')])
    renderIntoRoot(<CameraCaptureWindow params={params} platform={{ finishCapture, cancelCapture, dockCaptureWindow, correctDocumentImage }} />)
  } catch (err) {
    logRuntimeError('capture_window.mount_failed', err)
  }
}

const captureWindowParams = isMobileBuild() ? null : parseCaptureWindowHash(window.location.hash)
if (captureWindowParams && window.poutine) {
  void mountCaptureWindow(captureWindowParams, window.poutine)
} else if (isMobileBuild()) {
  // Await the dynamic import so initPlatformApi is called before React mounts.
  // This ensures loadAppSettings() in App.tsx sees a non-null platformApi()
  // and can call readAppSettings() → bootstrapMobileVault() via the cached promise.
  import('./platform/capacitorPlatformApi').then(async ({ CapacitorPlatformApi, PoutineFoundationModels, bootstrapMobileVault, getMobileDeviceKind, loadMobileSystemLocale }) => {
    initPlatformApi(new CapacitorPlatformApi())
    registerPlatformSpeechEngines(platformApi())
    // Key commands and deep links listen from the first moment, whatever the vault boot does:
    // the page takes the links native queued for this window (a cold launch's included), and a
    // failed boot still leaves them working.
    void (async () => {
      try {
        const [bridge, { PoutineCapture }, { poutineCommandDefinitions }] = await Promise.all([
          import('./platform/iosNativeBridge'),
          import('./platform/nativeQuickCapture'),
          import('./app/commandDefinitions'),
        ])
        return await bridge.initIOSNativeBridge(() => PoutineCapture.takeDeepLinks(), { escapeKey: escapeKeyName, commands: poutineCommandDefinitions })
      } catch (err) {
        logRuntimeError('mobile.native_bridge_failed', err)
      }
    })()
    // Bootstrap and device detection run in parallel without blocking render.
    // The device class settles as soon as native answers — independent of the
    // vault bootstrap — because the per-device model default waits on it.
    const deviceKind = getMobileDeviceKind()
    void (async () => {
      let value
      try {
        value = await deviceKind
      } catch (err) {
        logRuntimeError('mobile.device_kind_failed', err)
        return
      }
      return setDeviceClass(value)
    })()
    Promise.all([bootstrapMobileVault(), deviceKind])
      .catch((err) => { logRuntimeError('mobile.bootstrap_failed', err) })
    // Mobile: the "apple-fm" and "mlx-swift" LlmEngines (E3) — Settings →
    // On-device models reads their availability from the registry.
    import('./services/engines/appleFoundationModelsLlmEngine')
      .then(({ createAppleFoundationModelsLlmEngine }) => registerLlmEngine(createAppleFoundationModelsLlmEngine(PoutineFoundationModels)))
      .catch((err) => { logRuntimeError('mobile.apple_fm_engine_registration_failed', err) })
    import('./services/engines/mlxLlmEngine')
      .then(({ createMlxLlmEngine }) => registerLlmEngine(createMlxLlmEngine()))
      .catch((err) => { logRuntimeError('mobile.mlx_engine_registration_failed', err) })
    // D4: the first render's dates already follow the device's hour cycle and week start.
    await loadMobileSystemLocale().catch((err: unknown) => { logRuntimeError('mobile.system_locale_failed', err) })
    renderApp()
  }).catch((err) => {
    logRuntimeError('mobile.init_failed', err)
    renderApp()
  })
} else {
  if (window.poutine) {
    // macOS: Apple Speech streams to the long-running speech helper (E2).
    initPlatformApi(withDesktopSpeech(window.poutine))
    registerPlatformSpeechEngines(platformApi())
    // Desktop: keep one chat model resident in the local Ollama.
    enableOllamaResidencyGuard()
    retainHostPowerBridge()
    // Desktop: the "ollama" LlmEngine (E3) — Settings → On-device models
    // reads its availability from the registry instead of guessing.
    registerLlmEngine(createOllamaLlmEngine())
    // macOS 26: the "apple-fm" LlmEngine (E3) over the long-running speech
    // helper; the helper reports whether this Mac's system model is available.
    const appleFoundationModels = window.poutine.appleFoundationModels
    if (appleFoundationModels) {
      import('./services/engines/appleFoundationModelsLlmEngine')
        .then(({ createAppleFoundationModelsLlmEngine }) => registerLlmEngine(createAppleFoundationModelsLlmEngine(appleFoundationModels)))
        .catch((err) => { logRuntimeError('desktop.apple_fm_engine_registration_failed', err) })
    }
  }
  renderApp()
}
