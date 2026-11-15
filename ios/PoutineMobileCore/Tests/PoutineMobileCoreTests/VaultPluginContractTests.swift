import Testing
@testable import PoutineMobileCore

@Test func vaultFileMethodsUseTheWriteQueueExceptTheRuntimeLog() {
  #expect(VaultPluginWrites.route(method: "writeFile", relativePath: "note/a.md") == .queue(.write))
  #expect(VaultPluginWrites.route(method: "writeBinaryFile", relativePath: "note/a.md") == .queue(.writeBinary))
  #expect(VaultPluginWrites.route(method: "appendFile", relativePath: "note/a.md") == .queue(.append))
  #expect(VaultPluginWrites.route(method: "appendFile", relativePath: ".poutine/diagnostics/runtime-debug.jsonl") == .runtimeAppend)
  #expect(VaultPluginWrites.route(method: "deleteFile", relativePath: "note/a.md") == .queue(.delete))
  #expect(VaultPluginWrites.route(method: "moveFile", relativePath: "note/a.md") == .queue(.move))
  #expect(VaultPluginWrites.route(method: "readFile", relativePath: "note/a.md") == nil)
  #expect(VaultPluginWrites.webViewSource == .localNative)
  #expect(VaultPluginWrites.interruptedRestoreReason == .restore)
}

@Test func vaultPluginEventsAreTheWebViewNames() {
  #expect(VaultPluginEvents.filesChanged == "vaultFilesChanged")
  #expect(VaultPluginEvents.indexChanged == "indexChanged")
  #expect(VaultPluginEvents.filesChanged != "vaultChanged")
  #expect(VaultPluginEvents.indexChanged != "vaultIndexChanged")
  #expect(!VaultPluginEvents.filesChanged.contains("mobile_window"))
}

@Test func mobileWindowIdKeepsTheSceneAndMarksIos() {
  #expect(MobileWindowId.fromSceneId("ABC-1") == "ios_ABC-1")
  #expect(MobileWindowId.fromSceneId("a b/c") == "ios_a_b_c")
  #expect(MobileWindowId.fromSceneId("___") == "ios_scene_unknown")
  #expect(MobileWindowId.platform == "ios")
}
