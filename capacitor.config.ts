import type { CapacitorConfig } from '@capacitor/cli'
import { networkInterfaces } from 'node:os'

function localNetworkHost() {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address
    }
  }
  return '127.0.0.1'
}

const liveServerUrl = process.env.POUTINE_CAP_LIVE === '1'
  ? process.env.POUTINE_CAP_SERVER_URL || `http://${localNetworkHost()}:5173`
  : ''

const config: CapacitorConfig = {
  appId: 'app.poutine.mobile',
  appName: 'Poutine',
  webDir: 'dist/mobile',
  ...(liveServerUrl ? { server: { url: liveServerUrl, cleartext: true } } : {}),
  // No Capacitor bridge logging, in any build: CAPLog prints each plugin call's
  // "TO JS" result, which includes the LAN pairing code and URI (SEC-5).
  // scripts/patch-ios-config.mjs re-applies it after every `cap sync`.
  loggingBehavior: 'none',
  ios: {
    scheme: 'App',
    loggingBehavior: 'none',
    minVersion: '26.5',
    path: 'ios/App',
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 0,
    },
    Keyboard: {
      // Prevent WKWebView from resizing when keyboard appears.
      // We manage the offset ourselves via --keyboard-height CSS variable.
      resize: 'none',
      resizeOnFullScreen: true,
    },
  },
  // Required: lists Swift plugin class names so Capacitor's JS bridge injects
  // them into PluginHeaders. Without this, registerPlugin() calls fall through
  // to an empty stub and native Swift never receives the calls. A copy of
  // scripts/lib/iosPluginClasses.mjs (the canonical list, which
  // scripts/patch-ios-config.mjs writes after every `cap sync`; the Capacitor
  // CLI can't import that .mjs): iosPluginClasses.test.mjs keeps them equal.
  packageClassList: [
    'PoutineVaultPlugin',
    'PoutineGitPlugin',
    'PoutineLanSyncPlugin',
    'PoutineSecurityPlugin',
    'PoutineSyncPlugin',
    'PoutinePaperEditorPlugin',
    'PoutineMLXPlugin',
    'PoutineSpeechPlugin',
    'PoutineNotifyPlugin',
    'PoutineSharePlugin',
    'PoutineImagePlugin',
    'PoutineNavBarPlugin',
    'PoutineDialogPlugin',
    'PoutineDiagnosticsPlugin',
    'PoutinePowerDimPlugin',
    'PoutinePeopleDirectoryPlugin',
    'PoutineCapturePlugin',
    'PoutineListeningPlayerPlugin',
    'PoutineFoundationModelsPlugin',
    'PoutineTextSizePlugin',
    'PoutineProviderPlugin',
    'KeyboardPlugin',
  ],
}

export default config
