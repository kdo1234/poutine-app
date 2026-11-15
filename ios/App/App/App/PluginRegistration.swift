import Foundation
import PoutinePlugins

// Referencing the plugin types forces the linker to include them
// in the app binary so Capacitor's ObjC runtime scan can find them.
// Same classes, same order as scripts/lib/iosPluginClasses.mjs (iosPluginClasses.test.mjs).
let _poutinePluginClasses: [AnyClass] = [
  PoutineVaultPlugin.self,
  PoutineGitPlugin.self,
  PoutineLanSyncPlugin.self,
  PoutineSecurityPlugin.self,
  PoutineSyncPlugin.self,
  PoutinePaperEditorPlugin.self,
  PoutineMLXPlugin.self,
  PoutineSpeechPlugin.self,
  PoutineNotifyPlugin.self,
  PoutineSharePlugin.self,
  PoutineImagePlugin.self,
  PoutineNavBarPlugin.self,
  PoutineDialogPlugin.self,
  PoutineDiagnosticsPlugin.self,
  PoutinePowerDimPlugin.self,
  PoutinePeopleDirectoryPlugin.self,
  PoutineCapturePlugin.self,
  PoutineListeningPlayerPlugin.self,
  PoutineFoundationModelsPlugin.self,
  PoutineTextSizePlugin.self,
  PoutineProviderPlugin.self,
]
