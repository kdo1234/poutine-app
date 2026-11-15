import Foundation
import Testing
@testable import PoutineSyncCore

@Test func lengthPrefixedFramerHandlesDeterministicSplitAndCoalescedInputs() throws {
  let payloadSizes = [0, 1, 2, 3, 7, 16, 31, 64, 255, 1_024]

  for size in payloadSizes {
    let payload = Data((0 ..< size).map { UInt8($0 % 251) })
    let wire = LengthPrefixedFramer.encode(payload)

    for splitIndex in 0 ... wire.count {
      var decoder = LengthPrefixedFramer.Decoder(maxFrameBytes: 2_048)
      let first = wire.prefix(splitIndex)
      let second = wire.suffix(wire.count - splitIndex)
      let firstFrames = try decoder.append(Data(first))
      let secondFrames = try decoder.append(Data(second))

      #expect(firstFrames + secondFrames == [payload])
      #expect(decoder.pendingByteCount == 0)
    }
  }

  var coalesced = Data()
  let coalescedPayloads = payloadSizes.map { size in
    Data((0 ..< size).map { UInt8(($0 + size) % 251) })
  }
  for payload in coalescedPayloads {
    coalesced.append(LengthPrefixedFramer.encode(payload))
  }

  var decoder = LengthPrefixedFramer.Decoder(maxFrameBytes: 2_048)
  #expect(try decoder.append(coalesced) == coalescedPayloads)
}

@Test func lengthPrefixedFramerBuffersTruncatedFramesUntilComplete() throws {
  let payload = Data("deliberately split payload".utf8)
  let wire = LengthPrefixedFramer.encode(payload)

  var decoder = LengthPrefixedFramer.Decoder(maxFrameBytes: 1_024)
  let truncated = wire.dropLast()
  #expect(try decoder.append(Data(truncated)).isEmpty)
  #expect(decoder.pendingByteCount == truncated.count)

  #expect(try decoder.append(Data([wire.last ?? 0])) == [payload])
  #expect(decoder.pendingByteCount == 0)
}

@Test func envelopeCodecRejectsMalformedJsonInputs() {
  let codec = BluetoothEnvelopeCodec()
  let malformedInputs = [
    Data(),
    Data([0x00, 0x01, 0x02, 0x03]),
    Data("{".utf8),
    Data(#"{"hello":true}"#.utf8),
    Data(#"{"heads":{"repoId":"vault"}}"#.utf8),
    Data(#"{"bundleManifest":{"createdAt":"not-a-date"}}"#.utf8),
  ]

  for input in malformedInputs {
    #expect(throws: (any Error).self) {
      _ = try codec.decode(input)
    }
  }
}

@Test func bundleReassemblerRejectsDuplicateMissingCorruptAndForeignChunks() throws {
  let data = Data("chunk-zero-and-chunk-one".utf8)
  let splitIndex = data.index(data.startIndex, offsetBy: data.count / 2)
  let chunk0 = BundleChunk(bundleId: "bundle_1", chunkIndex: 0, totalChunks: 2, payload: data[..<splitIndex])
  let chunk1 = BundleChunk(bundleId: "bundle_1", chunkIndex: 1, totalChunks: 2, payload: data[splitIndex...])
  let manifest = try signedManifest(bundleId: "bundle_1", payload: data, chunks: [chunk0, chunk1])

  #expect(try BundleReassembler.reassemble(manifest: manifest, chunks: [chunk1, chunk0]) == data)

  #expect(throws: SyncProtocolError.invalidChunk(0)) {
    _ = try BundleReassembler.reassemble(manifest: manifest, chunks: [chunk0, chunk0])
  }
  #expect(throws: SyncProtocolError.invalidEnvelope) {
    _ = try BundleReassembler.reassemble(manifest: manifest, chunks: [chunk0])
  }

  var corruptChunk = chunk1
  corruptChunk.payload = Data("corrupt".utf8)
  #expect(throws: SyncProtocolError.invalidChunk(1)) {
    _ = try BundleReassembler.reassemble(manifest: manifest, chunks: [chunk0, corruptChunk])
  }

  let foreignChunk = BundleChunk(bundleId: "bundle_2", chunkIndex: 1, totalChunks: 2, payload: data[splitIndex...])
  #expect(throws: SyncProtocolError.invalidChunk(1)) {
    _ = try BundleReassembler.reassemble(manifest: manifest, chunks: [chunk0, foreignChunk])
  }

  // A forged chunk that names this bundle, its index and a checksum of its own payload is still
  // not the chunk the manifest signed (S32b).
  let forgedChunk = BundleChunk(bundleId: "bundle_1", chunkIndex: 1, totalChunks: 2, payload: Data("forged".utf8))
  #expect(forgedChunk.checksumIsValid)
  #expect(throws: SyncProtocolError.invalidChunk(1)) { try manifest.check(forgedChunk) }
  #expect(throws: SyncProtocolError.invalidChunk(1)) {
    _ = try BundleReassembler.reassemble(manifest: manifest, chunks: [chunk0, forgedChunk])
  }
  try manifest.check(chunk1)
}

