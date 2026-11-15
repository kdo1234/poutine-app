/**
 * The Capacitor plugin classes the iOS app registers (`capacitor.config.json` `packageClassList`,
 * written by scripts/patch-ios-config.mjs after every `cap sync`). Capacitor CLI only scans npm
 * packages; the local SPM package PoutinePlugins isn't discovered, and with autoRegisterPlugins
 * a class missing here makes `registerPluginType()` a no-op: the plugin never reaches Swift and
 * `Capacitor.isPluginAvailable()` is false in the web view (the Learn listening player then fell
 * back to the WebView's own audio, which stops when the phone locks).
 */
export const capacitorPackageClassList = [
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
  // Auto-discovered npm Capacitor plugin; must stay listed so its JS bridge
  // (keyboardWillShow/Hide events used for safe-area keyboard insets) is injected.
  'KeyboardPlugin',
]
