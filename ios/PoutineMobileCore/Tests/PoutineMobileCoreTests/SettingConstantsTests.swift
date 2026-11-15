import Foundation
import Testing
@testable import PoutineMobileCore

@Suite struct SettingConstantsTests {
  @Test func theFileAndKeysAreTheOnesTheWebLayerWrites() {
    #expect(SettingFile.appSettingsRelativePath == "settings/app-settings.json")
    #expect(SettingKey.autoLanSyncEnabled == "autoLanSyncEnabled")
    #expect(SettingKey.ipadPowerDim == "ipadPowerDim")
  }

  @Test func theDefaultsAreTheTables() {
    #expect(SettingDefault.autoLanSyncEnabled == true)
    #expect(SettingDefault.IpadPowerDim.enabled == false)
    #expect(SettingDefault.IpadPowerDim.pauseWhileDrawingOrRecording == true)
  }

  @Test func lanAutoSyncSettingReadsThroughTheConstants() {
    #expect(LanAutoSyncSetting.key == SettingKey.autoLanSyncEnabled)
    #expect(LanAutoSyncSetting.relativePath == SettingFile.appSettingsRelativePath)
  }
}
