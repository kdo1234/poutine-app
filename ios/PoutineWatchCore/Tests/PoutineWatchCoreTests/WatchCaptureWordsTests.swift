import PoutinePermissionWords
import Testing
@testable import PoutineWatchCore

@Test func watchMicrophoneDeniedReadsTheSharedPermissionWords() {
  #expect(WatchCaptureWords.microphoneDenied == PermissionWords.captureMicrophoneDenied)
}
