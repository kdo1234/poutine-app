import Foundation
import Testing
@testable import PoutineWatchCore

@Test func complicationAndIntentLinksRoundTrip() {
  #expect(WatchCaptureDeepLink.action(for: WatchCaptureDeepLink.record) == .record)
  #expect(WatchCaptureDeepLink.action(for: WatchCaptureDeepLink.type) == .type)
  #expect(WatchCaptureDeepLink.record.scheme == WatchCaptureDeepLink.scheme)
  #expect(WatchCaptureDeepLink.action(for: URL(fileURLWithPath: "/tmp/x")) == nil)
  #expect(WatchCaptureDeepLink.action(for: WatchCaptureDeepLink.url(for: .record)) == .record)
}
