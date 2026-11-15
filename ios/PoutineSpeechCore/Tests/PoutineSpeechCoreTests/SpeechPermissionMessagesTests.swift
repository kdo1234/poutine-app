import Testing
@testable import PoutineSpeechCore

// Permission errors name the missing permission and point at Settings; the
// error code lets JS offer an "Open Settings" action.

@Test func microphoneDenialNamesTheMicrophone() {
  #expect(SpeechPermissionMessages.microphoneDenied.contains("Microphone"))
  #expect(SpeechPermissionMessages.microphoneDenied.contains("Settings"))
  #expect(SpeechPermissionMessages.microphoneCode == "permission-microphone")
}

@Test func speechDenialNamesSpeechRecognition() {
  #expect(SpeechPermissionMessages.speechDenied.contains("Speech Recognition"))
  #expect(SpeechPermissionMessages.speechDenied.contains("Settings"))
  #expect(SpeechPermissionMessages.speechCode == "permission-speech")
}

@Test func missingPermissionIsReportedByName() {
  #expect(SpeechPermissionMessages.missing(microphone: false, speech: true, speechRequired: true) == .microphone)
  #expect(SpeechPermissionMessages.missing(microphone: true, speech: false, speechRequired: true) == .speech)
  #expect(SpeechPermissionMessages.missing(microphone: true, speech: false, speechRequired: false) == nil)
  #expect(SpeechPermissionMessages.missing(microphone: false, speech: false, speechRequired: true) == .microphone)
}
