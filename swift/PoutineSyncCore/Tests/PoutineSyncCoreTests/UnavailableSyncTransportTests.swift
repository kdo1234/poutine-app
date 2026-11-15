import Foundation
import Testing
@testable import PoutineSyncCore

@Suite struct UnavailableSyncTransportSuite {
  private let device = PairedDevice(id: "peer", name: "Peer", publicKey: Data([1, 2, 3]))
  private let transport = UnavailableSyncTransport()

  @Test func everyExchangeThrowsUnavailable() async {
    let heads = SyncHeadSummary(repoId: "r", deviceId: "d", heads: [:])
    await #expect(throws: SyncProtocolError.unavailable) { _ = try await transport.exchangeHeads(heads, with: device) }
    let plan = SyncBundlePlan(branch: "main", headCommit: "h", commits: [])
    await #expect(throws: SyncProtocolError.unavailable) { _ = try await transport.receiveBundle(for: plan, from: device) }
    await #expect(throws: SyncProtocolError.unavailable) {
      try await transport.sendBundle(URL(fileURLWithPath: "/tmp/none"), plan: plan, to: device)
    }
  }

  @Test func keepsItsReasonAndTheSharedBundleCap() {
    #expect(transport.reason == "Bluetooth sync is unavailable on this platform.")
    #expect(transport.maxBundleBytes == SyncBundleLimits.maxBundleBytes)
  }
}
