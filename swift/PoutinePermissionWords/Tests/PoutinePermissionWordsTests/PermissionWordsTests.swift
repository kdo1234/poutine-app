import Testing
@testable import PoutinePermissionWords

/// The same sentences src/domain/permissions.test.ts pins for the renderer.
@Test func iosWordsAreTheRenderersWords() {
  #expect(PermissionWords.deniedMessage(.microphone) == "Microphone access is off for Poutine. Turn on Microphone for Poutine in Settings to record.")
  #expect(PermissionWords.deniedMessage(.speech) == "Speech Recognition access is off for Poutine. Turn on Speech Recognition for Poutine in Settings to transcribe.")
  #expect(PermissionWords.deniedMessage(.localNetwork) == "Local Network access is off for Poutine. Turn on Local Network for Poutine in Settings to sync with your devices on Wi-Fi.")
}

@Test func macWordsNameTheSystemSettingsPane() {
  #expect(PermissionWords.deniedMessage(.camera, platform: .mac) == "Camera access is off for Poutine. Turn on Camera for Poutine in System Settings › Privacy & Security › Camera.")
}

@Test func codesAreTheKindsPermissionCode() {
  #expect(PermissionWords.Kind.localNetwork.code == "permission-local-network")
  #expect(PermissionWords.Kind.allCases.map(\.code).allSatisfy { $0.hasPrefix("permission-") })
}

@Test func captureMicrophoneWordsAreTheOwnersWordsThenTheTypingHint() {
  #expect(PermissionWords.captureMicrophoneDenied == "Microphone access is off for Poutine. Turn on Microphone for Poutine in Settings to record. Or type your capture instead.")
}

@Test func captureOutOfSpaceWordsAreTheOwnersWords() {
  #expect(PermissionWords.captureOutOfSpace.hasPrefix("Your iPhone is out of storage"))
  #expect(PermissionWords.captureTypeInstead == "Or type your capture instead.")
}
