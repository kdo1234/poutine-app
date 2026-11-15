import Foundation
import Testing
import PoutineSyncTestSupport
import PoutineSyncCore
@testable import PoutineLanApple

@Suite struct LanTransportEndpointSuite {
  private func makeTransport() -> LanTcpSyncTransport {
    LanTcpSyncTransport(
      bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString),
      nonceStore: lanTestNonceStore(),
      localRepoId: "repo",
      localDeviceId: "local",
      pairedPeerProvider: { _ in nil },
      writeLock: NoopRepoWriteLock(),
      signingPrivateKeyProvider: { P256.Signing.PrivateKey() },
      keyAgreementPrivateKeyProvider: { P256.KeyAgreement.PrivateKey() }
    )
  }

  @Test func resolvedPeerIdsTracksAndPrunesEndpoints() {
    let transport = makeTransport()
    transport.setEndpoint(host: "127.0.0.1", port: 1234, for: "A")
    transport.setEndpoint(host: "127.0.0.1", port: 1235, for: "B")
    // serial queue: resolvedPeerIds (queue.sync) runs after the setEndpoint (queue.async).
    #expect(transport.resolvedPeerIds() == ["A", "B"])

    // A peer that leaves is pruned, so background sync stops treating it as reachable
    // (the bug: resolvedPeerIds used to return every peer ever seen).
    transport.removeEndpoint(for: "A")
    #expect(transport.resolvedPeerIds() == ["B"])
  }
}
