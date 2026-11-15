import Foundation
@testable import PoutineLanApple
@testable import PoutineSyncCore
import Testing

private func manifest(bundleId: String = UUID().uuidString, byteLength: Int = 10, chunkCount: Int = 2, chunkPayloads: [Data] = []) -> BundleManifest {
  BundleManifest(bundleId: bundleId, repoId: "r", fromDeviceId: "d", branch: "main", baseCommit: nil, headCommit: "h",
                 byteLength: byteLength, chunkCount: chunkCount, sha256: "", chunkSha256s: chunkPayloads.map(BundleChunk.sha256Hex))
}

@Test func lanManifestBundleIdMustBeAUuid() throws {
  // The id names the staged bundle file: a peer must not be able to steer it into a path.
  for bad in ["../../.git/hooks/pre-commit", "a/b", "", "not-a-uuid"] {
    #expect(throws: SyncProtocolError.self, "\(bad)") {
      try LanTcpSyncTransport.validateManifestBounds(manifest(bundleId: bad), maxBundleBytes: 1024)
    }
  }
  try LanTcpSyncTransport.validateManifestBounds(manifest(), maxBundleBytes: 1024)
}

@Test func lanManifestChunkCountAndSizeAreBounded() throws {
  #expect(throws: SyncProtocolError.self) { try LanTcpSyncTransport.validateManifestBounds(manifest(byteLength: 2048), maxBundleBytes: 1024) }
  #expect(throws: SyncProtocolError.self) { try LanTcpSyncTransport.validateManifestBounds(manifest(byteLength: -1), maxBundleBytes: 1024) }
  #expect(throws: SyncProtocolError.self) { try LanTcpSyncTransport.validateManifestBounds(manifest(byteLength: 10, chunkCount: 11), maxBundleBytes: 1024) }
  #expect(throws: SyncProtocolError.self) { try LanTcpSyncTransport.validateManifestBounds(manifest(byteLength: 10, chunkCount: 0), maxBundleBytes: 1024) }
  #expect(throws: SyncProtocolError.self) { try LanTcpSyncTransport.validateManifestBounds(manifest(byteLength: 10, chunkCount: Int.max), maxBundleBytes: 1024) }
  try LanTcpSyncTransport.validateManifestBounds(manifest(byteLength: 0, chunkCount: 1), maxBundleBytes: 1024)
  try LanTcpSyncTransport.validateManifestBounds(manifest(byteLength: 10, chunkCount: 10), maxBundleBytes: 1024)
}

@Test func lanChunkAccumulationNeverExceedsTheDeclaredBytes() throws {
  // Both chunks are the ones the manifest signed, so only the byte budget refuses the second.
  let declared = manifest(byteLength: 10, chunkCount: 2, chunkPayloads: [Data(count: 6), Data(count: 1_000_000)])
  var chunks: [BundleChunk] = []
  var received = 0
  try LanTcpSyncTransport.acceptChunk(BundleChunk(bundleId: declared.bundleId, chunkIndex: 0, totalChunks: 2, payload: Data(count: 6)),
                                      manifest: declared, into: &chunks, receivedBytes: &received)
  // A second chunk that would overrun the declared byteLength is refused before it is kept.
  #expect(throws: SyncProtocolError.self) {
    try LanTcpSyncTransport.acceptChunk(BundleChunk(bundleId: declared.bundleId, chunkIndex: 1, totalChunks: 2, payload: Data(count: 1_000_000)),
                                        manifest: declared, into: &chunks, receivedBytes: &received)
  }
  #expect(chunks.count == 1)
  // A chunk of another bundle is refused.
  var other: [BundleChunk] = []
  var otherReceived = 0
  #expect(throws: SyncProtocolError.self) {
    try LanTcpSyncTransport.acceptChunk(BundleChunk(bundleId: UUID().uuidString, chunkIndex: 0, totalChunks: 2, payload: Data(count: 1)),
                                        manifest: declared, into: &other, receivedBytes: &otherReceived)
  }
}

@Test func unpairNoticeKindIsWrittenCorrectlyAndTheDamagedSpellingIsRefused() throws {
  // A broad "AI" -> "Model" replace turned UNPAIR_NOTICE into UNPModelR_NOTICE; PROD-2: no alias.
  #expect(String(data: try JSONEncoder().encode(BluetoothSyncMessageKind.unpairNotice), encoding: .utf8) == "\"UNPAIR_NOTICE\"")
  #expect(try JSONDecoder().decode(BluetoothSyncMessageKind.self, from: Data("\"UNPAIR_NOTICE\"".utf8)) == .unpairNotice)
  for raw in ["\"UNPModelR_NOTICE\"", "\"NOPE\""] {
    #expect(throws: DecodingError.self) { try JSONDecoder().decode(BluetoothSyncMessageKind.self, from: Data(raw.utf8)) }
  }
  // No other kind carries the damaged "Model" spelling.
  #expect(BluetoothSyncMessageKind.allCases.allSatisfy { !$0.rawValue.contains("Model") })
}

@Test func lanPreAuthLimiterCapsConnectionsPerAddressAndFreesOnAuthentication() {
  var limiter = LanPreAuthLimiter()
  let connections = (0..<5).map { _ in NSObject() }
  var accepted: [Bool] = []
  for connection in connections.prefix(LanPreAuthLimiter.maxPerHost) {
    accepted.append(limiter.acquire(ObjectIdentifier(connection), host: "192.168.1.9"))
  }
  let fifthFromSameAddress = limiter.acquire(ObjectIdentifier(connections[4]), host: "192.168.1.9")
  let fifthFromOtherAddress = limiter.acquire(ObjectIdentifier(connections[4]), host: "192.168.1.10")
  limiter.release(ObjectIdentifier(connections[0]))
  let afterOneAuthenticated = limiter.acquire(ObjectIdentifier(NSObject()), host: "192.168.1.9")
  #expect(accepted == [true, true, true, true])
  #expect(!fifthFromSameAddress)
  #expect(fifthFromOtherAddress)
  #expect(afterOneAuthenticated)
}

@Test func lanPreAuthDeadlineIsTotalNotPerFrame() {
  let start = Date(timeIntervalSince1970: 1_000)
  #expect(LanPreAuthLimiter.frameTimeout(startedAt: start, now: start.addingTimeInterval(0)) == 10)
  // Frames that each arrive inside the per-frame wait still run out the one deadline.
  #expect(LanPreAuthLimiter.frameTimeout(startedAt: start, now: start.addingTimeInterval(9)) == 1)
  #expect(LanPreAuthLimiter.frameTimeout(startedAt: start, now: start.addingTimeInterval(10)) <= 0)
}