@Test func signedManifestValidationRejectsTamperingAndInvalidDates() throws {
  let data = Data("signed bundle".utf8)
  let signingKey = P256.Signing.PrivateKey()
  let manifest = try BundleManifest(
    bundleId: "bundle_signed",
    repoId: "vault",
    fromDeviceId: "mac",
    branch: "main",
    baseCommit: nil,
    headCommit: "head",
    byteLength: data.count,
    chunkCount: 1,
    sha256: BundleChunk.sha256Hex(data),
    chunkSha256s: [BundleChunk.sha256Hex(data)],
    nonce: Data("nonce-123456789".utf8),
    senderKeyId: "mac",
    recipientKeyId: "ipad",
    expiresAt: Date(timeIntervalSinceNow: 60)
  ).signed(with: signingKey)

  try manifest.validateSecurity(publicKey: signingKey.publicKey)

  var tampered = manifest
  tampered.headCommit = "different-head"
  #expect(throws: SyncProtocolError.invalidSignature) {
    try tampered.validateSecurity(publicKey: signingKey.publicKey)
  }

  var expired = try BundleManifest(
    bundleId: "bundle_expired",
    repoId: "vault",
    fromDeviceId: "mac",
    branch: "main",
    baseCommit: nil,
    headCommit: "head",
    byteLength: data.count,
    chunkCount: 1,
    sha256: BundleChunk.sha256Hex(data),
    chunkSha256s: [BundleChunk.sha256Hex(data)],
    nonce: Data("nonce-123456789".utf8),
    senderKeyId: "mac",
    recipientKeyId: "ipad",
    expiresAt: Date(timeIntervalSince1970: 1)
  ).signed(with: signingKey)
  expired.signature = manifest.signature
  #expect(throws: SyncProtocolError.insecureManifest("manifest is expired")) {
    try expired.validateSecurity(publicKey: signingKey.publicKey, now: Date(timeIntervalSince1970: 10))
  }
}

@Test func pairingTrustStoreRejectsReplayedNoncesAcrossDeterministicInputs() throws {
  let signingKey = P256.Signing.PrivateKey()
  let agreementKey = P256.KeyAgreement.PrivateKey()
  var store = PairingTrustStore()
  store.pair(
    deviceId: "ipad_alex",
    publicKey: signingKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: agreementKey.publicKey.rawRepresentation
  )

  for index in 0 ..< 12 {
    let nonce = Data("nonce-\(index)-123456".utf8)
    let signature = try signingKey.signature(for: nonce).derRepresentation
    #expect(try store.validateSignedChallenge(deviceId: "ipad_alex", nonce: nonce, signature: signature))
    #expect(throws: SyncProtocolError.replayedNonce) {
      _ = try store.validateSignedChallenge(deviceId: "ipad_alex", nonce: nonce, signature: signature)
    }
  }
}

private func signedManifest(bundleId: String, payload: Data, chunks: [BundleChunk]) throws -> BundleManifest {
  try BundleManifest(
    bundleId: bundleId,
    repoId: "vault",
    fromDeviceId: "mac",
    branch: "main",
    baseCommit: nil,
    headCommit: "head",
    byteLength: payload.count,
    chunkCount: chunks.count,
    sha256: BundleChunk.sha256Hex(payload),
    chunkSha256s: chunks.map(\.checksum),
    nonce: Data("nonce-123456789".utf8),
    senderKeyId: "mac",
    recipientKeyId: "ipad",
    expiresAt: Date(timeIntervalSinceNow: 60)
  ).signed(with: P256.Signing.PrivateKey())
}
