import Testing
import Synchronization
import Foundation
import os
@testable import PoutineMobileCore
@testable import PoutineSyncCore
import PoutineMobileTestSupport
import PoutineSyncTestSupport

private let fixtureUTCTimeZone = TimeZone(secondsFromGMT: 0) ?? .current

private func fixtureISODate(_ value: String) -> Date {
  guard let date = ISO8601DateFormatter().date(from: value) else {
    preconditionFailure("Invalid fixture ISO8601 date: \(value)")
  }
  return date
}

private func fixtureUTF8String(_ data: Data) -> String {
  guard let value = String(data: data, encoding: .utf8) else {
    preconditionFailure("Invalid fixture UTF-8 data")
  }
  return value
}

@Test func digitalPageUrgentValueUsesExactCaseInsensitiveTruthySet() {
  for value in ["T", "t", " ✓ ", "✔", "Y", "y", "X", "x", "yes", "YES", "Yes"] {
    #expect(digitalPageUrgentValue(value), "\(value) should be urgent")
  }

  for value in ["", " ", "true", "urgent", "no", "n", "✗", "✘", "yeah", "1"] {
    #expect(!digitalPageUrgentValue(value), "\(value) should not be urgent")
  }
}

@Test func quickCaptureRulesCoverEveryNoteAndTaskMode() throws {
  for kind in QuickCaptureObjectKind.allCases {
    let descriptor = try QuickCaptureRules.objectDescriptor(for: kind)
    #expect(!descriptor.idPrefix.isEmpty)
    for mode in QuickCaptureMode.allCases {
      #expect(descriptor.titleFallbacks[mode] != nil)
    }
  }
}

@Test func digitalPageNormalizedUrgentTextPreservesOcrAndShowsNormalizedValue() {
  #expect(digitalPageNormalizedUrgentText(recognizedText: "Y", generatedText: "Yes", urgent: true) == "Yes")
  #expect(digitalPageNormalizedUrgentText(recognizedText: "Y", generatedText: nil, urgent: true) == "Yes")
  #expect(digitalPageNormalizedUrgentText(recognizedText: "Y", generatedText: "No", urgent: true) == "Yes")
  #expect(digitalPageNormalizedUrgentText(recognizedText: "Y", generatedText: "No", urgent: false) == "Yes")
  #expect(digitalPageUrgentNoValue("N"))
  #expect(digitalPageUrgentNoValue("No"))
  #expect(digitalPageNormalizedUrgentText(recognizedText: "N", generatedText: "No", urgent: false) == "No")
  #expect(digitalPageNormalizedUrgentText(recognizedText: "no", generatedText: nil, urgent: false) == "No")
  #expect(digitalPageNormalizedUrgentText(recognizedText: "", generatedText: nil, urgent: false) == "")
}

@Test func digitalPageUsesPlaceholderWhenInkHasNoExtractedText() {
  #expect(digitalPageExtractedTextOrPlaceholder("") == "—")
  #expect(digitalPageExtractedTextOrPlaceholder(" \n ") == "—")
  #expect(digitalPageExtractedTextOrPlaceholder("Ship table") == "Ship table")
  #expect(digitalPageSemanticText("—") == "")
  #expect(!digitalPageUrgentValue("—"))
}

@Test func digitalPageUrgentFallbackUsesMarkedInkAsTruthyExtract() {
  #expect(digitalPageUrgentFallbackExtractedText(hasInk: true) == "Y")
  #expect(digitalPageUrgentFallbackExtractedText(hasInk: false) == nil)
  #expect(digitalPageUrgentValue(digitalPageUrgentFallbackExtractedText(hasInk: true) ?? ""))
}

@Test func digitalPageAssigneeFallbackPreservesUnrecognizedMarksAsExtractedText() {
  #expect(digitalPageAssigneeFallbackExtractedText(hasInk: true) == "X")
  #expect(digitalPageAssigneeFallbackExtractedText(hasInk: false) == nil)
}

@Test func digitalPageDueDateNormalizerUsesTaskExtractorDatePolicy() throws {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = fixtureUTCTimeZone
  let anchor = try #require(calendar.date(from: DateComponents(year: 2026, month: 5, day: 18)))

  #expect(digitalPageNormalizeDueDatePhrase("by Friday", currentDate: anchor, calendar: calendar).dueDate == "2026-05-22")
  #expect(digitalPageNormalizeDueDatePhrase("next Friday", currentDate: anchor, calendar: calendar).dueDate == "2026-05-29")
  #expect(digitalPageNormalizeDueDatePhrase("by the end of the week", currentDate: anchor, calendar: calendar).dueDate == "2026-05-22")
  #expect(digitalPageNormalizeDueDatePhrase("in 3 days", currentDate: anchor, calendar: calendar).dueDate == "2026-05-21")
  #expect(digitalPageNormalizeDueDatePhrase("May 19", currentDate: anchor, calendar: calendar).dueDate == "2026-05-19")
  #expect(digitalPageNormalizeDueDatePhrase("soon", currentDate: anchor, calendar: calendar).dueDate == nil)
}

@Test func digitalPageCurrentUserAliasPersonIdResolvesMeAndI() {
  #expect(digitalPageCurrentUserAliasPersonId("me", currentUserId: "person_riley") == "person_riley")
  #expect(digitalPageCurrentUserAliasPersonId(" I ", currentUserId: "person_riley") == "person_riley")
  #expect(digitalPageCurrentUserAliasPersonId("ME", currentUserId: "person_riley") == "person_riley")
  // Non-keyword values fall through
  #expect(digitalPageCurrentUserAliasPersonId("alex", currentUserId: "person_riley") == nil)
  #expect(digitalPageCurrentUserAliasPersonId("melissa", currentUserId: "person_riley") == nil)
  // No current user → never resolve
  #expect(digitalPageCurrentUserAliasPersonId("me", currentUserId: "") == nil)
}

@Test func digitalPageDueDateNormalizerExpandsAbbreviationsAndTypos() throws {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = fixtureUTCTimeZone
  // 2026-05-18 is a Monday.
  let anchor = try #require(calendar.date(from: DateComponents(year: 2026, month: 5, day: 18)))

  // Exact short forms (the original bug: handwriting often recognized as
  // "fri" or "tod" which the regex-only normalizer fell through on).
  #expect(digitalPageNormalizeDueDatePhrase("tod", currentDate: anchor, calendar: calendar).dueDate == "2026-05-18")
  #expect(digitalPageNormalizeDueDatePhrase("ton", currentDate: anchor, calendar: calendar).dueDate == "2026-05-18")
  #expect(digitalPageNormalizeDueDatePhrase("tou", currentDate: anchor, calendar: calendar).dueDate == "2026-05-18")
  #expect(digitalPageNormalizeDueDatePhrase("tow", currentDate: anchor, calendar: calendar).dueDate == "2026-05-18")
  #expect(digitalPageNormalizeDueDatePhrase("tom", currentDate: anchor, calendar: calendar).dueDate == "2026-05-19")
  #expect(digitalPageNormalizeDueDatePhrase("fri", currentDate: anchor, calendar: calendar).dueDate == "2026-05-22")
  #expect(digitalPageNormalizeDueDatePhrase("sat", currentDate: anchor, calendar: calendar).dueDate == "2026-05-23")
  #expect(digitalPageNormalizeDueDatePhrase("by fri", currentDate: anchor, calendar: calendar).dueDate == "2026-05-22")
  #expect(digitalPageNormalizeDueDatePhrase("next fri", currentDate: anchor, calendar: calendar).dueDate == "2026-05-29")
  #expect(digitalPageNormalizeDueDatePhrase("next tue", currentDate: anchor, calendar: calendar).dueDate == "2026-05-26")

  // Fuzzy / Levenshtein corrections for likely typos from handwriting.
  #expect(digitalPageNormalizeDueDatePhrase("tommorow", currentDate: anchor, calendar: calendar).dueDate == "2026-05-19")
  #expect(digitalPageNormalizeDueDatePhrase("frday", currentDate: anchor, calendar: calendar).dueDate == "2026-05-22")
  #expect(digitalPageNormalizeDueDatePhrase("by mondy", currentDate: anchor, calendar: calendar).dueDate == "2026-05-18")
}

@Test func digitalPageDueDateDisplayTextUsesFriendlyShortWeekdayMonthDayYear() throws {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = fixtureUTCTimeZone

  #expect(digitalPageDueDateDisplayText("2026-05-22", calendar: calendar, locale: Locale(identifier: "en_US")) == "Fri, May 22, 26")
  #expect(digitalPageDueDateDisplayText("2026-05-22", calendar: calendar, locale: Locale(identifier: "en_GB")) == "Fri, 22 May 26")
  #expect(digitalPageDueDateDisplayText("tomorrow", calendar: calendar, locale: Locale(identifier: "en_US_POSIX")) == "tomorrow")
}

@Test func digitalPaperCreatePayloadUsesSharedUrgentValue() {
  let page = DigitalPaperPage(id: "paper_1", date: "2026-06-01")
  let urgentRow = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [.urgent: HandwritingCell(recognizedText: "t")]
  )
  let notUrgentRow = DigitalPaperRow(
    id: "row_2",
    type: .task,
    cells: [.urgent: HandwritingCell(recognizedText: "urgent")]
  )

  #expect(page.createPayloadFields(for: urgentRow)["urgent"] == "true")
  #expect(page.createPayloadFields(for: notUrgentRow)["urgent"] == nil)
}

@Test func iphonePolicyDisablesMultiGroupActions() {
  let policy = PoutineMobilePlatformPolicy(deviceKind: .iPhone)
  #expect(!policy.supportsMultiplePanelGroups)
  #expect(!mobilePanelActionIsEnabled(.openInNewGroup, policy: policy))
  #expect(!mobilePanelActionIsEnabled(.openInRightmostGroup, policy: policy))
  #expect(!mobilePanelActionIsEnabled(.openInFocusedGroup, policy: policy))
}

@Test func ipadPolicyKeepsMacOnlySidebarItemsHidden() {
  let policy = PoutineMobilePlatformPolicy(deviceKind: .iPad)
  #expect(policy.supportsMultiplePanelGroups)
  #expect(!policy.showsPinControl)
  #expect(!policy.showsRefreshControl)
  #expect(!policy.showsBranchPill)
  #expect(!policy.showsEvalTools)
  #expect(!policy.showsPairTools)
  #expect(policy.showsBrowserExtensionTools)
  #expect(policy.bundlesSafariExtension)
  #expect(!policy.supportsChromeExtension)
  #expect(policy.safariExtensionUsesContainingAppBridge)
  #expect(!policy.safariExtensionCanWriteVaultFilesDirectly)
  #expect(!policy.usesElectronAPIs)
  #expect(!policy.usesLocalPoutineServer)
  #expect(policy.usesNativePlatformAdapters)
  #expect(policy.requiresSystemNotificationPermission)
  #expect(policy.presentsToolbarActionsInOverflowMenu)
  #expect(policy.avoidsKeyboardCoveredContent)
  #expect(policy.usesNativeTouchPickers)
  #expect(policy.minimumTouchTargetPoints == 44)
}

@Test func bundleChunkChecksItsPayloadChecksumAndLength() {
  let chunk = BundleChunk(bundleId: "bundle_1", chunkIndex: 0, totalChunks: 1, payload: Data("hello".utf8))
  #expect(chunk.checksumIsValid)
  #expect(!BundleChunk(
    bundleId: chunk.bundleId,
    chunkIndex: chunk.chunkIndex,
    totalChunks: chunk.totalChunks,
    payload: Data("changed".utf8)
  ).checksum.isEmpty)
}

@Test func bundleManifestRequiresEncryptionNonceAndSignatureMetadata() {
  let secureManifest = BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault_abc",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: "base",
    headCommit: "head",
    byteLength: 128,
    chunkCount: 1,
    sha256: "abc123",
    nonce: Data("nonce".utf8),
    signature: Data("signature".utf8)
  )
  let unsignedManifest = BundleManifest(
    bundleId: "bundle_2",
    repoId: "vault_abc",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: "base",
    headCommit: "head",
    byteLength: 128,
    chunkCount: 1,
    sha256: "abc123"
  )

  #expect(secureManifest.hasRequiredSecurityMetadata)
  #expect(!unsignedManifest.hasRequiredSecurityMetadata)
}

@Test func bluetoothTransportDoesNotStartManagersOnInitialization() {
#if canImport(CoreBluetooth)
  let transport = CoreBluetoothSyncTransport(bundleDirectory: URL(fileURLWithPath: NSTemporaryDirectory()), nonceStore: testNonceStore(), writeLock: NoopRepoWriteLock())
  #expect(!transport.isStarted)
#endif
}

@Test func mobileBluetoothTransportOnlyConnectsToSelectedAdvertisedSyncPeer() {
#if canImport(CoreBluetooth)
  let selectedName = CoreBluetoothSyncTransport.syncAdvertisementName(for: "ipad_alex")
  let otherName = CoreBluetoothSyncTransport.syncAdvertisementName(for: "iphone_other")
  let selectedFingerprint = CoreBluetoothSyncTransport.syncAdvertisementFingerprint(for: "ipad_alex")
  let otherFingerprint = CoreBluetoothSyncTransport.syncAdvertisementFingerprint(for: "iphone_other")

  #expect(CoreBluetoothSyncTransport.shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: nil, advertisedName: nil, advertisedServiceData: nil))
  #expect(CoreBluetoothSyncTransport.shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: "ipad_alex", advertisedName: selectedName, advertisedServiceData: nil))
  #expect(CoreBluetoothSyncTransport.shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: "ipad_alex", advertisedName: nil, advertisedServiceData: selectedFingerprint))
  #expect(CoreBluetoothSyncTransport.shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: "ipad_alex", advertisedName: nil, advertisedServiceData: nil))
  #expect(!CoreBluetoothSyncTransport.shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: "ipad_alex", advertisedName: otherName, advertisedServiceData: nil))
  #expect(!CoreBluetoothSyncTransport.shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: "ipad_alex", advertisedName: nil, advertisedServiceData: otherFingerprint))
  #expect(!CoreBluetoothSyncTransport.shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: "ipad_alex", advertisedName: "Poutine", advertisedServiceData: nil))
  #expect(selectedName.count <= 20)
#endif
}

@Test func mobileBluetoothTransportEmitsTheServiceDataTokenThatMatchedTheSelectedPeer() {
#if canImport(CoreBluetooth)
  let selectedName = CoreBluetoothSyncTransport.syncAdvertisementName(for: "ipad_alex")
  let selectedFingerprint = CoreBluetoothSyncTransport.syncAdvertisementFingerprint(for: "ipad_alex")
  let fingerprintToken = CoreBluetoothSyncTransport.syncAdvertisementFingerprintToken(for: "ipad_alex")

  #expect(CoreBluetoothSyncTransport.syncDiscoveryTokens(targetPeerDeviceId: "ipad_alex", advertisedName: "Poutine", advertisedServiceData: selectedFingerprint).first == fingerprintToken)
  #expect(CoreBluetoothSyncTransport.syncDiscoveryTokens(targetPeerDeviceId: "ipad_alex", advertisedName: selectedName, advertisedServiceData: selectedFingerprint) == [fingerprintToken, selectedName])
  #expect(CoreBluetoothSyncTransport.syncDiscoveryTokens(targetPeerDeviceId: nil, advertisedName: selectedName, advertisedServiceData: selectedFingerprint) == [fingerprintToken, selectedName])
#endif
}

@Test func unavailableBluetoothTransportFailsWithoutTouchingPlatformBluetooth() async {
  let transport = UnavailableSyncTransport(reason: "Simulator")
  do {
    _ = try await transport.exchangeHeads(
      SyncHeadSummary(repoId: "vault_mobile", deviceId: "iphone_alex", heads: [:]),
      with: PairedDevice(id: "ipad_alex", name: "Alex's iPad")
    )
    Issue.record("Expected unavailable Bluetooth transport to throw")
  } catch let error as SyncProtocolError {
    #expect(error == .unavailable)
  } catch {
    Issue.record("Expected SyncProtocolError.unavailable, got \(error)")
  }
}

@Test func pairingTrustStoreRejectsRevokedDevicesAndReplayNonces() {
  let key = Data("public-key".utf8)
  let agreementKey = Data("agreement-key".utf8)
  let nonce = Data("nonce".utf8)
  let store = PairingTrustStore(
    devices: [
      "ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: agreementKey, keyId: "key_1"),
      "old_phone": PairedDeviceKey(deviceId: "old_phone", publicKey: key, keyAgreementPublicKey: agreementKey, keyId: "key_2", revokedAt: Date()),
    ],
    usedNonces: [nonce]
  )

  #expect(store.accepts(deviceId: "ipad_alex", publicKey: key))
  #expect(!store.accepts(deviceId: "ipad_alex", publicKey: Data("spoofed".utf8)))
  #expect(!store.accepts(deviceId: "old_phone", publicKey: key))
  #expect(!store.acceptsFreshNonce(nonce))
  #expect(store.acceptsFreshNonce(Data("fresh".utf8)))
}

@Test func signedChallengeRejectsReplayAndRevokedDevices() throws {
  let privateKey = P256.Signing.PrivateKey()
  let publicKeyData = privateKey.publicKey.rawRepresentation
  let agreementKey = P256.KeyAgreement.PrivateKey()
  let nonce = Data("fresh nonce".utf8)
  let signature = try privateKey.signature(for: nonce).derRepresentation
  var store = PairingTrustStore()

  store.pair(deviceId: "ipad_alex", publicKey: publicKeyData, keyAgreementPublicKey: agreementKey.publicKey.rawRepresentation, keyId: "key_1")
  #expect(try store.validateSignedChallenge(deviceId: "ipad_alex", nonce: nonce, signature: signature))
  #expect(throws: SyncProtocolError.replayedNonce) {
    _ = try store.validateSignedChallenge(deviceId: "ipad_alex", nonce: nonce, signature: signature)
  }

  store.revoke(deviceId: "ipad_alex")
  #expect(throws: SyncProtocolError.revokedDevice("ipad_alex")) {
    _ = try store.validateSignedChallenge(deviceId: "ipad_alex", nonce: Data("new nonce".utf8), signature: signature)
  }
}

@Test func bundleManifestSignatureUsesStableManifestPayload() throws {
  let data = Data("bundle payload".utf8)
  let privateKey = P256.Signing.PrivateKey()
  let unsigned = BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault_abc",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: "base",
    headCommit: "head",
    byteLength: data.count,
    chunkCount: 1,
    sha256: BundleChunk.sha256Hex(data),
    nonce: Data("nonce".utf8)
  )

  let signed = try unsigned.signed(with: privateKey)

  #expect(signed.hasRequiredSecurityMetadata)
  #expect(signed.hasValidSignature(publicKey: privateKey.publicKey))
  #expect(!unsigned.hasValidSignature(publicKey: privateKey.publicKey))
}

@Test func mobileBluetoothTransportSignsBundlesWithLocalDeviceIdentity() throws {
#if canImport(CoreBluetooth)
  let data = Data("bundle payload".utf8)
  let privateKey = P256.Signing.PrivateKey()
  let remote = PairedDevice(id: "ipad_alex", name: "Alex's iPad", publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation)
  let plan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "head", commits: ["head"])

  let manifest = try SyncBundleSecurity.makeSignedTransfer(
    bundleData: data,
    chunkSize: 16_384,
    plan: plan,
    repoId: "vault_mobile",
    fromDeviceId: "iphone_alex",
    toDevice: remote,
    encryptionNonce: Data("123456789012".utf8),
    signingPrivateKey: privateKey
  ).manifest

  #expect(manifest.repoId == "vault_mobile")
  #expect(manifest.fromDeviceId == "iphone_alex")
  #expect(manifest.senderKeyId == "iphone_alex")
  #expect(manifest.recipientKeyId == "ipad_alex")
  #expect(manifest.hasValidSignature(publicKey: privateKey.publicKey))

  let decoded = try BluetoothEnvelopeCodec().decode(try BluetoothEnvelopeCodec().encode(.bundleManifest(manifest)))
  if case .bundleManifest(let roundTrippedManifest) = decoded {
    #expect(roundTrippedManifest.hasValidSignature(publicKey: privateKey.publicKey))
  } else {
    Issue.record("Expected bundle manifest envelope")
  }
#endif
}

@Test func mobileBluetoothTransportFramesLargeEnvelopesForBleMtu() throws {
#if canImport(CoreBluetooth)
  let codec = BluetoothEnvelopeCodec()
  let payload = Data(repeating: 7, count: 2048)
  let envelopeData = try codec.encode(.bundleChunk(BundleChunk(
    bundleId: "bundle_1",
    chunkIndex: 0,
    totalChunks: 1,
    payload: payload
  )))

  let frames = try CoreBluetoothSyncTransport.makeTransportFrames(
    messageId: "message_1",
    envelopeData: envelopeData,
    maxFrameBytes: 180
  )
  var pendingFrames: [String: BluetoothTransportFrameBuffer] = [:]
  var reassembled: Data?
  for frame in frames {
    reassembled = try CoreBluetoothSyncTransport.reassembleTransportFrame(frame, pendingFrames: &pendingFrames) ?? reassembled
    #expect(frame.count <= 180)
  }

  #expect(frames.count > 1)
  #expect(reassembled == envelopeData)
  let reassembledEnvelope = try codec.decode(reassembled ?? Data())
  let originalEnvelope = try codec.decode(envelopeData)
  #expect(reassembledEnvelope == originalEnvelope)
#endif
}

@Test func mobileBluetoothTransportFramesNonZeroIndexedEnvelopeData() throws {
#if canImport(CoreBluetooth)
  let codec = BluetoothEnvelopeCodec()
  let envelopeData = try codec.encode(.bundleChunk(BundleChunk(
    bundleId: "bundle_1",
    chunkIndex: 0,
    totalChunks: 1,
    payload: Data(repeating: 3, count: 256)
  )))
  let prefixed = Data([0, 1, 2, 3]) + envelopeData
  let nonZeroIndexedData = prefixed[prefixed.index(prefixed.startIndex, offsetBy: 4)..<prefixed.endIndex]

  let frames = try CoreBluetoothSyncTransport.makeTransportFrames(
    messageId: "message_1",
    envelopeData: nonZeroIndexedData,
    maxFrameBytes: 180
  )
  var pendingFrames: [String: BluetoothTransportFrameBuffer] = [:]
  var reassembled: Data?
  for frame in frames {
    reassembled = try CoreBluetoothSyncTransport.reassembleTransportFrame(frame, pendingFrames: &pendingFrames) ?? reassembled
  }

  #expect(reassembled == envelopeData)
#endif
}

@Test func mobileBluetoothTransportPrefersResponseRouteThatMatchesInboundPeerPath() throws {
#if canImport(CoreBluetooth)
  #expect(CoreBluetoothSyncTransport.chooseOutboundRoute(preferred: .notify, canWrite: true, canNotify: true) == .notify)
  #expect(CoreBluetoothSyncTransport.chooseOutboundRoute(preferred: .write, canWrite: true, canNotify: true) == .write)
  #expect(CoreBluetoothSyncTransport.chooseOutboundRoute(preferred: .notify, canWrite: true, canNotify: false) == .write)
  #expect(CoreBluetoothSyncTransport.chooseOutboundRoute(preferred: .write, canWrite: false, canNotify: true) == .notify)
  #expect(CoreBluetoothSyncTransport.chooseOutboundRoute(preferred: nil, canWrite: true, canNotify: true) == .write)
  #expect(CoreBluetoothSyncTransport.chooseOutboundRoute(preferred: nil, canWrite: false, canNotify: false) == nil)
#endif
}

@Test func mobileBluetoothTransportTimesOutHeadExchangeWithoutPeerReply() async throws {
#if canImport(CoreBluetooth)
  let transport = silentBluetoothTransport(
    configuration: BluetoothSyncConfiguration(requestTimeoutSeconds: 0.02),
    signingKey: P256.Signing.PrivateKey()
  )
  let heads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation)

  await #expect(throws: SyncProtocolError.timedOut) {
    _ = try await transport.exchangeHeads(heads, with: peer)
  }
#endif
}

/// The heads transport's reply wait starts once the heads are sent. A send that fails after
/// the reply timeout has been due (a busy device starts it late) reports its own error, never
/// .timedOut (seen once under the commit gate's parallel load). The test fires every armed
/// timeout inside the send, so a reply timer armed before the send would end the exchange as
/// .timedOut; no wall-clock time passes.
@Test func mobileBluetoothTransportReportsAHeadsSendFailureSlowerThanTheReplyTimeout() async throws {
#if canImport(CoreBluetooth)
  let timeouts = ManualBluetoothTimeouts()
  let armedDuringSend = Mutex<Int?>(nil)
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(requestTimeoutSeconds: 0.2),
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in
      armedDuringSend.withLock { $0 = timeouts.pendingCount }
      timeouts.fireAll()
      throw SyncProtocolError.notConnected
    },
    signingPrivateKeyProvider: { P256.Signing.PrivateKey() },
    timeoutScheduler: timeouts.scheduler
  )
  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation)
  await #expect(throws: SyncProtocolError.notConnected) {
    _ = try await transport.exchangeHeads(localHeads, with: peer)
  }
  #expect(armedDuringSend.withLock { $0 } == 0, "no reply timer is armed while the heads are still being sent")
#endif
}

/// A finished exchange's reply timer that fires while the next exchange waits never ends that
/// wait. The order comes from the sends, not from sleeps: the first peer answers inside its send,
/// so its timer starts at once; the second send takes five reply timeouts, so the first timer
/// fires while the second exchange is pending, and its peer answers before the send returns.
@Test(.timeLimit(.minutes(1))) func mobileBluetoothTransportIgnoresStaleHeadTimeoutAfterRetry() async throws {
#if canImport(CoreBluetooth)
  final class TransportBox: Sendable {
    private let state = Mutex<CoreBluetoothSyncTransport?>(nil)
    var transport: CoreBluetoothSyncTransport? {
      get { state.withLock { $0 } }
      set { state.withLock { $0 = newValue } }
    }
  }
  actor SendCounter {
    private(set) var count = 0
    func next() -> Int {
      count += 1
      return count
    }
  }

  let localPrivateKey = P256.Signing.PrivateKey()
  let remotePrivateKey = P256.Signing.PrivateKey()
  let box = TransportBox()
  let counter = SendCounter()
  let timeouts = ManualBluetoothTimeouts()
  let staleTimeoutFired = OnceGate()
  let reply = { @Sendable (head: String) throws -> Data in
    let heads = try SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": head])
      .signed(with: remotePrivateKey, recipientKeyId: "iphone_alex")
    return try BluetoothEnvelopeCodec().encode(.heads(heads))
  }
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(requestTimeoutSeconds: 0.2),
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in
      let send = await counter.next()
      // The retry's reply comes once the first exchange's timeout has fired: a stale timeout
      // (its exchange already answered) must not end the retry. Fired by the test, in order on
      // the state queue, not by a 1 s sleep racing a 0.2 s timer.
      if send == 2 { await staleTimeoutFired.wait() }
      box.transport?.handleIncomingEnvelopeData(try reply(send == 1 ? "first-head" : "remote-head"))
    },
    signingPrivateKeyProvider: {
      localPrivateKey
    },
    timeoutScheduler: timeouts.scheduler
  )
  box.transport = transport
  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: remotePrivateKey.publicKey.rawRepresentation)

  #expect(try await transport.exchangeHeads(localHeads, with: peer).heads["main"] == "first-head")
  let retry = Task { try await transport.exchangeHeads(localHeads, with: peer) }
  try await waitUntil { await counter.count == 2 && timeouts.pendingCount == 1 }
  #expect(timeouts.fireAll() == 1)
  staleTimeoutFired.open()
  #expect(try await retry.value.heads["main"] == "remote-head")
#endif
}

@Test func mobileBluetoothTransportTimesOutBundleReceiveWithoutPeerReply() async throws {
#if canImport(CoreBluetooth)
  let transport = silentBluetoothTransport(configuration: BluetoothSyncConfiguration(requestTimeoutSeconds: 0.02))
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "remote-head", commits: ["remote-head"])
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation)

  await #expect(throws: SyncProtocolError.bundleTimedOut) {
    _ = try await transport.receiveBundle(for: plan, from: peer)
  }
#endif
}

@Test func mobileBluetoothTransportRepliesToInboundHeadsWhenIdle() async throws {
#if canImport(CoreBluetooth)
  let fixture = mobileBluetoothTransportFixture()
  let localPrivateKey = fixture.localPrivateKey
  let localHeads = fixture.localHeads
  let remotePrivateKey = fixture.remotePrivateKey
  let recorder = fixture.recorder
  let transport = fixture.transport
  let codec = BluetoothEnvelopeCodec()
  let remoteHeads = try SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "remote-head"])
    .signed(with: remotePrivateKey, recipientKeyId: "iphone_alex")

  transport.handleIncomingEnvelopeData(try codec.encode(.heads(remoteHeads)))
  try await waitUntil { await !recorder.envelopes.isEmpty }

  let envelopes = await recorder.envelopes
  guard case .heads(let reply)? = envelopes.first else {
    Issue.record("Expected signed head reply")
    return
  }
  #expect(reply.repoId == localHeads.repoId)
  #expect(reply.deviceId == localHeads.deviceId)
  #expect(reply.heads == localHeads.heads)
  #expect(reply.recipientKeyId == "ipad_alex")
  try reply.validateSignature(publicKey: localPrivateKey.publicKey)
#endif
}

@Test func mobileBluetoothTransportReplacesIdlePeerAfterHeadReply() async throws {
#if canImport(CoreBluetooth)
  let localPrivateKey = P256.Signing.PrivateKey()
  let firstRemoteKey = P256.Signing.PrivateKey()
  let secondRemoteKey = P256.Signing.PrivateKey()
  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])
  let recorder = RecordingOutboundEnvelopeSink()
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-idle-peer-replace-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    headProvider: StaticSyncHeadProvider(heads: localHeads),
    pairedPeerProvider: { deviceId in
      switch deviceId {
      case "ipad_alex":
        return PairedDevice(id: deviceId, name: "iPad", publicKey: firstRemoteKey.publicKey.rawRepresentation)
      case "iphone_other":
        return PairedDevice(id: deviceId, name: "Other iPhone", publicKey: secondRemoteKey.publicKey.rawRepresentation)
      default:
        return nil
      }
    },
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { envelope in
      await recorder.record(envelope)
    },
    signingPrivateKeyProvider: { localPrivateKey }
  )
  let codec = BluetoothEnvelopeCodec()
  let firstHeads = try SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "first-head"])
    .signed(with: firstRemoteKey, recipientKeyId: "iphone_alex")
  let secondHeads = try SyncHeadSummary(repoId: "vault", deviceId: "iphone_other", heads: ["main": "second-head"])
    .signed(with: secondRemoteKey, recipientKeyId: "iphone_alex")

  transport.handleIncomingEnvelopeData(try codec.encode(.heads(firstHeads)))
  try await waitUntil {
    await recorder.envelopes.contains { envelope in
      if case .heads(let heads) = envelope { return heads.recipientKeyId == "ipad_alex" }
      return false
    }
  }
  transport.handleIncomingEnvelopeData(try codec.encode(.heads(secondHeads)))
  try await waitUntil {
    await recorder.envelopes.contains { envelope in
      if case .heads(let heads) = envelope { return heads.recipientKeyId == "iphone_other" }
      return false
    }
  }

  let replies = await recorder.envelopes.compactMap { envelope -> SyncHeadSummary? in
    if case .heads(let heads) = envelope { return heads }
    return nil
  }
  #expect(replies.compactMap(\.recipientKeyId) == ["ipad_alex", "iphone_other"])
#endif
}

@Test func mobileBluetoothTransportDoesNotReplyToUnsignedIdleHeads() async throws {
#if canImport(CoreBluetooth)
  let fixture = mobileBluetoothTransportFixture(signingPrivateKeyProvider: {
    P256.Signing.PrivateKey()
  })
  let recorder = fixture.recorder
  let transport = fixture.transport
  let events = BluetoothProgressLog(transport)

  let unsignedRemoteHeads = SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "remote-head"])
  transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.heads(unsignedRemoteHeads)))
  try await waitForRefusal(events)

  #expect(await recorder.envelopes.allSatisfy { envelope in
    if case .heads = envelope { return false }
    return true
  })
#endif
}

// Heads under a key the pairing does not hold are reported on this device, and get no signed
// reply: a reply would let a forger end the claimed sender's own sync with this device.
@Test func mobileBluetoothTransportReportsInvalidPairedHeadWithoutAnsweringIt() async throws {
#if canImport(CoreBluetooth)
  let localPrivateKey = P256.Signing.PrivateKey()
  let pairedRemoteKey = P256.Signing.PrivateKey()
  let staleRemoteKey = P256.Signing.PrivateKey()
  let fixture = mobileBluetoothTransportFixture(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-invalid-head-error-\(UUID().uuidString)", isDirectory: true),
    localPrivateKey: localPrivateKey,
    remotePrivateKey: pairedRemoteKey
  )
  let recorder = fixture.recorder
  let transport = fixture.transport
  let codec = BluetoothEnvelopeCodec()
  let staleSignedHeads = try SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "remote-head"])
    .signed(with: staleRemoteKey, recipientKeyId: "iphone_alex")

  let events = BluetoothProgressLog(transport)

  transport.handleIncomingEnvelopeData(try codec.encode(.heads(staleSignedHeads)))
  try await waitForRefusal(events)

  #expect(events.count(.envelopeRefused) == 1)
  #expect(events.messages(.envelopeRefused) == [SyncProtocolError.invalidSignature.errorDescription])
  #expect(events.messages(.error) == [])
  #expect(await recorder.envelopes.isEmpty)
#endif
}

@Test func mobileBluetoothTransportReportsRepositoryMismatchInsteadOfSilentTimeout() async throws {
#if canImport(CoreBluetooth)
  let localPrivateKey = P256.Signing.PrivateKey()
  let remotePrivateKey = P256.Signing.PrivateKey()
  let fixture = mobileBluetoothTransportFixture(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-repo-mismatch-head-error-\(UUID().uuidString)", isDirectory: true),
    localPrivateKey: localPrivateKey,
    remotePrivateKey: remotePrivateKey
  )
  let recorder = fixture.recorder
  let transport = fixture.transport
  let codec = BluetoothEnvelopeCodec()
  let mismatchedHeads = try SyncHeadSummary(repoId: "other-vault", deviceId: "ipad_alex", heads: ["main": "remote-head"])
    .signed(with: remotePrivateKey, recipientKeyId: "iphone_alex")

  transport.handleIncomingEnvelopeData(try codec.encode(.heads(mismatchedHeads)))
  let syncResults: @Sendable () async -> [SyncResult] = {
    await recorder.envelopes.compactMap { envelope -> SyncResult? in
      if case .syncResult(let result) = envelope { return result }
      return nil
    }
  }
  try await waitUntil { await !syncResults().isEmpty }
  let results = await syncResults()
  let result = try #require(results.first)
  #expect(result.status == .error)
  #expect(result.message == SyncProtocolError.repositoryMismatch.errorDescription)
  #expect(result.fromDeviceId == "iphone_alex")
  #expect(result.toDeviceId == "ipad_alex")
  try result.validateSignature(publicKey: localPrivateKey.publicKey)
#endif
}

@Test func mobileBluetoothTransportRejectsReplayedSignedHeads() async throws {
#if canImport(CoreBluetooth)
  let fixture = mobileBluetoothTransportFixture()
  let remotePrivateKey = fixture.remotePrivateKey
  let recorder = fixture.recorder
  let transport = fixture.transport
  let events = BluetoothProgressLog(transport)

  let remoteHeads = try SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "remote-head"])
    .signed(with: remotePrivateKey, recipientKeyId: "iphone_alex")
  let data = try BluetoothEnvelopeCodec().encode(.heads(remoteHeads))
  let headsReplies: @Sendable () async -> Int = { await recorder.envelopes.filter { envelope in
    if case .heads = envelope { return true }
    return false
  }.count }
  transport.handleIncomingEnvelopeData(data)
  try await waitUntil { await headsReplies() == 1 }
  transport.handleIncomingEnvelopeData(data)
  try await waitForRefusal(events)

  #expect(await headsReplies() == 1)
#endif
}

// A signed bundle request this device cannot serve is reported here and dropped, with no answer.
@Test func mobileBluetoothTransportDropsABundleRequestItCannotServe() async throws {
#if canImport(CoreBluetooth)
  let localPrivateKey = P256.Signing.PrivateKey()
  let remotePrivateKey = P256.Signing.PrivateKey()
  let fixture = mobileBluetoothTransportFixture(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-missing-bundle-provider-\(UUID().uuidString)", isDirectory: true),
    localPrivateKey: localPrivateKey,
    remotePrivateKey: remotePrivateKey
  )
  let recorder = fixture.recorder
  let transport = fixture.transport
  let codec = BluetoothEnvelopeCodec()
  let remoteHeads = try SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "remote-head"])
    .signed(with: remotePrivateKey, recipientKeyId: "iphone_alex")

  transport.handleIncomingEnvelopeData(try codec.encode(.heads(remoteHeads)))
  try await waitUntil {
    await recorder.envelopes.contains { envelope in
      if case .heads = envelope { return true }
      return false
    }
  }
  let events = BluetoothProgressLog(transport)
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "local-head", commits: ["local-head"])
  transport.handleIncomingEnvelopeData(try codec.encode(.bundleRequest(.signed(plan, from: "ipad_alex", to: "iphone_alex", with: remotePrivateKey))))
  try await waitForRefusal(events)

  #expect(events.count(.envelopeRefused) == 1)
  #expect(await !recorder.envelopes.contains { envelope in
    if case .syncResult = envelope { return true }
    return false
  })
#endif
}

// S32b: a bundle request is served only when the peer of the passive context signed it; an
// unsigned one, or one under another key, is dropped and nothing is staged or sent.
@Test(arguments: [IdleBundleRequestSigner.stranger, .nobody])
private func mobileBluetoothTransportServesOnlyABundleRequestThePeerSigned(_ signer: IdleBundleRequestSigner) async throws {
#if canImport(CoreBluetooth)
  let fixture = try await mobileIdleBundleReplyFixture(filePrefix: "poutine-unsigned-request", requestTimeoutSeconds: 0.1, writeLock: NoopRepoWriteLock())
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }

  // The helper waits for the request's refusal and checks it is the only one.
  let (_, envelopes) = try await requestBundleFromIdleFixture(fixture, afterPassiveContextTimeout: false, signer: signer)

  #expect(await fixture.provider.requestedPlans.isEmpty)
  #expect(!envelopes.contains { envelope in
    switch envelope {
    case .bundleManifest, .syncResult: return true
    default: return false
    }
  })
#endif
}

// 32f / S32b: a request the peer signed that is off this device's plan (a head it no longer has)
// gets this device's signed refusal with the reason, not silence until the peer times out, and the
// peer's context stays: its next request is served.
@Test func mobileBluetoothTransportAnswersARequestOffItsPlanWithItsSignedReasonAndServesTheNext() async throws {
#if canImport(CoreBluetooth)
  let fixture = try await mobileIdleBundleReplyFixture(filePrefix: "poutine-refused-request", requestTimeoutSeconds: 0.1, writeLock: NoopRepoWriteLock())
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }
  let stale = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "old-head", commits: ["old-head"])

  let (_, envelopes) = try await requestBundleFromIdleFixture(fixture, afterPassiveContextTimeout: false, requested: stale)

  guard case .bundleRefusal(let refusal)? = envelopes.first(where: { if case .bundleRefusal = $0 { return true } else { return false } }) else {
    Issue.record("Expected a signed refusal of the request off the plan")
    return
  }
  let local = PairedDevice(id: "iphone_alex", name: "iPhone", publicKey: fixture.localSigningKey.publicKey.rawRepresentation)
  #expect(try refusal.verifiedBody(from: local, to: "ipad_alex", nonceStore: testNonceStore()).reason == .staleHead)
  #expect(!envelopes.contains { if case .bundleManifest = $0 { return true } else { return false } })

  let plan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "local-head", commits: ["local-head"])
  let request = try SyncBundleRequest.signed(plan, from: "ipad_alex", to: "iphone_alex", with: fixture.remoteSigningKey)
  fixture.transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.bundleRequest(request)))
  try await waitUntil { await fixture.recorder.envelopes.contains { if case .bundleManifest = $0 { return true } else { return false } } }
  #expect(await fixture.provider.requestedPlans == [plan])
#endif
}

// U-FLAKE-4 (ledger L134 area, bt-transport-offplan flake): the SYNC_ENDED notice a refusal owes
// reserves the transport while it is sent; a peer's next request served meanwhile found it busy,
// lost its bundle and left the peer waiting. The serve now takes its turn after the notice.
@Test func mobileBluetoothTransportServesTheNextRequestAfterTheSyncEndedNoticeItsRefusalOwes() async throws {
#if canImport(CoreBluetooth)
  let gate = SendGate()
  let fixture = try await mobileIdleBundleReplyFixture(filePrefix: "poutine-notice-then-serve", requestTimeoutSeconds: 0.1, writeLock: NoopRepoWriteLock(), syncEndedGate: gate)
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }
  let stale = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "old-head", commits: ["old-head"])
  _ = try await requestBundleFromIdleFixture(fixture, afterPassiveContextTimeout: false, requested: stale)
  // The notice is out on the wire and held there, the transport reserved for it.
  try await waitUntil { await fixture.recorder.envelopes.contains { if case .syncEnded = $0 { return true } else { return false } } }

  let plan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "local-head", commits: ["local-head"])
  let request = try SyncBundleRequest.signed(plan, from: "ipad_alex", to: "iphone_alex", with: fixture.remoteSigningKey)
  fixture.transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.bundleRequest(request)))
  // The serve is queued behind the notice before the notice is let go.
  try await waitUntil { fixture.transport.passiveSendTurn.waiting == 1 }
  await gate.release()
  try await waitUntil { await fixture.recorder.envelopes.contains { if case .bundleManifest = $0 { return true } else { return false } } }
#endif
}

// BT-PULL-LOCK (SYNC-3): a writer holds this device's repo write lock and moves main to h2, a
// head it rolls back to h1 before it lets go (a rejected resolution's resetMain). A Bluetooth pull
// this device serves meanwhile, its heads and its bundle request, reads main only under that lock,
// so the peer never gets h2: the heads say h1, and a request for h2 (a peer that read it mid-write)
// gets the signed stale-head refusal. The writer holds on until the serve reads main or asks for
// the lock, so without the lock the serve reads h2, every run. The next request, for h1, is served
// from a bundle built after the lock is let go.
@Test(arguments: [false, true])
func mobileBluetoothPullIsServedUnderTheWriteLockSoAHeadAWriterIsMovingNeverReachesThePeer(requestTheMovingHead: Bool) async throws {
#if canImport(CoreBluetooth)
  let gate = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-bt-pull-lock-\(UUID().uuidString)")
  let writer = MovingMainWriter(gatePath: gate.path)
  let repository = MovingMainRepository(repoId: "vault", deviceId: "iphone_alex", writer: writer)
  let fixture = try await mobileIdleBundleReplyFixture(filePrefix: "poutine-bt-pull-lock", requestTimeoutSeconds: 5, serving: repository, writeLock: writer)
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }

  guard requestTheMovingHead else {
    await writer.hold(movedTo: "h2")
    let reply = try await exchangePeerHeadsWithIdleFixture(fixture)
    #expect(reply?.heads["main"] == "h1", "this device sent the head its writer was moving")
    await writer.released()
    return
  }
  let moving = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h2", commits: ["h2"])
  let (_, envelopes) = try await requestBundleFromIdleFixture(fixture, afterPassiveContextTimeout: false, requested: moving) {
    await writer.hold(movedTo: "h2")
  }
  guard case .bundleRefusal(let refusal)? = envelopes.first(where: { if case .bundleRefusal = $0 { return true } else { return false } }) else {
    Issue.record("this device served the head its writer was moving")
    await writer.released()
    return
  }
  let local = PairedDevice(id: "iphone_alex", name: "iPhone", publicKey: fixture.localSigningKey.publicKey.rawRepresentation)
  #expect(try refusal.verifiedBody(from: local, to: "ipad_alex", nonceStore: testNonceStore()).reason == .staleHead)
  await writer.released()

  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h1", commits: ["h1"])
  let request = try SyncBundleRequest.signed(plan, from: "ipad_alex", to: "iphone_alex", with: fixture.remoteSigningKey)
  fixture.transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.bundleRequest(request)))
  try await waitUntil { await fixture.recorder.envelopes.contains { if case .bundleManifest = $0 { return true } else { return false } } }
  #expect(repository.bundles.map(\.head) == ["h1"])
  #expect(repository.bundles.allSatisfy { !$0.underLock }, "the bundle was built under the write lock")
#endif
}

// 32f: the peer's signed refusal of this device's request ends the receive with the peer's own
// reason (SyncCoordinator may ask again), never a timeout. One under another key, or one that
// answers another request, is dropped and the receive goes on.
@Test func mobileBluetoothTransportEndsAReceiveWithThePeersSignedRefusalOfItsRequest() async throws {
#if canImport(CoreBluetooth)
  let codec = BluetoothEnvelopeCodec()
  let peerKey = P256.Signing.PrivateKey()
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: peerKey.publicKey.rawRepresentation)
  let recorder = EnvelopeRecorder()
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(),
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { await recorder.record($0) },
    signingPrivateKeyProvider: { P256.Signing.PrivateKey() }
  )
  let plan = SyncBundlePlan(branch: "main", baseCommit: "old-head", headCommit: "new-head", commits: ["new-head"])
  let receiveTask = try await receiveWaitingForBundle(transport, plan: plan, from: peer)
  try await waitUntil { await recorder.envelopes.contains { if case .bundleRequest = $0 { return true } else { return false } } }
  guard case .bundleRequest(let request)? = await recorder.envelopes.first(where: { if case .bundleRequest = $0 { return true } else { return false } }) else {
    Issue.record("Expected the receive to send its signed request")
    return
  }
  let reason = SyncBundleRequestRefusal(reason: .unknownBase, message: "its history no longer holds old-head.")
  let other = try SyncBundleRequest.signed(plan, from: "iphone_alex", to: "ipad_alex", with: P256.Signing.PrivateKey())
  let events = BluetoothProgressLog(transport)
  for forged in [
    try SyncBundleRequests.refusal(reason, answering: request, from: "ipad_alex", with: P256.Signing.PrivateKey()),
    try SyncBundleRequests.refusal(reason, answering: other, from: "ipad_alex", with: peerKey),
  ] {
    transport.handleIncomingEnvelopeData(try codec.encode(.bundleRefusal(forged)))
  }
  try await waitForRefusal(events, count: 2)
  #expect(events.count(.error) == 0)

  transport.handleIncomingEnvelopeData(try codec.encode(.bundleRefusal(try SyncBundleRequests.refusal(reason, answering: request, from: "ipad_alex", with: peerKey))))
  do {
    _ = try await receiveTask.value
    Issue.record("a refused request ended in a bundle")
  } catch let refused as SyncBundleRefused {
    #expect(refused == SyncBundleRefused(reason: .unknownBase, message: "its history no longer holds old-head.", deviceName: "iPad"))
  }
#endif
}

@Test func mobileBluetoothTransportRepliesToInboundBundleRequestWhenIdlePeerHasSignedHeads() async throws {
#if canImport(CoreBluetooth)
  let fixture = try await mobileIdleBundleReplyFixture(
    filePrefix: "poutine-idle-reply",
    requestTimeoutSeconds: 0.1,
    writeLock: NoopRepoWriteLock()
  )
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }

  let (plan, envelopes) = try await requestBundleFromIdleFixture(fixture, afterPassiveContextTimeout: false)

  #expect(await fixture.provider.requestedPlans == [plan])
  #expect(envelopes.contains { envelope in
    if case .heads = envelope { return true }
    return false
  })
  guard case .bundleManifest(let manifest)? = envelopes.first(where: { envelope in
    if case .bundleManifest = envelope { return true }
    return false
  }) else {
    Issue.record("Expected idle peer to answer a bundle request with a signed manifest")
    return
  }
  #expect(manifest.repoId == "vault")
  #expect(manifest.fromDeviceId == "iphone_alex")
  #expect(manifest.recipientKeyId == "ipad_alex")
  #expect(manifest.encryptionAlgorithm == "ChaChaPoly")
  try manifest.validateSecurity(publicKey: fixture.localSigningKey.publicKey)
#endif
}

@Test(.timeLimit(.minutes(1))) func mobileBluetoothTransportRepliesToDelayedInboundBundleRequestAfterPassiveContextTimeout() async throws {
#if canImport(CoreBluetooth)
  let fixture = try await mobileIdleBundleReplyFixture(
    filePrefix: "poutine-delayed-idle-reply",
    requestTimeoutSeconds: 0.05,
    writeLock: NoopRepoWriteLock()
  )
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }

  let (plan, envelopes) = try await requestBundleFromIdleFixture(fixture, afterPassiveContextTimeout: true)

  #expect(await fixture.provider.requestedPlans == [plan])
  #expect(envelopes.contains { envelope in
    if case .bundleManifest = envelope { return true }
    return false
  })
  #expect(!envelopes.contains { envelope in
    if case .syncResult(let result) = envelope {
      return result.status == .error
    }
    return false
  })
#endif
}

@Test func mobileBluetoothTransportPassivelyAppliesInboundBundleBeforeFinalAck() async throws {
#if canImport(CoreBluetooth)
  let passiveRecorder = PassiveBundleApplyRecorder()
  let fixture = try await mobilePassiveBundleExchangeFixture(filePrefix: "poutine-passive-send") { url, manifest, peer in
      await passiveRecorder.record(url: url, manifest: manifest, peer: peer)
      return SyncResult(status: .complete)
  }
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }

  try await sendPassiveBundleThroughFixture(fixture)
  try await waitUntil {
    await fixture.outboundRecorder.envelopes.contains { envelope in
      if case .bundleAck(let ack) = envelope, ack.chunkIndex == BluetoothTransportAck.doneIndex {
        return true
      }
      return false
    }
  }

  let applied = await passiveRecorder.applied
  #expect(applied.count == 1)
  #expect(applied.first?.manifest.headCommit == "iphone-head")
  #expect(applied.first?.peer.id == "iphone_alex")
  #expect(try Data(contentsOf: applied.first?.url ?? fixture.bundleURL) == Data("passive bundle payload".utf8))
  let outbound = await fixture.outboundRecorder.envelopes
  #expect(outbound.contains { envelope in
    if case .syncResult(let result) = envelope, result.status == .complete {
      return true
    }
    return false
  })
  #expect(outbound.contains { envelope in
    if case .bundleAck(let ack) = envelope, ack.chunkIndex == BluetoothTransportAck.doneIndex {
      return true
    }
    return false
  })
  // The final ack goes out three times (a lost write on a real link): wait for all three.
  try await waitUntil {
    await fixture.outboundRecorder.envelopes.filter { envelope in
      if case .bundleAck(let ack) = envelope, ack.chunkIndex == BluetoothTransportAck.doneIndex {
        return true
      }
      return false
    }.count >= 3
  }

  if let doneEnvelope = await fixture.senderRecorder.envelopes.first(where: { envelope in
    if case .bundleDone = envelope { return true }
    return false
  }) {
    fixture.ipadTransport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(doneEnvelope))
  }
  try await waitUntil { await passiveRecorder.applied.count == 1 }
  let afterDuplicateDone = await fixture.outboundRecorder.envelopes
  #expect(!afterDuplicateDone.contains { envelope in
    if case .syncResult(let result) = envelope, result.status == .error {
      return true
    }
    return false
  })
  #endif
}

// A done marker is taken only once every chunk is in. The sender's own signed one before the last
// chunk is a bug on its side (each chunk is acked before the next is sent) and it never resends:
// 32f ends the receive at once and tells the sender why (signed), instead of both timing out;
// 32g sends that error before the receive ends, while the route back to the sender stands.
@Test func mobileBluetoothTransportEndsAReceiveOnTheSendersEarlyDoneMarkerWithASignedError() async throws {
#if canImport(CoreBluetooth)
  let passiveRecorder = PassiveBundleApplyRecorder()
  let fixture = try await mobilePassiveBundleExchangeFixture(filePrefix: "poutine-early-done") { url, manifest, peer in
      await passiveRecorder.record(url: url, manifest: manifest, peer: peer)
      return SyncResult(status: .complete)
  }
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }
  let events = BluetoothProgressLog(fixture.ipadTransport)
  await fixture.outboundRecorder.setProbe { events.count(.error) }

  try await sendPassiveBundleThroughFixture(fixture, earlyDone: true)
  try await waitUntil {
    await fixture.outboundRecorder.envelopes.contains { envelope in
      if case .syncResult(let result) = envelope { return result.status == .error }
      return false
    }
  }

  try await waitUntil { events.count(.error) == 1 }
  #expect(await passiveRecorder.applied.isEmpty)
  let (envelopes, probed) = (await fixture.outboundRecorder.envelopes, await fixture.outboundRecorder.probed)
  let sent = zip(envelopes, probed).compactMap { envelope, errorsBefore -> (SyncResult, Int)? in
    if case .syncResult(let result) = envelope, result.status == .error { return (result, errorsBefore) }
    return nil
  }.first
  // 32g: sent while the receive still stood (and with it the route back), not after it ended.
  #expect(sent?.1 == 0, "the error went out after the receive had ended")
  let error = sent?.0
  #expect(error?.message?.contains("ended its changes after 0 of their") == true, "\(error?.message ?? "nil")")
  #expect(error?.fromDeviceId == "ipad_alex")
  #expect(!(error?.signature.isEmpty ?? true))
#endif
}

// S32b: a chunk is kept only when it is the one the signed manifest names for its index, and a
// done marker only when the sender signed it, so forged chunks around each real one and forged
// done markers after the last are dropped, and the sync completes with the sender's bytes.
@Test func mobileBluetoothTransportDropsForgedChunksAndDoneMarkersAndAppliesTheRealBundle() async throws {
#if canImport(CoreBluetooth)
  let passiveRecorder = PassiveBundleApplyRecorder()
  let appliedBytes = OSAllocatedUnfairLock<Data?>(initialState: nil)
  let fixture = try await mobilePassiveBundleExchangeFixture(filePrefix: "poutine-forged-chunk") { url, manifest, peer in
      let bytes = try? Data(contentsOf: url)
      appliedBytes.withLock { $0 = bytes }
      await passiveRecorder.record(url: url, manifest: manifest, peer: peer)
      return SyncResult(status: .complete)
  }
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }
  let events = BluetoothProgressLog(fixture.ipadTransport)

  try await sendPassiveBundleThroughFixture(fixture, forged: true)
  try await waitUntil { await passiveRecorder.applied.count == 1 }

  let chunkCount = try #require(await passiveRecorder.applied.first?.manifest.chunkCount)
  #expect(chunkCount > 1, "the bundle must span more than one chunk so a forged one lands in the middle")
  #expect(events.count(.envelopeRefused) == chunkCount * 2 + 2)
  #expect(appliedBytes.withLock { $0 } == (try Data(contentsOf: fixture.bundleURL)))
  #expect(await !fixture.outboundRecorder.envelopes.contains { envelope in
    if case .syncResult(let result) = envelope { return result.status == .error }
    return false
  })
#endif
}

// 32h, 32j, S39: a device whose user kept its own history over the peer's ("Keep this device's")
// refuses the peer's push at its manifest: the declined head, a head that moved on when every root
// the manifest names was already declined, and a manifest that names no roots when that history was
// already declined. Its signed refusal answers the manifest with the reason, the manifest is never
// acked (so a real sender sends no chunk), a chunk sent anyway is not taken (the armed chunk fault
// must not fire), and nothing is applied. A moved head that names a new root is taken, as is a
// push when nothing was declined.
// 32i: an undeclined push is acked and its first chunk reaches the armed chunk fault, which drops
// it, so the done marker finds a part missing and nothing is applied. That case fails if the
// chunk fault point is removed, so the declined case's "did not fire" is not vacuous.
// FORK-CHOICE: a kept parked head over a forked one is no declined history: the forked head
// shares this vault's roots, so its push is taken and the import decides (no refusal at the
// manifest, by head or by roots).
@Test(arguments: [
  (record: true, head: "iphone-head", roots: [String](), refused: true, cause: UnrelatedHistoryCause.startedOver),
  (record: false, head: "iphone-head", roots: [String](), refused: false, cause: UnrelatedHistoryCause.startedOver),
  (record: true, head: "iphone-moved", roots: ["iphone-root"], refused: true, cause: UnrelatedHistoryCause.startedOver),
  (record: true, head: "iphone-moved", roots: ["other-root"], refused: false, cause: UnrelatedHistoryCause.startedOver),
  (record: true, head: "iphone-moved", roots: [String](), refused: true, cause: UnrelatedHistoryCause.startedOver),
  (record: true, head: "iphone-head", roots: [String](), refused: false, cause: UnrelatedHistoryCause.forked),
]) func mobileBluetoothTransportRefusesAPushOfADeclinedHistoryAtItsManifest(record: Bool, head: String, roots: [String], refused: Bool, cause: UnrelatedHistoryCause) async throws {
#if canImport(CoreBluetooth)
  let vault = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "ipad-head", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "iphone-head", commits: [])
  )
  defer { try? FileManager.default.removeItem(at: vault.repoPath) }
  if record {
    _ = try UnrelatedHistories.ask(UnrelatedHistoryQuestion(
      id: "iphone_alex", device: "iphone_alex", deviceName: "iPhone", localHead: "ipad-head", incomingHead: "iphone-head",
      incomingRoots: cause == .forked ? [] : ["iphone-root"], cause: cause, askedAt: "2026-10-25T00:00:00Z"
    ), repoPath: vault.repoPath)
    try UnrelatedHistories.settle(id: "iphone_alex", decision: .keepLocal, repoPath: vault.repoPath)
  }
  let applied = SyncFaultInjector(.afterImport)
  let fixture = try await mobilePassiveBundleExchangeFixture(filePrefix: "poutine-declined-push", bundleProvider: vault) { _, _, _ in
    _ = try? applied.check(.afterImport)
    return SyncResult(status: .complete)
  }
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }
  let taken = SyncFaultInjector(.receivedBundleChunk)
  fixture.ipadTransport.faultInjector = taken
  let events = BluetoothProgressLog(fixture.ipadTransport)
  await fixture.outboundRecorder.setProbe { events.count(.error) }

  try await sendPassiveBundleThroughFixture(fixture, head: head, historyRoots: roots)
  // Without the chunk fault an undeclined push is applied, and no error ends it.
  try await waitUntil { events.count(.error) == 1 || !applied.fired.isEmpty }

  let (outbound, probed) = (await fixture.outboundRecorder.envelopes, await fixture.outboundRecorder.probed)
  #expect(taken.fired == (refused ? [] : [.receivedBundleChunk]), "the armed chunk fault fired on a declined push, or not on an undeclined one")
  #expect(applied.fired.isEmpty, "the push was applied")
  guard refused else {
    #expect(events.messages(.envelopeRefused).contains("Injected sync fault at receivedBundleChunk."))
    #expect(outbound.contains { if case .bundleAck = $0 { return true } else { return false } }, "the undeclined manifest was not acked")
    #expect(!outbound.contains { if case .bundleRefusal = $0 { return true } else { return false } }, "the undeclined push was refused")
    return
  }
  let refusalIndex = outbound.firstIndex { if case .bundleRefusal = $0 { return true } else { return false } }
  // Sent while the receive still stood (and with it the route back), not after it ended.
  #expect(refusalIndex.map { probed[$0] } == 0, "the refusal went out after the receive had ended")
  guard let refusalIndex, case .bundleRefusal(let refusal) = outbound[refusalIndex],
        case .bundleManifest(let manifest)? = await fixture.senderRecorder.envelopes.first(where: { if case .bundleManifest = $0 { return true } else { return false } }) else {
    Issue.record("Expected the pushed manifest and its signed refusal")
    return
  }
  let refused = try SyncBundleRequests.refused(refusal, answering: manifest, from: fixture.ipadPeer, to: "iphone_alex", nonceStore: testNonceStore())
  #expect(refused.reason == .declinedHistory)
  #expect(refused.errorDescription?.hasPrefix("iPad did not take this device's changes: its user kept its own history") == true, "\(refused.errorDescription ?? "nil")")
  #expect(!outbound.contains { if case .bundleAck = $0 { return true } else { return false } }, "the declined manifest was acked")
#endif
}

// 32h: the pusher's send ends with the peer's signed refusal of its manifest and the peer's own
// reason, never an ack timeout. One under another key is dropped and the send goes on.
@Test func mobileBluetoothTransportEndsAPushWithThePeersSignedRefusalOfItsManifest() async throws {
#if canImport(CoreBluetooth)
  let codec = BluetoothEnvelopeCodec()
  let peerKey = P256.Signing.PrivateKey()
  let peer = PairedDevice(
    id: "ipad_alex", name: "iPad", publicKey: peerKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation
  )
  let bundleURL = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-refused-push-\(UUID().uuidString).pack")
  try Data("pushed bundle payload".utf8).write(to: bundleURL)
  defer { try? FileManager.default.removeItem(at: bundleURL) }
  let recorder = EnvelopeRecorder()
  let timeouts = ManualBluetoothTimeouts()
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { await recorder.record($0) },
    signingPrivateKeyProvider: { P256.Signing.PrivateKey() },
    keyAgreementPrivateKeyProvider: { P256.KeyAgreement.PrivateKey() },
    timeoutScheduler: timeouts.scheduler
  )
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "iphone-head", commits: ["iphone-head"])
  let ended = SendEnded()
  let send = Task {
    defer { Task { await ended.mark() } }
    try await transport.sendBundle(bundleURL, plan: plan, to: peer)
  }
  try await waitUntil { await recorder.envelopes.contains { if case .bundleManifest = $0 { return true } else { return false } } }
  guard case .bundleManifest(let manifest)? = await recorder.envelopes.first(where: { if case .bundleManifest = $0 { return true } else { return false } }) else {
    Issue.record("Expected the pushed manifest")
    return
  }
  let reason = SyncBundleRequestRefusal(reason: .declinedHistory, message: "its user kept its own history instead of this device's.")
  let events = BluetoothProgressLog(transport)
  transport.handleIncomingEnvelopeData(try codec.encode(.bundleRefusal(try SyncBundleRequests.refusal(reason, answering: manifest, from: "ipad_alex", with: P256.Signing.PrivateKey()))))
  try await waitForRefusal(events)
  #expect(events.count(.error) == 0)

  transport.handleIncomingEnvelopeData(try codec.encode(.bundleRefusal(try SyncBundleRequests.refusal(reason, answering: manifest, from: "ipad_alex", with: peerKey))))
  try await waitUntil { await ended.value }
  // A send the refusal did not end would wait for its manifest ack forever: time it out instead.
  _ = timeouts.fireAll()
  do {
    try await send.value
    Issue.record("a refused push was delivered")
  } catch let refused as SyncBundleRefused {
    #expect(refused == SyncBundleRefused(reason: .declinedHistory, message: "its user kept its own history instead of this device's.", deviceName: "iPad"))
  }
  #expect(!(await recorder.envelopes.contains { if case .bundleChunk = $0 { return true } else { return false } }))
#endif
}

@Test func mobileBluetoothTransportPassivelyReportsInboundBundleFailureBeforeFinalAck() async throws {
#if canImport(CoreBluetooth)
  let fixture = try await mobilePassiveBundleExchangeFixture(filePrefix: "poutine-passive-fail") { _, _, _ in
      SyncResult(status: .error, message: "remote failed applying bundle")
  }
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }

  try await sendPassiveBundleThroughFixture(fixture)
  try await waitUntil {
    await fixture.outboundRecorder.envelopes.contains { envelope in
      if case .bundleAck(let ack) = envelope { return ack.chunkIndex == BluetoothTransportAck.doneIndex }
      return false
    }
  }

  let outbound = await fixture.outboundRecorder.envelopes
  #expect(outbound.contains { envelope in
    if case .syncResult(let result) = envelope {
      return result.status == .error && result.message == "remote failed applying bundle"
    }
    return false
  })
  #expect(outbound.contains { envelope in
    if case .bundleAck(let ack) = envelope, ack.chunkIndex == BluetoothTransportAck.doneIndex {
      return true
    }
    return false
  })
#endif
}

@Test func mobileBluetoothTransportCompletesSendWhenSignedResultArrivesWithoutFinalAck() async throws {
#if canImport(CoreBluetooth)
  let fixture = try await completeResultBundleFixture(filePrefix: "poutine-complete-result")
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }

  try await fixture.transport.sendBundle(fixture.bundleURL, plan: fixture.plan, to: fixture.peer)

  let envelopes = await fixture.sink.envelopes
  #expect(envelopes.contains { envelope in
    if case .bundleDone = envelope { return true }
    return false
  })
#endif
}

@Test(.timeLimit(.minutes(1))) func mobileBluetoothTransportIgnoresRedundantDoneAckAfterSignedResult() async throws {
#if canImport(CoreBluetooth)
  let timeouts = ManualBluetoothTimeouts()
  let fixture = try await completeResultBundleFixture(filePrefix: "poutine-redundant-done-ack", timeoutScheduler: timeouts.scheduler)
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }

  try await fixture.transport.sendBundle(fixture.bundleURL, plan: fixture.plan, to: fixture.peer)

  let headExchange = Task {
    try await fixture.transport.exchangeHeads(SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "iphone-head"]), with: fixture.peer)
  }
  // The redundant done ack and the reply arrive while the exchange waits: once its heads are out
  // (not after a fixed 20 ms, which a loaded machine overran, so the reply came before the wait).
  try await waitUntil {
    await fixture.sink.envelopes.contains { if case .heads = $0 { return true } else { return false } }
  }
  await fixture.sink.deliverStoredDoneAck()
  let remoteHeads = try SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "ipad-head"])
    .signed(with: fixture.remoteSigningKey, recipientKeyId: "iphone_alex")
  fixture.transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.heads(remoteHeads)))

  let result = try await headExchange.value
  #expect(result.heads["main"] == "ipad-head")
#endif
}

@Test func mobileBluetoothTransportClearsLocalReservationAfterSuccessfulBundleSend() async throws {
#if canImport(CoreBluetooth)
  let localSigningKey = P256.Signing.PrivateKey()
  let remoteSigningKey = P256.Signing.PrivateKey()
  let localAgreementKey = P256.KeyAgreement.PrivateKey()
  let remoteAgreementKey = P256.KeyAgreement.PrivateKey()
  let bundleURL = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-send-clears-reservation-\(UUID().uuidString).pack")
  try Data("bundle payload".utf8).write(to: bundleURL)
  defer { try? FileManager.default.removeItem(at: bundleURL) }
  let recorder = AutoAckOutboundEnvelopeSink(remoteSigningKey: remoteSigningKey)
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 32, requestTimeoutSeconds: 0.05),
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-send-clears-reservation-transport-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { envelope in
      await recorder.recordAndAck(envelope)
    },
    signingPrivateKeyProvider: { localSigningKey },
    keyAgreementPrivateKeyProvider: { localAgreementKey }
  )
  await recorder.attach(transport)
  let peer = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: remoteSigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: remoteAgreementKey.publicKey.rawRepresentation
  )
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "iphone-head", commits: ["iphone-head"])

  try await transport.sendBundle(bundleURL, plan: plan, to: peer)

  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "iphone-head"])
  await #expect(throws: SyncProtocolError.timedOut) {
    _ = try await transport.exchangeHeads(localHeads, with: peer)
  }
#endif
}

@Test func mobileBluetoothTransportSendsSignedUnpairNotice() async throws {
#if canImport(CoreBluetooth)
  let localSigningKey = P256.Signing.PrivateKey()
  let remoteSigningKey = P256.Signing.PrivateKey()
  let recorder = EnvelopeRecorder()
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-unpair-send-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { envelope in
      await recorder.record(envelope)
    },
    signingPrivateKeyProvider: { localSigningKey }
  )
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: remoteSigningKey.publicKey.rawRepresentation)

  try await transport.sendUnpairNotice(to: peer, reason: "revoked")

  let envelopes = await recorder.envelopes
  guard case .unpairNotice(let notice) = try #require(envelopes.first) else {
    Issue.record("Expected unpair notice envelope")
    return
  }
  #expect(notice.fromDeviceId == "iphone_alex")
  #expect(notice.toDeviceId == "ipad_alex")
  #expect(notice.reason == "revoked")
  try notice.validateSignature(publicKey: localSigningKey.publicKey)
#endif
}

// N1: the notice's nonce is still known after a restart (a new transport over the same store
// file), so a replayed signed notice is rejected across relaunches.
@Test func mobileBluetoothTransportReceivesSignedUnpairNoticeOnceAcrossAReload() async throws {
#if canImport(CoreBluetooth)
  let localSigningKey = P256.Signing.PrivateKey()
  let remoteSigningKey = P256.Signing.PrivateKey()
  let recorder = UnpairNoticeRecorder()
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: remoteSigningKey.publicKey.rawRepresentation)
  let bundleDirectory = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-unpair-receive-\(UUID().uuidString)", isDirectory: true)
    .appendingPathComponent("incoming-bundles", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: bundleDirectory.deletingLastPathComponent()) }
  let storeURL = bundleDirectory.deletingLastPathComponent().appendingPathComponent("nonces.json")
  func transport() -> CoreBluetoothSyncTransport {
    CoreBluetoothSyncTransport(
      bundleDirectory: bundleDirectory,
      nonceStore: SyncNonceStore(fileURL: storeURL),
      localRepoId: "vault",
      localDeviceId: "iphone_alex",
      pairedPeerProvider: { deviceId in deviceId == peer.id ? peer : nil },
      writeLock: NoopRepoWriteLock(),
      unpairNoticeHandler: { notice, remoteDevice in await recorder.record(notice: notice, device: remoteDevice) },
      signingPrivateKeyProvider: { localSigningKey }
    )
  }
  let notice = try BluetoothUnpairNotice(fromDeviceId: "ipad_alex", toDeviceId: "iphone_alex", reason: "revoked")
    .signed(with: remoteSigningKey)
  let data = try BluetoothEnvelopeCodec().encode(.unpairNotice(notice))
  let first = transport()
  first.handleIncomingEnvelopeData(data)
  try await waitUntil { await recorder.deviceIds == ["ipad_alex"] }
  #expect(await recorder.reasons == ["revoked"])

  let reloaded = transport()
  let events = BluetoothProgressLog(reloaded)
  reloaded.handleIncomingEnvelopeData(data)
  // The transport reports the refusal after it refused, so a replay it took would never report.
  try await waitUntil { events.count(.envelopeRefused) == 1 }
  #expect(await recorder.reasons == ["revoked"])
#endif
}

// A notice refused after its sender became the active peer (here a bad signature) hands that
// back: another paired device's notice right after it is taken, not refused because the
// refused sender still held the transport.
@Test func mobileBluetoothTransportRefusedUnpairNoticeReleasesTheActivePeer() async throws {
#if canImport(CoreBluetooth)
  let iPadSigningKey = P256.Signing.PrivateKey()
  let macSigningKey = P256.Signing.PrivateKey()
  let recorder = UnpairNoticeRecorder()
  let paired = [
    PairedDevice(id: "ipad_alex", name: "iPad", publicKey: iPadSigningKey.publicKey.rawRepresentation),
    PairedDevice(id: "mac_alex", name: "Mac", publicKey: macSigningKey.publicKey.rawRepresentation),
  ]
  let bundleDirectory = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-unpair-refused-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: bundleDirectory) }
  let localSigningKey = P256.Signing.PrivateKey()
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: bundleDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    pairedPeerProvider: { deviceId in paired.first { $0.id == deviceId } },
    writeLock: NoopRepoWriteLock(),
    unpairNoticeHandler: { notice, remoteDevice in await recorder.record(notice: notice, device: remoteDevice) },
    signingPrivateKeyProvider: { localSigningKey }
  )
  let events = BluetoothProgressLog(transport)
  let forged = try BluetoothUnpairNotice(fromDeviceId: "ipad_alex", toDeviceId: "iphone_alex", reason: "forged")
    .signed(with: macSigningKey)
  transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.unpairNotice(forged)))
  try await waitUntil { events.count(.envelopeRefused) == 1 }

  let fromMac = try BluetoothUnpairNotice(fromDeviceId: "mac_alex", toDeviceId: "iphone_alex", reason: "revoked")
    .signed(with: macSigningKey)
  transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.unpairNotice(fromMac)))
  try await waitUntil { await recorder.deviceIds.count + events.count(.envelopeRefused) == 2 }
  #expect(await recorder.deviceIds == ["mac_alex"])
  #expect(events.count(.envelopeRefused) == 1)
  // The refused notice is also told to the app, once, naming its claimed sender.
  #expect(events.count(.unpairNoticeRefused) == 1)
  #expect(events.tokens(.unpairNoticeRefused) == ["ipad_alex"])
#endif
}

// A nearby sender cannot end a sync in progress (S32): after the iPad's signed heads, every
// forged envelope is refused and dropped, and the iPad's own bundle request is still served
// from the same passive context, with no error sent to anyone.
@Test func mobileBluetoothTransportForgedEnvelopesLeaveAPassiveSyncInProgress() async throws {
#if canImport(CoreBluetooth)
  let fixture = try await mobileIdleBundleReplyFixture(filePrefix: "poutine-forged-passive", requestTimeoutSeconds: 0.1, writeLock: NoopRepoWriteLock())
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }
  let events = BluetoothProgressLog(fixture.transport)
  let forged = try forgedEnvelopesAgainstASync(otherDeviceKey: fixture.remoteSigningKey)

  let (_, envelopes) = try await requestBundleFromIdleFixture(fixture, afterPassiveContextTimeout: false) {
    try await deliverForgedEnvelopes(forged, to: fixture.transport, events: events)
  }

  #expect(events.count(.envelopeRefused) == forged.count)
  #expect(events.count(.error) == 0)
  #expect(envelopes.contains { if case .bundleManifest = $0 { return true } else { return false } })
  #expect(!envelopes.contains { if case .syncResult = $0 { return true } else { return false } })
#endif
}

// The same forged envelopes while this device waits for the iPad's heads: none ends the wait,
// and the iPad's signed reply after them completes the exchange.
@Test func mobileBluetoothTransportForgedEnvelopesLeaveAHeadsExchangeInProgress() async throws {
#if canImport(CoreBluetooth)
  final class Box: Sendable {
    private struct State {
      var transport: CoreBluetoothSyncTransport?
      var events: BluetoothProgressLog?
    }
    private let state = Mutex(State())
    var transport: CoreBluetoothSyncTransport? {
      get { state.withLock { $0.transport } }
      set { state.withLock { $0.transport = newValue } }
    }
    var events: BluetoothProgressLog? {
      get { state.withLock { $0.events } }
      set { state.withLock { $0.events = newValue } }
    }
  }
  let localKey = P256.Signing.PrivateKey()
  let remoteKey = P256.Signing.PrivateKey()
  let forged = try forgedEnvelopesAgainstASync(otherDeviceKey: remoteKey)
  let reply = try BluetoothEnvelopeCodec().encode(.heads(
    SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "remote-head"]).signed(with: remoteKey, recipientKeyId: "iphone_alex")
  ))
  let box = Box()
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    pairedPeerProvider: { deviceId in PairedDevice(id: deviceId, name: "Paired", publicKey: remoteKey.publicKey.rawRepresentation) },
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { envelope in
      guard case .heads = envelope, let transport = box.transport, let events = box.events else { return }
      try await deliverForgedEnvelopes(forged, to: transport, events: events)
      transport.handleIncomingEnvelopeData(reply)
    },
    signingPrivateKeyProvider: { localKey },
    timeoutScheduler: ManualBluetoothTimeouts().scheduler
  )
  box.events = BluetoothProgressLog(transport)
  box.transport = transport
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: remoteKey.publicKey.rawRepresentation)
  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])

  #expect(try await transport.exchangeHeads(localHeads, with: peer).heads["main"] == "remote-head")
  #expect(box.events?.count(.envelopeRefused) == forged.count)
  #expect(box.events?.count(.error) == 0)
#endif
}

// A local send holds its peer from the start, before anything is in flight: another paired
// device's signed heads in that window are refused, not answered, and do not take the transport.
@Test func mobileBluetoothTransportRefusesAnotherPeersHeadsWhileALocalSendHoldsItsPeer() async throws {
#if canImport(CoreBluetooth)
  final class FirstCallGate: Sendable {
    let entered = OnceGate()
    let release = DispatchSemaphore(value: 0)
    private struct State {
      var calls = 0
    }
    private let state = Mutex(State())
    func pass() {
      let first = state.withLock { s in s.calls += 1; return s.calls == 1 }
      guard first else { return }
      entered.open()
      release.wait()
    }
  }
  let localKey = P256.Signing.PrivateKey()
  let otherKey = P256.Signing.PrivateKey()
  let gate = FirstCallGate()
  let recorder = RecordingOutboundEnvelopeSink()
  let timeouts = ManualBluetoothTimeouts()
  let bundleURL = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-held-peer-\(UUID().uuidString).pack")
  try Data("bundle payload".utf8).write(to: bundleURL)
  defer { try? FileManager.default.removeItem(at: bundleURL) }
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    headProvider: StaticSyncHeadProvider(heads: SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])),
    pairedPeerProvider: { deviceId in PairedDevice(id: deviceId, name: "Other", publicKey: otherKey.publicKey.rawRepresentation) },
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { envelope in await recorder.record(envelope) },
    signingPrivateKeyProvider: {
      gate.pass()
      return localKey
    },
    keyAgreementPrivateKeyProvider: { P256.KeyAgreement.PrivateKey() },
    timeoutScheduler: timeouts.scheduler
  )
  let events = BluetoothProgressLog(transport)
  let peer = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation,
    keyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation
  )
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "head-a", commits: ["head-a"])
  let send = Task { try await transport.sendBundle(bundleURL, plan: plan, to: peer) }
  // The send holds ipad_alex and waits in its signing key; nothing of it is in flight yet.
  await gate.entered.wait()
  let otherHeads = try SyncHeadSummary(repoId: "vault", deviceId: "iphone_other", heads: ["main": "other-head"])
    .signed(with: otherKey, recipientKeyId: "iphone_alex")
  transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.heads(otherHeads)))
  let headsReplies: @Sendable () async -> Int = { await recorder.envelopes.filter { if case .heads = $0 { return true } else { return false } }.count }
  try await waitUntil { await headsReplies() > 0 || events.count(.envelopeRefused) > 0 }
  gate.release.signal()

  #expect(await headsReplies() == 0)
  #expect(events.count(.envelopeRefused) == 1)
  try await waitUntil { await recorder.envelopes.contains { if case .bundleManifest(let manifest) = $0 { return manifest.recipientKeyId == "ipad_alex" } else { return false } } }
  try await waitUntil { timeouts.pendingCount >= 1 }
  _ = timeouts.fireAll()
  _ = try? await send.value
#endif
}

@Test func mobileBluetoothTransportRejectsOversizedOutgoingBundleBeforeSend() async throws {
#if canImport(CoreBluetooth)
  let localSigningKey = P256.Signing.PrivateKey()
  let remoteSigningKey = P256.Signing.PrivateKey()
  let localAgreementKey = P256.KeyAgreement.PrivateKey()
  let remoteAgreementKey = P256.KeyAgreement.PrivateKey()
  let bundleURL = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-oversized-outgoing-\(UUID().uuidString).pack")
  try Data(repeating: 0x41, count: 9).write(to: bundleURL)
  defer { try? FileManager.default.removeItem(at: bundleURL) }
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 4, requestTimeoutSeconds: 1, maxBundleBytes: 8),
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-oversized-outgoing-transport-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in
      Issue.record("Oversized bundle should fail before any envelope is sent")
    },
    signingPrivateKeyProvider: { localSigningKey },
    keyAgreementPrivateKeyProvider: { localAgreementKey }
  )
  let peer = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: remoteSigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: remoteAgreementKey.publicKey.rawRepresentation
  )
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "iphone-head", commits: ["iphone-head"])

  await #expect(throws: SyncProtocolError.insecureManifest("bundle exceeds configured size limit")) {
    try await transport.sendBundle(bundleURL, plan: plan, to: peer)
  }
#endif
}

@Test func mobileBluetoothTransportClearsLocalReservationAfterPreflightBundleFailure() async throws {
#if canImport(CoreBluetooth)
  let localSigningKey = P256.Signing.PrivateKey()
  let remoteSigningKey = P256.Signing.PrivateKey()
  let bundleURL = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-preflight-failure-\(UUID().uuidString).pack")
  try Data("bundle payload".utf8).write(to: bundleURL)
  defer { try? FileManager.default.removeItem(at: bundleURL) }
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 32, requestTimeoutSeconds: 0.05),
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-preflight-failure-transport-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in },
    signingPrivateKeyProvider: { localSigningKey }
  )
  let peer = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: remoteSigningKey.publicKey.rawRepresentation
  )
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "iphone-head", commits: ["iphone-head"])

  await #expect(throws: SyncProtocolError.invalidEnvelope) {
    try await transport.sendBundle(bundleURL, plan: plan, to: peer)
  }

  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])
  await #expect(throws: SyncProtocolError.timedOut) {
    _ = try await transport.exchangeHeads(localHeads, with: peer)
  }
#endif
}

@Test func mobileBluetoothTransportEmitsConnectedPeerIdAfterPassiveSignedHeads() async throws {
#if canImport(CoreBluetooth)
  let localSigningKey = P256.Signing.PrivateKey()
  let remoteSigningKey = P256.Signing.PrivateKey()
  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])
  let recorder = RecordingSyncTransportEventSink()
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-passive-peer-event-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    headProvider: StaticSyncHeadProvider(heads: localHeads),
    pairedPeerProvider: { deviceId in
      PairedDevice(id: deviceId, name: "iPad", publicKey: remoteSigningKey.publicKey.rawRepresentation)
    },
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in },
    signingPrivateKeyProvider: { localSigningKey }
  )
  transport.eventSink = { kind, token, message in
    Task {
      await recorder.record(kind: kind, token: token, message: message)
    }
  }
  let codec = BluetoothEnvelopeCodec()
  let remoteHeads = try SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "remote-head"])
    .signed(with: remoteSigningKey, recipientKeyId: "iphone_alex")

  transport.handleIncomingEnvelopeData(try codec.encode(.heads(remoteHeads)))

  try await waitUntil { await recorder.contains(kind: .peerConnected, token: "ipad_alex") }
#endif
}

@Test func mobileBluetoothTransportDoesNotEmitDuplicateStartedEvents() async throws {
#if canImport(CoreBluetooth)
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("poutine-start-event-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in }
  )
  // start() calls the sink before it returns, and the log records in the call: exact counts.
  let events = BluetoothProgressLog(transport)

  try transport.start()
  #expect(events.count(.started) == 1)
  try transport.start()
  try transport.start()
  #expect(events.count(.started) == 1)
#endif
}

@Test func mobileBluetoothTransportRejectsPeerSwitchDuringActiveBundleSend() async throws {
#if canImport(CoreBluetooth)
  let fixture = try activeBundleSendFixture(filePrefix: "poutine-active-peer")
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }
  let secondPeerSigningKey = P256.Signing.PrivateKey()
  let secondPeerAgreementKey = P256.KeyAgreement.PrivateKey()
  let secondPeer = PairedDevice(
    id: "iphone_other",
    name: "Other iPhone",
    publicKey: secondPeerSigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: secondPeerAgreementKey.publicKey.rawRepresentation
  )
  try await expectExchangeRefusedDuringActiveSend(fixture, exchangeWith: secondPeer)
#endif
}

@Test func mobileBluetoothTransportRejectsOverlappingSessionForSamePeer() async throws {
#if canImport(CoreBluetooth)
  let fixture = try activeBundleSendFixture(filePrefix: "poutine-overlap")
  defer { try? FileManager.default.removeItem(at: fixture.bundleURL) }
  try await expectExchangeRefusedDuringActiveSend(fixture, exchangeWith: fixture.peer)
#endif
}

/// A manifest from another base never answers the request. (Another head from the same base is
/// one range of a split, SY5, and is accepted: SyncBundleRangesTests.)
@Test func mobileBluetoothTransportRejectsBundleManifestFromADifferentBase() async throws {
#if canImport(CoreBluetooth)
  let codec = BluetoothEnvelopeCodec()
  let peerPrivateKey = P256.Signing.PrivateKey()
  let remoteDevice = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: peerPrivateKey.publicKey.rawRepresentation
  )
  let bundleDirectory = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-wrong-head-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: bundleDirectory) }
  let transport = silentBluetoothTransport(bundleDirectory: bundleDirectory)
  let expectedPlan = SyncBundlePlan(
    branch: "main",
    baseCommit: "base",
    headCommit: "expected-head",
    commits: ["expected-head"]
  )
  let receiveTask = try await receiveWaitingForBundle(transport, plan: expectedPlan, from: remoteDevice)

  let manifest = try BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: "other-base",
    headCommit: "wrong-head",
    byteLength: 0,
    chunkCount: 0,
    sha256: BundleChunk.sha256Hex(Data()),
    nonce: Data("123456789012".utf8),
    senderKeyId: "ipad_alex",
    recipientKeyId: "iphone_alex"
  ).signed(with: peerPrivateKey)

  transport.handleIncomingEnvelopeData(try codec.encode(.bundleManifest(manifest)))

  await #expect(throws: SyncProtocolError.invalidEnvelope) {
    _ = try await receiveTask.value
  }
#endif
}

@Test func mobileBluetoothTransportRejectsExpiredBundleManifest() async throws {
#if canImport(CoreBluetooth)
  let codec = BluetoothEnvelopeCodec()
  let peerPrivateKey = P256.Signing.PrivateKey()
  let remoteDevice = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: peerPrivateKey.publicKey.rawRepresentation
  )
  let timeouts = ManualBluetoothTimeouts()
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in },
    signingPrivateKeyProvider: { P256.Signing.PrivateKey() },
    timeoutScheduler: timeouts.scheduler
  )
  let expectedPlan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "expected-head", commits: ["expected-head"])
  let receiveTask = try await receiveWaitingForBundle(transport, plan: expectedPlan, from: remoteDevice)

  let manifest = try BundleManifest(
    bundleId: "bundle_expired",
    repoId: "vault",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: nil,
    headCommit: "expected-head",
    byteLength: 0,
    chunkCount: 0,
    sha256: BundleChunk.sha256Hex(Data()),
    nonce: Data("123456789012".utf8),
    senderKeyId: "ipad_alex",
    recipientKeyId: "iphone_alex",
    createdAt: Date(timeIntervalSinceNow: -300),
    expiresAt: Date(timeIntervalSinceNow: -120)
  ).signed(with: peerPrivateKey)

  // An expired manifest may be anyone's replay, so it is dropped and the receive goes on.
  try await expectDroppedWhileReceiving(
    try codec.encode(.bundleManifest(manifest)),
    transport: transport,
    timeouts: timeouts,
    receiveTask: receiveTask,
    reason: SyncProtocolError.insecureManifest("manifest is expired").errorDescription
  )
#endif
}

@Test func mobileBluetoothTransportRejectsOversizedBundleManifestBeforeAck() async throws {
#if canImport(CoreBluetooth)
  let codec = BluetoothEnvelopeCodec()
  let peerPrivateKey = P256.Signing.PrivateKey()
  let remoteDevice = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: peerPrivateKey.publicKey.rawRepresentation
  )
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 4, requestTimeoutSeconds: 1, maxBundleBytes: 4),
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in },
    signingPrivateKeyProvider: { P256.Signing.PrivateKey() },
    // Only the manifest ends the receive: its 1 s timeout never fires on a loaded machine.
    timeoutScheduler: ManualBluetoothTimeouts().scheduler
  )
  let expectedPlan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "expected-head", commits: ["expected-head"])
  let receiveTask = try await receiveWaitingForBundle(transport, plan: expectedPlan, from: remoteDevice)

  let manifest = try BundleManifest(
    bundleId: "bundle_oversized",
    repoId: "vault",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: nil,
    headCommit: "expected-head",
    byteLength: 5,
    chunkCount: 2,
    sha256: BundleChunk.sha256Hex(Data("12345".utf8)),
    chunkSha256s: [BundleChunk.sha256Hex(Data("123".utf8)), BundleChunk.sha256Hex(Data("45".utf8))],
    nonce: Data("123456789012".utf8),
    senderKeyId: "ipad_alex",
    recipientKeyId: "iphone_alex"
  ).signed(with: peerPrivateKey)

  transport.handleIncomingEnvelopeData(try codec.encode(.bundleManifest(manifest)))

  await #expect(throws: SyncProtocolError.insecureManifest("bundle exceeds configured size limit")) {
    _ = try await receiveTask.value
  }
#endif
}

@Test func mobileBluetoothTransportRejectsBundleChunkBeforeManifestAck() async throws {
#if canImport(CoreBluetooth)
  let bundleDirectory = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-chunk-before-manifest-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: bundleDirectory) }
  let timeouts = ManualBluetoothTimeouts()
  let transport = silentBluetoothTransport(bundleDirectory: bundleDirectory, timeoutScheduler: timeouts.scheduler)
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "remote-head", commits: ["remote-head"])
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation)
  let receiveTask = try await receiveWaitingForBundle(transport, plan: plan, from: peer)

  // A chunk with no manifest is dropped and the receive goes on.
  let chunk = BundleChunk(bundleId: "bundle_without_manifest", chunkIndex: 0, totalChunks: 1, payload: Data("data".utf8))
  try await expectDroppedWhileReceiving(
    try BluetoothEnvelopeCodec().encode(.bundleChunk(chunk)),
    transport: transport,
    timeouts: timeouts,
    receiveTask: receiveTask,
    reason: SyncProtocolError.invalidEnvelope.errorDescription
  )
#endif
}

@Test func bundleReassemblerRequiresSignedManifestAndChecksChunkIntegrity() throws {
  let privateKey = P256.Signing.PrivateKey()
  let fixture = try signedBundlePayloadFixture(payload: Data("hello world".utf8), nonce: "nonce", privateKey: privateKey)

  #expect(try BundleReassembler.reassemble(manifest: fixture.manifest, chunks: [fixture.chunk]) == fixture.payload)

  var badChunk = fixture.chunk
  badChunk.payload = Data("changed".utf8)
  #expect(throws: SyncProtocolError.invalidChunk(0)) {
    _ = try BundleReassembler.reassemble(manifest: fixture.manifest, chunks: [badChunk])
  }
}

@Test func receivedBundleStoreValidatesManifestAgainstPairedPeerKey() async throws {
  let directory = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-received-bundle-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: directory) }
  let store = ReceivedBundleStore(directory: directory)
  let privateKey = P256.Signing.PrivateKey()
  let fixture = try signedBundlePayloadFixture(payload: Data("paired bundle".utf8), privateKey: privateKey)

  let url = try await store.write(
    manifest: fixture.manifest,
    chunks: [fixture.chunk],
    pairedPublicKey: privateKey.publicKey.rawRepresentation
  )
  #expect(try Data(contentsOf: url) == fixture.payload)

  do {
    _ = try await store.write(
      manifest: fixture.manifest,
      chunks: [fixture.chunk],
      pairedPublicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation
    )
    Issue.record("Expected invalid peer signature to be rejected")
  } catch let error as SyncProtocolError {
    #expect(error == .invalidSignature)
  } catch {
    Issue.record("Expected SyncProtocolError.invalidSignature, got \(error)")
  }
}

@Test func gitRefPolicySanitizesDeviceBranchesAndExcludesSQLiteIndexFiles() {
  #expect(GitRefPolicy.deviceBranch(deviceId: "ipad alex") == "main")
  #expect(GitRefPolicy.deviceBranch(deviceId: "../") == "main")
  #expect(!GitRefPolicy.isSyncablePath(".poutine/bootstrap.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/index.sqlite"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/logs/2026-05-25.log"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/usage/usage-2026-05.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/cache/model-warmup.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/diagnostics/sync.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/sync/pairing-trust.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/sync/conflicts/ipad_tasks_shared.toml.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/incoming-bundles/incoming.bundle"))
  #expect(!GitRefPolicy.isSyncablePath("logs/2026-05-25.log"))
  #expect(!GitRefPolicy.isSyncablePath("usage/usage-2026-05.json"))
  #expect(!GitRefPolicy.isSyncablePath("cache/search.json"))
  #expect(!GitRefPolicy.isSyncablePath("diagnostics/export.json"))
  #expect(!GitRefPolicy.isSyncablePath("warmup/model.json"))
  #expect(!GitRefPolicy.isSyncablePath("sync-temp/incoming.bundle"))
  #expect(!GitRefPolicy.isSyncablePath("settings/app-settings.json"))
  #expect(!GitRefPolicy.isSyncablePath("settings/session-state.json"))
  #expect(GitRefPolicy.isSyncablePath("settings/settings.yaml"))
  #expect(!GitRefPolicy.isSyncablePath("cache/search.sqlite-wal"))
  #expect(GitRefPolicy.isSyncablePath("task/task_1.toml"))
}

@Test func structuredMergeAutoMergesDifferentFields() {
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeStructuredFields(
    path: "task/task_1.toml",
    objectType: "task",
    base: ["title": "A", "status": "New"],
    ours: ["title": "B", "status": "New"],
    theirs: ["title": "A", "status": "Done"]
  )
  #expect(result == .merged(["title": "B", "status": "Done"]))
}

@Test func structuredMergeUsesNewestUpdatedAt() {
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeStructuredFields(
    path: "task/task_1.toml",
    objectType: "task",
    base: ["updatedAt": "2026-01-01T00:00:00.000Z"],
    ours: ["updatedAt": "2026-01-02T00:00:00.000Z"],
    theirs: ["updatedAt": "2026-01-03T00:00:00.000Z"]
  )
  #expect(result == .merged(["updatedAt": "2026-01-03T00:00:00.000Z"]))
}

@Test func structuredMergeReportsSameFieldConflict() {
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeStructuredFields(
    path: "task/task_1.toml",
    objectType: "task",
    base: ["title": "A"],
    ours: ["title": "B"],
    theirs: ["title": "C"]
  )
  guard case .conflicted(let conflicts) = result else {
    Issue.record("Expected conflict result")
    return
  }
  #expect(conflicts.count == 1)
  #expect(conflicts[0].field == "title")
  #expect(conflicts[0].baseValue == "A")
}

@Test func workspaceObjectMergeMergesMarkdownFrontmatterAndBodyWithoutMarkers() {
  let base = """
  +++
  format = "poutine.note.v1"
  id = "note_1"
  createdAt = 2026-01-01T00:00:00.000Z
  updatedAt = 2026-01-01T00:00:00.000Z
  pinned = false
  projectId = "project_a"
  +++
  first
  middle
  last

  """
  let ours = base
    .replacingOccurrences(of: "projectId = \"project_a\"", with: "projectId = \"project_b\"")
    .replacingOccurrences(of: "first", with: "first local")
    .replacingOccurrences(of: "updatedAt = 2026-01-01T00:00:00.000Z", with: "updatedAt = 2026-01-02T00:00:00.000Z")
  let theirs = base
    .replacingOccurrences(of: "last", with: "last remote")
    .replacingOccurrences(of: "updatedAt = 2026-01-01T00:00:00.000Z", with: "updatedAt = 2026-01-03T00:00:00.000Z")

  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeWorkspaceObject(path: "note/note_1.md", objectType: "note", base: base, ours: ours, theirs: theirs)
  guard case .merged(let merged) = result else {
    Issue.record("Expected clean markdown merge")
    return
  }
  #expect(merged.contains("projectId = \"project_b\""))
  #expect(merged.contains("updatedAt = 2026-01-03T00:00:00.000Z"))
  #expect(merged.contains("first local\nmiddle\nlast remote"))
  #expect(!merged.contains("<<<<<<<"))
}

@Test func workspaceObjectMergeReportsMarkdownBodyConflictWithoutMarkers() {
  let base = """
  +++
  format = "poutine.note.v1"
  id = "note_1"
  createdAt = 2026-01-01T00:00:00.000Z
  updatedAt = 2026-01-01T00:00:00.000Z
  pinned = false
  +++
  body

  """
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeWorkspaceObject(
    path: "note/note_1.md",
    objectType: "note",
    base: base,
    ours: base.replacingOccurrences(of: "body", with: "local body"),
    theirs: base.replacingOccurrences(of: "body", with: "remote body")
  )
  guard case .conflicted(let conflicts) = result else {
    Issue.record("Expected markdown body conflict")
    return
  }
  #expect(conflicts.map(\.field).contains("$body"))
  #expect(!conflicts.map { $0.localValue ?? "" }.joined(separator: "\n").contains("<<<<<<<"))
  #expect(!conflicts.map { $0.remoteValue ?? "" }.joined(separator: "\n").contains("<<<<<<<"))
}

@Test func structuredGitConflictResolverWritesMergedTomlWhenFieldsDoNotConflict() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-structured-conflict-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let taskURL = root.appendingPathComponent("task/task_1.toml")
  try FileManager.default.createDirectory(at: taskURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("title = \"Local\"\nstatus = \"Todo\"\n".utf8).write(to: taskURL)

  PoutineMobileJSRuntime.install()
  let resolver = StructuredPoutineGitConflictResolver()
  let unresolved = try await resolver.resolveConflicts(
    repoPath: root,
    branch: "refs/remotes/deviceA/main",
    nativeConflicts: [
      ConflictRecord(
        id: "task/task_1.toml",
        path: "task/task_1.toml",
        objectType: "task",
        baseValue: "title = \"Original\"\nstatus = \"Todo\"\n",
        localValue: "title = \"Local\"\nstatus = \"Todo\"\n",
        remoteValue: "title = \"Original\"\nstatus = \"Done\"\n"
      )
    ]
  ).unresolved

  #expect(unresolved.isEmpty)
  let merged = try String(contentsOf: taskURL, encoding: .utf8)
  #expect(merged.contains("title = \"Local\""))
  #expect(merged.contains("status = \"Done\""))
}

@Test func structuredGitConflictResolverReturnsFieldConflictsForSameFieldEdits() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-structured-conflict-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let taskURL = root.appendingPathComponent("task/task_1.toml")
  try FileManager.default.createDirectory(at: taskURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("title = \"Local\"\n".utf8).write(to: taskURL)

  PoutineMobileJSRuntime.install()
  let resolver = StructuredPoutineGitConflictResolver()
  let unresolved = try await resolver.resolveConflicts(
    repoPath: root,
    branch: "refs/remotes/deviceA/main",
    nativeConflicts: [
      ConflictRecord(
        id: "task/task_1.toml",
        path: "task/task_1.toml",
        objectType: "task",
        baseValue: "title = \"Original\"\n",
        localValue: "title = \"Local\"\n",
        remoteValue: "title = \"Remote\"\n"
      )
    ]
  ).unresolved

  #expect(unresolved.count == 1)
  #expect(unresolved[0].path == "task/task_1.toml")
  #expect(unresolved[0].field == "title")
  #expect(unresolved[0].baseValue == "\"Original\"")
  #expect(unresolved[0].localValue == "\"Local\"")
  #expect(unresolved[0].remoteValue == "\"Remote\"")
}

@Test func structuredGitConflictResolverProducesFieldDetailForAddAddConflict() async throws {
  // Both devices created the object independently (no common ancestor → baseValue
  // nil). The resolver must still produce per-field detail, not one opaque
  // whole-object conflict — identical fields auto-merge, divergent ones conflict.
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-addadd-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let personURL = root.appendingPathComponent("person/person_alex_b.toml")
  try FileManager.default.createDirectory(at: personURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("name = \"Alex\"\nrole = \"Local\"\n".utf8).write(to: personURL)

  PoutineMobileJSRuntime.install()
  let resolver = StructuredPoutineGitConflictResolver()
  let unresolved = try await resolver.resolveConflicts(
    repoPath: root,
    branch: "refs/remotes/deviceA/main",
    nativeConflicts: [
      ConflictRecord(
        id: "person/person_alex_b.toml",
        path: "person/person_alex_b.toml",
        objectType: "person",
        baseValue: nil, // add/add: no common ancestor
        localValue: "name = \"Alex\"\nrole = \"Local\"\n",
        remoteValue: "name = \"Alex\"\nrole = \"Remote\"\n"
      )
    ]
  ).unresolved

  // `name` is identical → auto-merged; only `role` is a field-level conflict.
  #expect(unresolved.count == 1)
  #expect(unresolved[0].field == "role")
  #expect(unresolved[0].localValue == "\"Local\"")
  #expect(unresolved[0].remoteValue == "\"Remote\"")
}

@Test func resolverAppliesRecordedResolutionInsteadOfConflicting() async throws {
  // B1: a peer already resolved this exact conflict (recorded in the synced store),
  // so the resolver must auto-apply that decision rather than re-surface a conflict.
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("b1-apply-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let taskURL = root.appendingPathComponent("task/t.toml")
  try FileManager.default.createDirectory(at: taskURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("title = \"L\"\n".utf8).write(to: taskURL)

  // Record: this conflict resolves to the remote value "R".
  var store = ConflictResolutionStore()
  let key = ConflictResolutionStore.key(objectPath: "task/t.toml", field: "title", local: "\"L\"", remote: "\"R\"")
  store.put(ConflictResolutionRecord(objectPath: "task/t.toml", field: "title", resolvedValue: "\"R\"", decision: "keepRemote", deviceId: "A", at: "2026-06-15T10:00:00Z"), forKey: key)
  try store.save(repoPath: root)

  PoutineMobileJSRuntime.install()
  let resolver = StructuredPoutineGitConflictResolver()
  let unresolved = try await resolver.resolveConflicts(
    repoPath: root, branch: "refs/remotes/deviceA/main",
    nativeConflicts: [ConflictRecord(id: "task/t.toml", path: "task/t.toml", objectType: "task",
      baseValue: "title = \"Base\"\n", localValue: "title = \"L\"\n", remoteValue: "title = \"R\"\n")]
  ).unresolved
  #expect(unresolved.isEmpty) // auto-resolved via the recorded decision
  #expect((try String(contentsOf: taskURL, encoding: .utf8)).contains("\"R\""))
}

@Test func concurrentResolutionsOfSameConflictConvergeToOneWinner() async throws {
  // B1 oscillation, the real case: two devices resolve the SAME field conflict
  // DIFFERENTLY at the same instant. After syncing, BOTH must apply the SAME
  // deterministic winner (here the (at,deviceId) tiebreak → higher deviceId "B"),
  // with no flapping — regardless of which device's local/remote orientation.
  func encoded(_ store: ConflictResolutionStore) -> String {
    do {
      return fixtureUTF8String(try JSONEncoder().encode(store))
    } catch {
      preconditionFailure("Unable to encode fixture conflict resolution store: \(error)")
    }
  }
  // Both devices key the same divergent pair the same way (order-independent).
  let key = ConflictResolutionStore.key(objectPath: "task/t.toml", field: "title", local: "\"L\"", remote: "\"R\"")
  var storeA = ConflictResolutionStore()
  storeA.put(ConflictResolutionRecord(objectPath: "task/t.toml", field: "title", resolvedValue: "\"R\"", decision: "keepRemote", deviceId: "A", at: "2026-06-15T10:00:00Z"), forKey: key)
  var storeB = ConflictResolutionStore()
  storeB.put(ConflictResolutionRecord(objectPath: "task/t.toml", field: "title", resolvedValue: "\"L\"", decision: "keepLocal", deviceId: "B", at: "2026-06-15T10:00:00Z"), forKey: key)
  // Tie on `at` → higher deviceId "B" wins → both converge to "L".

  func resolvedTitle(localStore: ConflictResolutionStore, remoteStore: ConflictResolutionStore,
                     localBody: String, remoteBody: String) async throws -> String {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("b1-conv-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let taskURL = root.appendingPathComponent("task/t.toml")
    try FileManager.default.createDirectory(at: taskURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data((localBody + "\n").utf8).write(to: taskURL)
    // This device's side of each conflict is on disk, as the merge leaves it.
    let storeURL = root.appendingPathComponent(ConflictResolutionStore.relativePath)
    try FileManager.default.createDirectory(at: storeURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    let localStoreText = encoded(localStore)
    try Data(localStoreText.utf8).write(to: storeURL)
    PoutineMobileJSRuntime.install()
    let resolver = StructuredPoutineGitConflictResolver()
    _ = try await resolver.resolveConflicts(
      repoPath: root, branch: "main",
      nativeConflicts: [
        ConflictRecord(id: ConflictResolutionStore.relativePath, path: ConflictResolutionStore.relativePath, objectType: "json",
          baseValue: encoded(ConflictResolutionStore()), localValue: localStoreText, remoteValue: encoded(remoteStore)),
        ConflictRecord(id: "task/t.toml", path: "task/t.toml", objectType: "task",
          baseValue: "title = \"Base\"\n", localValue: localBody + "\n", remoteValue: remoteBody + "\n"),
      ]
    )
    return try String(contentsOf: taskURL, encoding: .utf8)
  }

  // Device A's orientation (local=A, remote=B) and device B's (local=B, remote=A).
  let onA = try await resolvedTitle(localStore: storeA, remoteStore: storeB, localBody: "title = \"L\"", remoteBody: "title = \"R\"")
  let onB = try await resolvedTitle(localStore: storeB, remoteStore: storeA, localBody: "title = \"R\"", remoteBody: "title = \"L\"")
  #expect(onA.contains("\"L\"")) // deterministic winner
  #expect(onB.contains("\"L\"")) // same winner on the other device → converged
}

@Test func autoMergeIsOrientationAndClockSkewIndependent() async throws {
  // B3: the auto-merge is a pure function of (base, ours, theirs). Swapping the two
  // sides (the only thing that differs between the two devices computing the merge)
  // yields the SAME merged field values and the SAME set of surfaced conflicts —
  // i.e. no device's wall-clock can change the outcome.
  let base: [String: String] = ["title": "\"Base\"", "priority": "\"low\"", "updatedAt": "\"2026-06-15T09:00:00Z\"", "tags": "[\"a\"]"]
  // ours: title changed, updatedAt bumped, tag added. theirs: priority changed (divergent
  // from ours on no field except via base), updatedAt older, different tag added.
  let ours: [String: String] = ["title": "\"Mine\"", "priority": "\"low\"", "updatedAt": "\"2026-06-15T11:00:00Z\"", "tags": "[\"a\", \"x\"]"]
  let theirs: [String: String] = ["title": "\"Base\"", "priority": "\"high\"", "updatedAt": "\"2026-06-15T10:00:00Z\"", "tags": "[\"a\", \"y\"]"]

  // Both orientations auto-merge cleanly (title from the changed side, priority from the
  // changed side, tags union, updatedAt = the deterministic max), and agree on every field.
  guard let (f, s) = mergedStructuredFieldsBothOrientations(
    base: base,
    ours: ours,
    theirs: theirs,
    failureMessage: "expected clean auto-merge in both orientations"
  ) else { return }
  #expect(f["title"] == "\"Mine\"" && s["title"] == "\"Mine\"")
  #expect(f["priority"] == "\"high\"" && s["priority"] == "\"high\"")
  #expect(f["updatedAt"] == "\"2026-06-15T11:00:00Z\"" && s["updatedAt"] == "\"2026-06-15T11:00:00Z\"") // max, skew-immune
  #expect(f["tags"] == s["tags"]) // tag union identical regardless of orientation
}

@Test func divergentCreatedAtAutoMergesToTheEarliestNeverConflicts() throws {
  // createdAt is the moment the object first existed on any device → the EARLIEST wins
  // deterministically (mirror of updatedAt's latest-wins), so it never surfaces a conflict
  // even when both sides differ and neither matches the base.
  let base: [String: String] = ["createdAt": "\"2026-06-15T10:00:00Z\""]
  let ours: [String: String] = ["createdAt": "\"2026-06-15T09:00:00Z\""] // earlier
  let theirs: [String: String] = ["createdAt": "\"2026-06-15T11:00:00Z\""]
  guard let (f, s) = mergedStructuredFieldsBothOrientations(
    base: base,
    ours: ours,
    theirs: theirs,
    failureMessage: "createdAt should auto-merge, not conflict"
  ) else { return }
  #expect(f["createdAt"] == "\"2026-06-15T09:00:00Z\"")
  #expect(s["createdAt"] == "\"2026-06-15T09:00:00Z\"") // earliest, orientation-independent
}

@Test func mergesNestedTomlTableFields() throws {
  // B5: nested [table] sections merge per-field instead of conflicting wholesale.
  let base = """
  title = "T"
  [meta]
  color = "red"
  size = "M"
  """
  let ours = """
  title = "T"
  [meta]
  color = "blue"
  size = "M"
  """
  let theirs = """
  title = "T"
  [meta]
  color = "red"
  size = "L"
  """
  // ours changed meta.color, theirs changed meta.size → both auto-merge, no conflict.
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeWorkspaceObject(path: "task/t.toml", objectType: "task", base: base, ours: ours, theirs: theirs)
  guard case let .merged(text) = result else { Issue.record("expected clean nested merge, got \(result)"); return }
  #expect(text.contains("color = \"blue\""))
  #expect(text.contains("size = \"L\""))
  #expect(text.contains("[meta]"))
}

@Test func numericFormatDifferencesAreNotAConflict() throws {
  // 5 vs 5.0 vs 5.00 are the same number → auto-merge to a canonical integer, never a
  // conflict, regardless of which side is "ours".
  let base: [String: String] = ["count": "5"]
  let ours: [String: String] = ["count": "5.0"]
  let theirs: [String: String] = ["count": "5.00"]
  PoutineMobileJSRuntime.install()
  guard case let .merged(f) = PoutineConflictResolver.mergeStructuredFields(path: "task/t.toml", objectType: "task", base: base, ours: ours, theirs: theirs),
        case let .merged(s) = PoutineConflictResolver.mergeStructuredFields(path: "task/t.toml", objectType: "task", base: base, ours: theirs, theirs: ours) else {
    Issue.record("numeric format diff should auto-merge"); return
  }
  #expect(f["count"] == "5" && s["count"] == "5") // canonical, orientation-independent
}

@Test func setValuedArrayOrderDoesNotMatter() throws {
  // assignees is a set: ["x","y"] and ["y","x"] are the same value → no conflict, and both
  // peers converge on the same canonical (sorted) order.
  let base: [String: String] = ["assignees": "[\"x\"]"]
  let ours: [String: String] = ["assignees": "[\"x\", \"y\"]"]
  let theirs: [String: String] = ["assignees": "[\"y\", \"x\"]"]
  PoutineMobileJSRuntime.install()
  guard case let .merged(f) = PoutineConflictResolver.mergeStructuredFields(path: "task/t.toml", objectType: "task", base: base, ours: ours, theirs: theirs),
        case let .merged(s) = PoutineConflictResolver.mergeStructuredFields(path: "task/t.toml", objectType: "task", base: base, ours: theirs, theirs: ours) else {
    Issue.record("same-set reorder should auto-merge"); return
  }
  #expect(f["assignees"] == "[\"x\", \"y\"]" && s["assignees"] == "[\"x\", \"y\"]")
}

@Test func mergesNestedTableDivergenceAsFieldConflict() throws {
  // B5: when BOTH sides change the SAME nested field it surfaces as a field conflict
  // keyed by the dotted path — not a silent loss and not a whole-object conflict.
  let base = "[meta]\ncolor = \"red\"\n"
  let ours = "[meta]\ncolor = \"blue\"\n"
  let theirs = "[meta]\ncolor = \"green\"\n"
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeWorkspaceObject(path: "task/t.toml", objectType: "task", base: base, ours: ours, theirs: theirs)
  guard case let .conflicted(conflicts) = result else { Issue.record("expected a field conflict"); return }
  #expect(conflicts.count == 1)
  #expect(conflicts[0].field == "meta.color")
  #expect(conflicts[0].localValue == "\"blue\"" && conflicts[0].remoteValue == "\"green\"")
}

@Test func mergesMultilineTomlArrays() throws {
  // B5: arrays spanning multiple lines merge by set-union like single-line ones.
  let base = "tags = [\n  \"a\",\n]\n"
  let ours = "tags = [\n  \"a\",\n  \"x\",\n]\n"
  let theirs = "tags = [\n  \"a\",\n  \"y\",\n]\n"
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeWorkspaceObject(path: "task/t.toml", objectType: "task", base: base, ours: ours, theirs: theirs)
  guard case let .merged(text) = result else { Issue.record("expected clean multiline-array merge, got \(result)"); return }
  #expect(text.contains("\"a\"") && text.contains("\"x\"") && text.contains("\"y\""))
}

@Test func resolverAuditsAutoMerges() async throws {
  // B6: an automatic field merge writes an audit line too (not only manual resolves).
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("b6-audit-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let taskURL = root.appendingPathComponent("task/t.toml")
  try FileManager.default.createDirectory(at: taskURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  // This device's side, as the merge leaves it on disk.
  try Data("title = \"Base\"\nname = \"same\"\n".utf8).write(to: taskURL)

  PoutineMobileJSRuntime.install()
  let resolver = StructuredPoutineGitConflictResolver()
  // Only `title` diverges (L base→only remote changed it) → auto-merges cleanly.
  _ = try await resolver.resolveConflicts(
    repoPath: root, branch: "refs/remotes/deviceA/main",
    nativeConflicts: [ConflictRecord(id: "task/t.toml", path: "task/t.toml", objectType: "task",
      baseValue: "title = \"Base\"\nname = \"same\"\n", localValue: "title = \"Base\"\nname = \"same\"\n", remoteValue: "title = \"R\"\nname = \"same\"\n")]
  )
  let log = root.appendingPathComponent(".poutine/diagnostics/conflict-resolutions.jsonl")
  let lines = (try String(contentsOf: log, encoding: .utf8)).split(separator: "\n")
  // The object path is logged as its path token, never as the path itself.
  let pathToken = PoutineLogRedaction.pathToken("task/t.toml")
  #expect(lines.contains { $0.contains("\"decision\":\"auto-merge\"") && $0.contains("\"objectPath\":\"\(pathToken)\"") })
  #expect(lines.contains { $0.contains("\"deviceId\":\"deviceA\"") })
  #expect(!lines.contains { $0.contains("task/t.toml") })
}

@Test func resolverUnionMergesTheResolutionStoreFile() async throws {
  // The synced resolution store must never enter the inbox: it union-merges so
  // both devices' records survive and converge.
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("b1-union-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)

  func encoded(_ store: ConflictResolutionStore) -> String {
    do {
      return fixtureUTF8String(try JSONEncoder().encode(store))
    } catch {
      preconditionFailure("Unable to encode fixture conflict resolution store: \(error)")
    }
  }
  var local = ConflictResolutionStore()
  local.put(ConflictResolutionRecord(objectPath: "x", field: "f", resolvedValue: "a", decision: "keepLocal", deviceId: "A", at: "2026-06-15T10:00:00Z"), forKey: "k1")
  var remote = ConflictResolutionStore()
  remote.put(ConflictResolutionRecord(objectPath: "y", field: "g", resolvedValue: "b", decision: "keepRemote", deviceId: "B", at: "2026-06-15T11:00:00Z"), forKey: "k2")
  // This device's store is on disk, as the merge leaves it.
  let storeURL = root.appendingPathComponent(ConflictResolutionStore.relativePath)
  try FileManager.default.createDirectory(at: storeURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  let localText = encoded(local)
  try Data(localText.utf8).write(to: storeURL)

  PoutineMobileJSRuntime.install()
  let resolver = StructuredPoutineGitConflictResolver()
  let unresolved = try await resolver.resolveConflicts(
    repoPath: root, branch: "refs/remotes/deviceB/main",
    nativeConflicts: [ConflictRecord(id: ConflictResolutionStore.relativePath, path: ConflictResolutionStore.relativePath, objectType: "json",
      baseValue: encoded(ConflictResolutionStore()), localValue: localText, remoteValue: encoded(remote))]
  ).unresolved
  #expect(unresolved.isEmpty) // store file never conflicts
  let merged = try ConflictResolutionStore.load(repoPath: root)
  #expect(merged.record(forKey: "k1") != nil)
  #expect(merged.record(forKey: "k2") != nil)
}

@Test func mergesTomlArraysByThreeWaySetUnion() {
  // B5: list field — local adds "c", remote adds "d" and removes "b". Set merge:
  // keep a, drop b (removed), add c and d. No conflict.
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeStructuredFields(
    path: "task/t.toml", objectType: "task",
    base: ["tags": "[\"a\", \"b\"]"],
    ours: ["tags": "[\"a\", \"b\", \"c\"]"],
    theirs: ["tags": "[\"a\", \"d\"]"]
  )
  guard case .merged(let merged) = result else { Issue.record("expected merged"); return }
  #expect(merged["tags"] == "[\"a\", \"c\", \"d\"]")
}

@Test func addOnlyArrayEditsMergeWithoutConflict() {
  PoutineMobileJSRuntime.install()
  let result = PoutineConflictResolver.mergeStructuredFields(
    path: "task/t.toml", objectType: "task",
    base: ["tags": "[\"a\"]"], ours: ["tags": "[\"a\", \"b\"]"], theirs: ["tags": "[\"a\", \"c\"]"]
  )
  guard case .merged(let merged) = result else { Issue.record("expected merged"); return }
  #expect(merged["tags"] == "[\"a\", \"b\", \"c\"]")
}

@Test func deleteVsEditSurfacesAsConflictNotSilentlyLost() async throws {
  // B4: one side deleted the object (no remoteValue), the other edited it. The
  // resolver must surface this (leave it unresolved), not silently drop an edit.
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("b4-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  PoutineMobileJSRuntime.install()
  let resolver = StructuredPoutineGitConflictResolver()
  let unresolved = try await resolver.resolveConflicts(
    repoPath: root, branch: "refs/remotes/deviceA/main",
    nativeConflicts: [ConflictRecord(id: "task/t.toml", path: "task/t.toml", objectType: "task",
      baseValue: "title = \"v1\"\n", localValue: "title = \"v2\"\n", remoteValue: nil)] // remote deleted it
  ).unresolved
  #expect(unresolved.count == 1) // surfaced, not auto-merged away
}

@Test func modelCatalogContainsRequestedModels() {
  let ids = Set(MobileModelCatalog.bundledModels.map(\.id))
  #expect(ids.contains("mlx-community/Llama-3.2-3B-Instruct-4bit"))
  // Dropped once the 2026-09 models were confirmed on the MLXLLM loader (E4).
  #expect(!ids.contains("mlx-community/Llama-3.2-1B-Instruct-4bit"))
  #expect(!ids.contains("mlx-community/Qwen2.5-1.5B-Instruct-4bit"))
  #expect(ids.contains("mlx-community/Qwen3-4B-4bit"))
  #expect(ids.contains("mlx-community/gemma-3-1b-it-qat-4bit"))
  #expect(ids.contains("mlx-community/gemma-3n-E4B-it-lm-4bit"))
  // 2026-09 open-weight refresh (E4): Gemma 4 + Qwen3.5, no 9B sizes. The Gemma 4
  // "qat-mobile" conversions use a quantization the MLXLLM loader can't read.
  #expect(ids.contains("mlx-community/gemma-4-e2b-it-4bit"))
  #expect(ids.contains("mlx-community/gemma-4-e4b-it-4bit"))
  #expect(!ids.contains { $0.contains("qat-mobile") })
  #expect(ids.contains("mlx-community/Qwen3.5-2B-4bit"))
  #expect(ids.contains("mlx-community/Qwen3.5-4B-4bit"))
  #expect(ids.contains("mlx-community/Qwen3.5-0.8B-4bit"))
  #expect(!ids.contains { $0.localizedCaseInsensitiveContains("-9B") })
  #expect(MobileModelCatalog.defaultModelId == "mlx-community/Qwen3.5-2B-4bit")
  #expect(ids.contains(MobileModelCatalog.defaultModelId))
  #expect(MobileModelCatalog.bundledModels.allSatisfy { !$0.displayName.hasPrefix("mlx-community/") })
  #expect(MobileLLMModel.defaultDisplayName(for: "mlx-community/Qwen3-4B-4bit") == "Qwen3-4B-4bit")
  #expect(MobileModelCatalog.bundledModels.allSatisfy { !$0.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
}

@Test func pageNormalizationUsesTheResidentThenAnInstalledModelAndNeverAHiddenOne() {
  let fourB = "mlx-community/Qwen3.5-4B-4bit"
  let twoB = MobileModelCatalog.defaultModelId
  // The model a chat has loaded is used, so the cleanup does not evict it.
  #expect(MobileModelCatalog.paperNormalizationModelId(modelStates: [fourB: "loaded", twoB: "installed"]) == fourB)
  // Nothing resident: an installed one, the default first.
  #expect(MobileModelCatalog.paperNormalizationModelId(modelStates: [fourB: "installed", twoB: "installed"]) == twoB)
  #expect(MobileModelCatalog.paperNormalizationModelId(modelStates: [fourB: "installed"]) == fourB)
  // None installed (a download in flight is not installed): no model, so the cleanup is skipped.
  #expect(MobileModelCatalog.paperNormalizationModelId(modelStates: [twoB: "downloading", fourB: "notInstalled"]) == nil)
  #expect(MobileModelCatalog.paperNormalizationModelId(modelStates: [:]) == nil)
  // The model the app selected wins when it is resident or installed (AI8), else the order above.
  #expect(MobileModelCatalog.paperNormalizationModelId(modelStates: [fourB: "installed", twoB: "loaded"], selectedModelId: fourB) == fourB)
  #expect(MobileModelCatalog.paperNormalizationModelId(modelStates: [fourB: "downloading", twoB: "installed"], selectedModelId: fourB) == twoB)
  #expect(MobileModelCatalog.paperNormalizationModelId(modelStates: [twoB: "installed"], selectedModelId: "ollama-model") == twoB)
}

@Test func everyBundledModelIsPinnedToACommitAndNothingReadsMain() {
  for model in MobileModelCatalog.bundledModels {
    #expect(model.revision.count == 40 && model.revision.allSatisfy(\.isHexDigit), "\(model.id) must pin a 40-hex commit")
    #expect(MobileModelCatalog.revision(for: model.id) == model.revision)
  }
  #expect(MobileModelCatalog.revision(for: "mlx-community/not-listed") == nil)
}

@Test func mlxRuntimeAdapterRejectsUnknownModelBeforeRuntimeUse() async {
  let adapter = MLXRuntimeAdapter()
  await #expect(throws: MLXRuntimeAdapterError.modelNotInCatalog("not-a-model")) {
    try await adapter.downloadIfNeeded(modelId: "not-a-model", source: MobileHuggingFaceSource())
  }
  await #expect(throws: MLXRuntimeAdapterError.modelNotInCatalog("")) {
    try await adapter.warm(modelId: "   ")
  }
}

@Test func mobileModelInstallStorePersistsInstalledMarkers() throws {
  let root = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-model-store-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let store = MobileModelInstallStore(
    markerDirectory: root.appendingPathComponent("markers", isDirectory: true),
    cacheDirectory: root.appendingPathComponent("caches", isDirectory: true)
  )
  let modelId = "mlx-community/Qwen3-4B-4bit"

  #expect(!store.isInstalled(modelId: modelId))
  try store.markInstalled(modelId: modelId)
  #expect(store.isInstalled(modelId: modelId))
  #expect(FileManager.default.fileExists(atPath: store.markerURL(modelId: modelId).path))

  let restartedStore = MobileModelInstallStore(
    markerDirectory: root.appendingPathComponent("markers", isDirectory: true),
    cacheDirectory: root.appendingPathComponent("caches", isDirectory: true)
  )
  #expect(restartedStore.isInstalled(modelId: modelId))

  restartedStore.removeCachedModel(modelId: modelId)
  #expect(!restartedStore.isInstalled(modelId: modelId))
}

@Test func partialHubTreeIsNotInstalledUntilSnapshotMetadataIsComplete() throws {
  let root = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-model-cache-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let store = MobileModelInstallStore(
    markerDirectory: root.appendingPathComponent("markers", isDirectory: true),
    cacheDirectory: root.appendingPathComponent("caches", isDirectory: true)
  )
  let modelId = "mlx-community/Llama-3.2-1B-Instruct-4bit"
  let repo = store.huggingFaceCacheDirectories(modelId: modelId)[0]
  let commit = "0123456789abcdef0123456789abcdef01234567"
  let snapshot = repo.appendingPathComponent("snapshots/\(commit)", isDirectory: true)
  let metadataDir = repo
    .deletingLastPathComponent()
    .appendingPathComponent(".metadata", isDirectory: true)
    .appendingPathComponent(repo.lastPathComponent, isDirectory: true)
  try FileManager.default.createDirectory(at: snapshot, withIntermediateDirectories: true)
  try FileManager.default.createDirectory(at: repo.appendingPathComponent("blobs"), withIntermediateDirectories: true)
  try Data("partial".utf8).write(to: repo.appendingPathComponent("blobs/first"))

  #expect(!store.isInstalled(modelId: modelId))

  let metadata = """
  {"entries":[{"path":"README.md","type":"file"},{"path":"config.json","type":"file","size":2},{"path":"chat_template.jinja","type":"file"},{"path":"model.safetensors","type":"file"},{"path":"../outside.safetensors","type":"file"}]}
  """
  try FileManager.default.createDirectory(at: metadataDir, withIntermediateDirectories: true)
  try Data(metadata.utf8).write(to: metadataDir.appendingPathComponent("\(commit).json"))
  try Data("{}\n".utf8).write(to: snapshot.appendingPathComponent("config.json"))
  let outside = root.appendingPathComponent("outside.safetensors")
  try Data("nope".utf8).write(to: outside)

  #expect(!store.isInstalled(modelId: modelId))
  #expect(FileManager.default.fileExists(atPath: outside.path))

  try FileManager.default.createDirectory(at: repo.appendingPathComponent("blobs"), withIntermediateDirectories: true)
  try Data("weights".utf8).write(to: repo.appendingPathComponent("blobs/weights"))
  try FileManager.default.createSymbolicLink(
    atPath: snapshot.appendingPathComponent("model.safetensors").path,
    withDestinationPath: "../../blobs/weights"
  )
  #expect(!store.isInstalled(modelId: modelId))
  try Data("template".utf8).write(to: snapshot.appendingPathComponent("chat_template.jinja"))
  #expect(store.isInstalled(modelId: modelId))
  store.removePartialHubTree(modelId: modelId)
  #expect(store.isInstalled(modelId: modelId))
  #expect(FileManager.default.fileExists(atPath: snapshot.appendingPathComponent("model.safetensors").path))

  try FileManager.default.removeItem(at: snapshot.appendingPathComponent("model.safetensors"))
  #expect(!store.isInstalled(modelId: modelId))
  store.removePartialHubTree(modelId: modelId)
  #expect(!FileManager.default.fileExists(atPath: repo.path))
  #expect(!FileManager.default.fileExists(atPath: metadataDir.path))
  #expect(FileManager.default.fileExists(atPath: outside.path))
}

@Test func mainRevisionSnapshotIsInstalledWithoutMetadata() throws {
  let root = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-model-ref-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let store = MobileModelInstallStore(
    markerDirectory: root.appendingPathComponent("markers", isDirectory: true),
    cacheDirectory: root.appendingPathComponent("caches", isDirectory: true)
  )
  let modelId = "mlx-community/Qwen3.5-0.8B-4bit"
  let repo = store.huggingFaceCacheDirectories(modelId: modelId)[0]
  let commit = "0123456789abcdef0123456789abcdef01234567"
  let snapshot = repo.appendingPathComponent("snapshots/\(commit)", isDirectory: true)
  let outside = root.appendingPathComponent("outside.safetensors")
  try FileManager.default.createDirectory(at: repo, withIntermediateDirectories: true)
  try Data("nope".utf8).write(to: outside)
  #expect(!store.isInstalled(modelId: modelId))

  let refs = repo.appendingPathComponent("refs", isDirectory: true)
  try FileManager.default.createDirectory(at: refs, withIntermediateDirectories: true)
  try Data("\(commit)\n".utf8).write(to: refs.appendingPathComponent("main"))
  try FileManager.default.createDirectory(at: snapshot, withIntermediateDirectories: true)
  try Data("weights".utf8).write(to: snapshot.appendingPathComponent("model.safetensors"))
  try Data("template".utf8).write(to: snapshot.appendingPathComponent("chat_template.jinja"))
  #expect(!store.hasCompleteSnapshot(modelId: modelId))

  try Data("{}\n".utf8).write(to: snapshot.appendingPathComponent("config.json"))
  let blobs = repo.appendingPathComponent("blobs", isDirectory: true)
  try FileManager.default.createDirectory(at: blobs, withIntermediateDirectories: true)
  try Data("partial".utf8).write(to: blobs.appendingPathComponent("abc.incomplete"))
  #expect(!store.isInstalled(modelId: modelId))

  try FileManager.default.removeItem(at: blobs.appendingPathComponent("abc.incomplete"))
  #expect(store.hasCompleteSnapshot(modelId: modelId))
  #expect(store.isInstalled(modelId: modelId))
  store.removePartialHubTree(modelId: modelId)
  #expect(FileManager.default.fileExists(atPath: snapshot.appendingPathComponent("model.safetensors").path))
  #expect(FileManager.default.fileExists(atPath: snapshot.appendingPathComponent("config.json").path))

  try Data("../\(commit)".utf8).write(to: refs.appendingPathComponent("main"))
  #expect(!store.isInstalled(modelId: modelId))
  store.removePartialHubTree(modelId: modelId)
  #expect(!FileManager.default.fileExists(atPath: repo.path))
  #expect(FileManager.default.fileExists(atPath: outside.path))
}

@Test func mobileSettingsExposePromptsAndAppleSpeechOnDeviceRecognition() {
  let prompts = MobilePromptSettings(
    vaultSystemPrompt: "Use the vault context.",
    taskExtractorPrompt: "Extract accountable tasks.",
    transcriptPrompt: "Transcribe clearly."
  )
  let onDeviceAppleSpeech = MobileSpeechRecognitionSettings(backend: .appleSpeech, appleSpeechOnDeviceOnly: true)
  let networkAppleSpeech = MobileSpeechRecognitionSettings(backend: .appleSpeech, appleSpeechOnDeviceOnly: false)
  let mlxSpeech = MobileSpeechRecognitionSettings(backend: .mlxWhisper, appleSpeechOnDeviceOnly: true)

  #expect(prompts.vaultSystemPrompt == "Use the vault context.")
  #expect(prompts.taskExtractorPrompt == "Extract accountable tasks.")
  #expect(prompts.transcriptPrompt == "Transcribe clearly.")
  #expect(MobileSpeechToTextBackend.appleSpeech.label == "Apple Speech")
  #expect(onDeviceAppleSpeech.requiresOnDeviceRecognition)
  #expect(!networkAppleSpeech.requiresOnDeviceRecognition)
  #expect(!mlxSpeech.requiresOnDeviceRecognition)
}

@Test func poutineInputKindsDescribeMobileTextBehavior() {
  #expect(PoutineInputKind.objectName.shouldBlurOnSubmit)
  #expect(!PoutineInputKind.markdownBody.shouldBlurOnSubmit)
  #expect(PoutineInputKind.markdownBody.allowsMultiline)
  #expect(PoutineInputKind.chatComposer.allowsMultiline)
  #expect(PoutineInputKind.promptTemplate.requiresExactTextPreservation)
  #expect(PoutineInputKind.objectId.requiresExactTextPreservation)
  #expect(PoutineInputKind.url.requiresExactTextPreservation)
  #expect(PoutineInputKind.markdownBody.protectsObjectLinksFromAutocorrection)
  #expect(PoutineInputKind.chatComposer.protectsObjectLinksFromAutocorrection)
  #expect(!PoutineInputKind.transcriptText.protectsObjectLinksFromAutocorrection)
  #expect(PoutineInputKind.objectName.allowsSmartPunctuation)
  #expect(!PoutineInputKind.promptTemplate.allowsSmartPunctuation)
}

@Test func digitalPaperPageTracksRowsAndRelatedObjects() {
  let page = DigitalPaperPage(
    id: "paper_00000001",
    date: "2026-05-25",
    name: "Planning paper",
    rows: [
      DigitalPaperRow(id: "row_1", type: .task, objectId: "task_00000001", height: 92),
      DigitalPaperRow(id: "row_2", type: .note, objectId: "note_00000001", height: 128),
    ]
  )

  #expect(page.isPortraitOnly)
  #expect(page.relatedTaskIds == ["task_00000001"])
  #expect(page.relatedNoteIds == ["note_00000001"])
  #expect(page.rowsForInfiniteScroll.count == 3)
}

@Test func digitalPaperRowMarksEditedCellsForRecognitionAndClampsHeight() {
  let row = DigitalPaperRow(id: "row_1", type: .task, height: 20)
    .updatingCell(.name, renderedImageData: Data("cell image".utf8))

  #expect(row.height == 44)
  #expect(row.cells[.name]?.status == .recognizing)
  #expect(row.cells[.name]?.needsRecognition == false)
  #expect(row.cells[.name]?.renderedImageData == Data("cell image".utf8))
  #expect(row.resizing(to: 120).height == 120)
}

@Test func handwritingCellEncodesRenderedImageDataKey() throws {
  let cell = HandwritingCell(renderedImageData: Data("cell image".utf8), recognizedText: "Text", status: .recognized)

  let encoded = try JSONEncoder().encode(cell)
  let json = String(decoding: encoded, as: UTF8.self)

  #expect(json.contains("\"renderedImageData\""))
}

@Test func handwritingCellPersistsRecognitionPhaseWhenRunning() throws {
  let cell = HandwritingCell(
    renderedImageData: Data("cell image".utf8),
    recognizedText: "Text",
    status: .recognizing,
    phase: .normWait
  )

  let encoded = try JSONEncoder().encode(cell)
  let decoded = try JSONDecoder().decode(HandwritingCell.self, from: encoded)

  #expect(decoded.status == .recognizing)
  #expect(decoded.phase == .normWait)
}

@Test func handwritingCellStoresLastRecognizedTextStrokeFingerprint() throws {
  let strokeTime = fixtureISODate("2026-05-25T10:00:00Z")
  let recognitionTime = fixtureISODate("2026-05-25T10:01:00Z")
  let cell = HandwritingCell(renderedImageData: Data("cell image".utf8), status: .recognizing, updatedAt: strokeTime)

  let recognized = cell.applyingRecognition(
    text: "OCR text",
    generatedText: "Normalized text",
    strokeUpdatedAt: strokeTime,
    textStrokeFingerprint: "text-v1:fingerprint",
    at: recognitionTime
  )

  #expect(recognized.lastRecognizedTextStrokeFingerprint == "text-v1:fingerprint")
  #expect(recognized.recognizedText == "OCR text")
  #expect(recognized.generatedText == "Normalized text")
}

@Test func recognitionDecisionRunsOCRWhenTextStrokeIsAdded() {
  let decision = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(textFingerprints: ["text-a"]),
    currentTextFingerprints: ["text-a"],
    lastRecognizedTextStrokeFingerprint: nil
  )

  #expect(decision.shouldRunOCR)
  #expect(!decision.shouldClearCell)
  #expect(decision.textStrokeFingerprint == "text-v1:text-a")
}

@Test func recognitionDecisionRunsOCRWhenTextStrokeIsRemovedButTextRemains() {
  let decision = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(removedFingerprints: ["text-a"]),
    currentTextFingerprints: ["text-b"],
    lastRecognizedTextStrokeFingerprint: "text-v1:text-a\ntext-b"
  )

  #expect(decision.shouldRunOCR)
  #expect(!decision.shouldClearCell)
  #expect(decision.textStrokeFingerprint == "text-v1:text-b")
}

@Test func recognitionDecisionClearsCellWhenAllTextStrokesAreRemoved() {
  let decision = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(removedFingerprints: ["text-a"]),
    currentTextFingerprints: [],
    lastRecognizedTextStrokeFingerprint: "text-v1:text-a"
  )

  #expect(!decision.shouldRunOCR)
  #expect(decision.shouldClearCell)
}

@Test func recognitionDecisionSkipsOCRForHighlightOrAnnotationOnlyChanges() {
  for change in [
    DigitalPaperDirtyCellChange(annotationFingerprints: ["highlight-added"]),
    DigitalPaperDirtyCellChange(annotationFingerprints: ["highlight-removed"]),
    DigitalPaperDirtyCellChange()
  ] {
    let decision = digitalPageRecognitionDecision(
      change: change,
      currentTextFingerprints: ["text-a"],
      lastRecognizedTextStrokeFingerprint: "text-v1:text-a"
    )

    #expect(!decision.shouldRunOCR)
    #expect(!decision.shouldClearCell)
  }
}

@Test func recognitionDecisionUsesOnlyTextStrokesForOCRFingerprintInHighlightedCell() {
  let decision = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(textFingerprints: ["text-b"], annotationFingerprints: ["highlight-a"]),
    currentTextFingerprints: ["text-a", "text-b"],
    lastRecognizedTextStrokeFingerprint: "text-v1:text-a"
  )

  #expect(decision.shouldRunOCR)
  #expect(decision.textStrokeFingerprint == "text-v1:text-a\ntext-b")
}

@Test func recognitionDecisionSkipsOCRWhenTextStrokeFingerprintIsUnchanged() {
  let decision = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(textFingerprints: ["text-a"]),
    currentTextFingerprints: ["text-a"],
    lastRecognizedTextStrokeFingerprint: "text-v1:text-a"
  )

  #expect(!decision.shouldRunOCR)
  #expect(!decision.shouldClearCell)
}

@Test func recognitionDecisionRunsOCRWhenRedoRestoresTextAfterClear() {
  let decision = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(textFingerprints: ["text-a"]),
    currentTextFingerprints: ["text-a"],
    lastRecognizedTextStrokeFingerprint: nil
  )

  #expect(decision.shouldRunOCR)
  #expect(!decision.shouldClearCell)
}

@Test func recognitionGeneratedTextPreservesExistingNormalizationWhenOCRIsUnchanged() async {
  var modelWasCalled = false
  let generated = await digitalPageGeneratedTextForRecognition(
    existingRecognizedText: "ship table",
    existingGeneratedText: "Ship the table.",
    extractedText: "ship table"
  ) {
    modelWasCalled = true
    return "Should not be used"
  }

  #expect(generated == "Ship the table.")
  #expect(!modelWasCalled)
}

@Test func recognitionGeneratedTextRunsNormalizationWhenOCRChanges() async {
  var modelWasCalled = false
  let generated = await digitalPageGeneratedTextForRecognition(
    existingRecognizedText: "ship table",
    existingGeneratedText: "Ship the table.",
    extractedText: "ship better table"
  ) {
    modelWasCalled = true
    return "Ship the better table."
  }

  #expect(generated == "Ship the better table.")
  #expect(modelWasCalled)
}

@Test func digitalPaperRowDirtyCellUpdatePreservesExistingRecognizedText() {
  let row = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [.title: HandwritingCell(recognizedText: "Existing title", status: .recognized)]
  )
  let updated = row.updatingCell(.title, renderedImageData: Data("new cell image".utf8))

  #expect(updated.cells[.title]?.recognizedText == "Existing title")
  #expect(updated.cells[.title]?.status == .recognizing)
  #expect(updated.cells[.title]?.phase == .htrWait)
  #expect(updated.cells[.title]?.errorMessage == nil)
}

@Test func digitalPaperRowDirtyCellUpdatePreservesGeneratedTextUntilRecognitionResult() {
  let row = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [.title: HandwritingCell(recognizedText: "ship table", generatedText: "Ship the table.", status: .recognized)]
  )
  let updated = row.updatingCell(.title, renderedImageData: Data("new cell image".utf8))

  #expect(updated.cells[.title]?.recognizedText == "ship table")
  #expect(updated.cells[.title]?.generatedText == "Ship the table.")
  #expect(updated.cells[.title]?.status == .recognizing)
  #expect(updated.cells[.title]?.phase == .htrWait)
}

@Test func digitalPaperRowClearsOnlyRequestedCellAndDerivedFields() {
  let row = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "Ship table editor", status: .recognized),
      .body: HandwritingCell(recognizedText: "Keep this body", status: .recognized),
      .assignee: HandwritingCell(recognizedText: "Alex", status: .recognized),
      .dueDate: HandwritingCell(recognizedText: "2026-06-01", status: .recognized),
      .urgent: HandwritingCell(recognizedText: "yes", status: .recognized),
    ],
    assigneeId: "person_alex",
    urgent: true,
    dueDate: "2026-06-01"
  )

  let clearedTitle = row.clearingCell(.title)
  #expect(clearedTitle.cells[.title] == nil)
  #expect(clearedTitle.cells[.body]?.recognizedText == "Keep this body")
  #expect(clearedTitle.assigneeId == "person_alex")
  #expect(clearedTitle.dueDate == "2026-06-01")
  #expect(clearedTitle.urgent)

  let clearedAssignee = row.clearingCell(.assignee)
  #expect(clearedAssignee.cells[.assignee] == nil)
  #expect(clearedAssignee.assigneeId == nil)
  #expect(clearedAssignee.cells[.body]?.recognizedText == "Keep this body")

  let clearedDueDate = row.clearingCell(.dueDate)
  #expect(clearedDueDate.cells[.dueDate] == nil)
  #expect(clearedDueDate.dueDate == nil)

  let clearedUrgent = row.clearingCell(.urgent)
  #expect(clearedUrgent.cells[.urgent] == nil)
  #expect(!clearedUrgent.urgent)
}

@Test func digitalPaperPageEncodesInkSidecarWithRowsAndStrokes() throws {
  let timestamp = fixtureISODate("2026-05-25T10:00:00Z")
  let stroke = DigitalInkStroke(
    strokeId: "stroke_1",
    tool: .pencil,
    color: "#1F1A14",
    points: [DigitalInkPoint(x: 10, y: 20, pressure: 0.75, tiltX: 12, tiltY: -4, timestamp: timestamp)]
  )
  let document = DigitalPaperInkDocument(
    paperId: "paper_00000001",
    createdAt: timestamp,
    updatedAt: timestamp,
    headerCells: [DigitalInkCell(key: .name, extractedText: "Planning", recognitionStatus: .recognized, strokes: [stroke], updatedAt: timestamp)],
    rows: [DigitalInkRow(id: "row_1", type: .task, objectId: "task_00000001", startOffset: 0, endOffset: 92, height: 92, cells: [
      DigitalInkCell(key: .name, extractedText: "Finish page", recognitionStatus: .recognized, strokes: [stroke], updatedAt: timestamp),
      DigitalInkCell(key: .urgent, extractedText: "true", recognitionStatus: .recognized, updatedAt: timestamp),
    ])]
  )

  let decoded = try DigitalPaperInkDocument.decodeJSON(try document.encodedJSON())

  #expect(DigitalPaperInkDocument.sidecarPath(paperId: document.paperId) == "paper/paper_00000001.ink.json")
  #expect(decoded.format == DigitalPaperInkDocument.format)
  #expect(decoded.rows.first?.type == .task)
  #expect(decoded.rows.first?.startOffset == 0)
  #expect(decoded.rows.first?.endOffset == 92)
  #expect(decoded.rows.first?.cells.first?.strokes.first?.points.first?.pressure == 0.75)
  #expect(decoded.rows.first?.cells.first?.strokes.first?.points.first?.tiltX == 12)
}

@Test func paperInkEditingIsIPadOnly() {
  #expect(PoutineMobilePlatformPolicy(deviceKind: .iPad).canEditPaperInk)
  #expect(!PoutineMobilePlatformPolicy(deviceKind: .iPhone).canEditPaperInk)
}

@Test func mobileSecondaryActionsUseLongPressOnIPadAndIPhone() {
  let ipad = PoutineMobilePlatformPolicy(deviceKind: .iPad)
  let iphone = PoutineMobilePlatformPolicy(deviceKind: .iPhone)

  #expect(ipad.usesLongPressForSecondaryActions)
  #expect(iphone.usesLongPressForSecondaryActions)
  #expect(mobileSecondaryActionTrigger(policy: ipad) == .longPress)
  #expect(mobileSecondaryActionTrigger(policy: iphone) == .longPress)
}

@Test func mobilePolicyRequiresNativeAdaptersAndExplicitPermissions() {
  let policy = PoutineMobilePlatformPolicy(deviceKind: .iPhone)
  #expect(mobileToolbarPresentation(policy: policy) == .overflowMenu)
  #expect(requiredMobilePermissions() == [
    .bluetooth,
    .localNetwork,
    .notifications,
    .microphone,
    .photos,
    .camera,
    .speechRecognition,
    .files,
  ])
  #expect(mobileRuntimeCapabilityUsesNativeAdapter(.vaultFileSystem, policy: policy))
  #expect(mobileRuntimeCapabilityUsesNativeAdapter(.gitRepository, policy: policy))
  #expect(mobileRuntimeCapabilityUsesNativeAdapter(.notifications, policy: policy))
  #expect(mobileRuntimeCapabilityUsesNativeAdapter(.safariExtension, policy: policy))
  #expect(!mobileRuntimeCapabilityUsesNativeAdapter(.localServer, policy: policy))
  #expect(!mobileRuntimeCapabilityUsesNativeAdapter(.chromeExtension, policy: policy))
  #expect(mobileBrowserExtensionInstallFlow(policy: policy) == .enableBundledSafariExtensionInSettings)
}

@Test func sandboxedMobileVaultFileSystemRejectsPathsOutsideVaultAndWritesAtomically() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-mobile-vault-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let adapter = SandboxedMobileVaultFileSystemAdapter(vaultRoot: root)

  let saved = try await adapter.writeFileAtomically(Data("hello".utf8), to: "note/note_1.md")
  let loaded = try String(contentsOf: saved, encoding: .utf8)

  #expect(saved.path.hasSuffix("note/note_1.md"))
  #expect(loaded == "hello")
  #expect(throws: MobileNativeAdapterError.self) {
    try adapter.assertInsideVault(URL(fileURLWithPath: "/tmp/not-this-vault/file.md"))
  }
  // Relative paths from the WebView: no `..`, absolute path or `.git` (VaultPathContainment).
  for bad in ["../outside.md", "note/../../outside.md", "/tmp/x.md", ".git/config"] {
    await #expect(throws: MobileNativeAdapterError.self, "\(bad)") {
      _ = try await adapter.writeFileAtomically(Data("x".utf8), to: bad)
    }
    await #expect(throws: MobileNativeAdapterError.self, "\(bad)") { try await adapter.removeFileIfExists(at: bad) }
  }
}

@Test func mobileVaultBootstrapCreatesDefaultVaultAndInitialGitCommit() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-mobile-bootstrap-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let driver = RecordingBootstrapGitDriver()
  let bootstrapper = MobileVaultBootstrapper(
    fileSystem: SandboxedMobileVaultFileSystemAdapter(vaultRoot: root),
    gitDriver: driver
  )

  let result = try await bootstrapper.bootstrapIfNeeded(repoId: "vault_mobile", deviceId: "iphone_alex")

  #expect(result.status == .created)
  #expect(result.gitBackendAvailable)
  // Every kind folder from the generated registry; never the legacy plural folders
  // RestoreContract migrates away (tasks/, notes/, people/, ...).
  for directory in VaultObjectDirectories.all {
    #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(directory).path), "\(directory)")
  }
  for legacy in ["tasks", "notes", "projects", "people", "chats", "transcripts"] {
    #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent(legacy).path), "\(legacy)")
  }
  // FR67: the web layer's vault open writes the one canonical settings.yaml; the bootstrap writes none.
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("settings/settings.yaml").path))
  let inboxProject = try String(contentsOf: root.appendingPathComponent("project/project_inbox.toml"), encoding: .utf8)
  #expect(inboxProject.contains("id = \"project_inbox\""))
  #expect(inboxProject.contains("name = \"Inbox\""))
  #expect(inboxProject.contains("system = true"))
  #expect(inboxProject.contains("members = []")) // the schema field, never `participants`
  #expect(!inboxProject.contains("participants"))
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(".poutine/bootstrap.json").path))
  let gitignore = try String(contentsOf: root.appendingPathComponent(".gitignore"), encoding: .utf8)
  #expect(gitignore == MobileVaultBootstrapper.gitignore)
  for anchored in ["/[Cc][Aa][Cc][Hh][Ee]/", "/[Ll][Oo][Gg][Ss]/", "/[Tt][Mm][Pp]/", "/[Uu][Ss][Aa][Gg][Ee]/", "/.[Pp][Oo][Uu][Tt][Ii][Nn][Ee]/"] {
    #expect(gitignore.contains(anchored), "\(anchored)")
  }
  for bare in ["\ncache/", "\nlogs/", "\ntmp/", "\nusage/", "\n.poutine/", "*/.DS_Store"] {
    #expect(!gitignore.contains(bare), "\(bare)")
  }
  #expect(!gitignore.contains("settings/settings.yaml"))
  #expect(await driver.ensureRepositoryCalls == [RecordingBootstrapGitDriver.EnsureCall(mainBranch: "main", deviceBranch: "main")])
  #expect(await driver.stageExcludedPaths == [MobileVaultBootstrapper.gitExcludedPaths])
  #expect(await driver.commits.count == 1)
  #expect(await driver.commits.allSatisfy { $0.hasPrefix("save: ios iphone_alex ") })

  let second = try await bootstrapper.bootstrapIfNeeded(repoId: "vault_mobile", deviceId: "iphone_alex")

  #expect(second.status == .ready)
  #expect(second.gitBackendAvailable)
  #expect(await driver.commits.count == 1)
  #expect(await driver.commits.allSatisfy { $0.hasPrefix("save: ios iphone_alex ") })
}

@Test func bundledLibGit2DriverIsLinkedIntoMobileCore() {
  let driver: LibGit2RepositoryDriver = BundledLibGit2RepositoryDriver()
  #expect(driver is BundledLibGit2RepositoryDriver)
}

@Test func bundledLibGit2DriverExportsVerifiesAndImportsIOSSyncBundle() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-libgit2-bundle-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let source = root.appendingPathComponent("source", isDirectory: true)
  let destination = root.appendingPathComponent("destination", isDirectory: true)
  let bundleURL = root.appendingPathComponent("sync.bundle")
  let driver = BundledLibGit2RepositoryDriver()
  let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local")

  try await driver.ensureRepository(at: source, mainBranch: "main", deviceBranch: "main")
  let pageURL = source.appendingPathComponent("paper/paper_123.ink.json")
  try FileManager.default.createDirectory(at: pageURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data(#"{"id":"paper_123","rows":[]}"#.utf8).write(to: pageURL)
  try FileManager.default.createDirectory(at: source.appendingPathComponent(".poutine", isDirectory: true), withIntermediateDirectories: true)
  try FileManager.default.createDirectory(at: source.appendingPathComponent("settings", isDirectory: true), withIntermediateDirectories: true)
  try Data(#"{"repoId":"local"}"#.utf8).write(to: source.appendingPathComponent(".poutine/bootstrap.json"))
  try Data(#"{"theme":"system"}"#.utf8).write(to: source.appendingPathComponent("settings/app-settings.json"))
  try Data(#"{"windows":{"mobile_window":{"id":"mobile_window","groups":[]}}}"#.utf8).write(to: source.appendingPathComponent("settings/session-state.json"))
  try Data("format: poutine.settings.v1\nsystemPrompt: local\ncurrentUserId: person_alex\n".utf8).write(to: source.appendingPathComponent("settings/settings.yaml"))
  try await driver.stageAllVaultFiles(repoPath: source, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  let sourceHead = try #require(await driver.commit(repoPath: source, message: "Add page ink", identity: identity, branch: "main"))

  try await driver.createBundle(repoPath: source, baseCommit: nil, headCommit: sourceHead, branch: "main", destination: bundleURL)
  #expect(FileManager.default.fileExists(atPath: bundleURL.path))
  let bundleData = try Data(contentsOf: bundleURL)
  #expect(bundleData.starts(with: Data("POUTINEPACK1\n".utf8)))
  #expect(String(data: bundleData.prefix(128), encoding: .utf8)?.contains("packData") != true)

  try await driver.ensureRepository(at: destination, mainBranch: "main", deviceBranch: "main")
  try await driver.verifyBundle(bundleURL, repoPath: destination)
  let imported = try await driver.importBundle(bundleURL, repoPath: destination, remoteDeviceId: "ipad_alex", branch: "main")

  #expect(imported.branch == GitRefPolicy.pendingRemoteTrackingBranch(deviceId: "ipad_alex"))
  #expect(!imported.headCommit.isEmpty)
  #expect((try await driver.refs(repoPath: destination, names: [imported.branch]))[imported.branch] == imported.headCommit)
  _ = try await driver.merge(
    repoPath: destination,
    branch: imported.branch,
    into: "main",
    conflictResolver: DefaultPoutineGitConflictResolver(),
    excluding: MobileVaultBootstrapper.gitExcludedPaths
  )
  let importedPage = destination.appendingPathComponent("paper/paper_123.ink.json")
  #expect(try String(contentsOf: importedPage, encoding: .utf8).contains("paper_123"))
  #expect(!FileManager.default.fileExists(atPath: destination.appendingPathComponent(".poutine/bootstrap.json").path))
  #expect(!FileManager.default.fileExists(atPath: destination.appendingPathComponent("settings/app-settings.json").path))
  #expect(!FileManager.default.fileExists(atPath: destination.appendingPathComponent("settings/session-state.json").path))
  let importedSettings = destination.appendingPathComponent("settings/settings.yaml")
  #expect(FileManager.default.fileExists(atPath: importedSettings.path))
  #expect(try String(contentsOf: importedSettings, encoding: .utf8).contains("currentUserId: person_alex"))
}

@Test func changedPathsBetweenCommitsReportsAddedModifiedDeleted() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-changed-paths-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let driver = BundledLibGit2RepositoryDriver()
  let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local")

  try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
  let a1URL = root.appendingPathComponent("task/a1.toml")
  try FileManager.default.createDirectory(at: a1URL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("title = \"A1\"\n".utf8).write(to: a1URL)
  let keepURL = root.appendingPathComponent("task/keep.toml")
  try Data("title = \"keep\"\n".utf8).write(to: keepURL)
  try await driver.stageAllVaultFiles(repoPath: root, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  let c1 = try #require(await driver.commit(repoPath: root, message: "c1", identity: identity, branch: "main"))

  // Add a2, modify a1, delete keep.
  try Data("title = \"A2\"\n".utf8).write(to: root.appendingPathComponent("task/a2.toml"))
  try Data("title = \"A1 edited\"\n".utf8).write(to: a1URL)
  try FileManager.default.removeItem(at: keepURL)
  try await driver.stageAllVaultFiles(repoPath: root, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  let c2 = try #require(await driver.commit(repoPath: root, message: "c2", identity: identity, branch: "main"))

  let changed = try await driver.changedPaths(repoPath: root, from: c1, to: c2)
  let byPath = Dictionary(changed.map { ($0.path, $0.status) }, uniquingKeysWith: { first, _ in first })
  #expect(byPath["task/a2.toml"] == "A")
  #expect(byPath["task/a1.toml"] == "M")
  #expect(byPath["task/keep.toml"] == "D")
  // Unchanged files (none here) are never reported; exactly the three changed paths appear.
  #expect(Set(changed.map { $0.path }) == ["task/a1.toml", "task/a2.toml", "task/keep.toml"])

  // Diffing a commit against itself reports nothing — the basis for "skip reindex on no-op sync".
  let none = try await driver.changedPaths(repoPath: root, from: c2, to: c2)
  #expect(none.isEmpty)
}

@Test func syncPlanningUsesDurableRemoteRefsForIncrementalPacks() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-incremental-sync-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let deviceA = root.appendingPathComponent("deviceA", isDirectory: true)
  let deviceB = root.appendingPathComponent("deviceB", isDirectory: true)
  let bundleURL = root.appendingPathComponent("a1.bundle")
  let driver = BundledLibGit2RepositoryDriver()
  let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local")

  try await driver.ensureRepository(at: deviceA, mainBranch: "main", deviceBranch: "main")
  let firstURL = deviceA.appendingPathComponent("task/a1.toml")
  try FileManager.default.createDirectory(at: firstURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("title = \"A1\"\n".utf8).write(to: firstURL)
  try await driver.stageAllVaultFiles(repoPath: deviceA, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  let a1 = try #require(await driver.commit(repoPath: deviceA, message: "A1", identity: identity, branch: "main"))
  try await driver.createBundle(repoPath: deviceA, baseCommit: nil, headCommit: a1, branch: "main", destination: bundleURL)

  try await driver.ensureRepository(at: deviceB, mainBranch: "main", deviceBranch: "main")
  let imported = try await driver.importBundle(bundleURL, repoPath: deviceB, remoteDeviceId: "deviceA", branch: "main")
  #expect(imported.branch == GitRefPolicy.pendingRemoteTrackingBranch(deviceId: "deviceA"))
  try await driver.updateLocalBranch(repoPath: deviceB, branch: GitRefPolicy.remoteTrackingBranch(deviceId: "deviceA"), to: imported.headCommit)
  try await driver.deleteLocalBranch(repoPath: deviceB, branch: imported.branch)

  let secondURL = deviceA.appendingPathComponent("task/a2.toml")
  try Data("title = \"A2\"\n".utf8).write(to: secondURL)
  try await driver.stageAllVaultFiles(repoPath: deviceA, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  let a2 = try #require(await driver.commit(repoPath: deviceA, message: "A2", identity: identity, branch: "main"))

  let repoA = LibGit2VaultRepository(repoPath: deviceA, repoId: "vault", deviceId: "deviceA", driver: driver)
  let reloadedRepoB = LibGit2VaultRepository(repoPath: deviceB, repoId: "vault", deviceId: "deviceB", driver: driver)
  let remoteHeads = try await reloadedRepoB.readLocalRefs()
  #expect(remoteHeads.heads["refs/remotes/deviceA/main"] == a1)

  let plan = try await repoA.commits(remoteNeeds: "main", remoteHeads: remoteHeads)
  #expect(plan.baseCommit == a1)
  #expect(plan.headCommit == a2)
  #expect(plan.commits == [a2])
}

@Test func bundledLibGit2DriverRejectsBackwardRemoteTrackingRefUpdates() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-ref-backward-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let source = root.appendingPathComponent("source", isDirectory: true)
  let destination = root.appendingPathComponent("destination", isDirectory: true)
  let oldBundleURL = root.appendingPathComponent("old.bundle")
  let newBundleURL = root.appendingPathComponent("new.bundle")
  let driver = BundledLibGit2RepositoryDriver()
  let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local")

  try await driver.ensureRepository(at: source, mainBranch: "main", deviceBranch: "main")
  let firstURL = source.appendingPathComponent("task/a1.toml")
  try FileManager.default.createDirectory(at: firstURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("title = \"A1\"\n".utf8).write(to: firstURL)
  try await driver.stageAllVaultFiles(repoPath: source, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  let oldHead = try #require(await driver.commit(repoPath: source, message: "A1", identity: identity, branch: "main"))
  try await driver.createBundle(repoPath: source, baseCommit: nil, headCommit: oldHead, branch: "main", destination: oldBundleURL)

  let secondURL = source.appendingPathComponent("task/a2.toml")
  try Data("title = \"A2\"\n".utf8).write(to: secondURL)
  try await driver.stageAllVaultFiles(repoPath: source, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  let newHead = try #require(await driver.commit(repoPath: source, message: "A2", identity: identity, branch: "main"))
  try await driver.createBundle(repoPath: source, baseCommit: oldHead, headCommit: newHead, branch: "main", destination: newBundleURL)

  try await driver.ensureRepository(at: destination, mainBranch: "main", deviceBranch: "main")
  let oldImported = try await driver.importBundle(oldBundleURL, repoPath: destination, remoteDeviceId: "deviceA", branch: "main")
  try await driver.updateLocalBranch(repoPath: destination, branch: GitRefPolicy.remoteTrackingBranch(deviceId: "deviceA"), to: oldImported.headCommit)
  try await driver.deleteLocalBranch(repoPath: destination, branch: oldImported.branch)
  let newImported = try await driver.importBundle(newBundleURL, repoPath: destination, remoteDeviceId: "deviceA", branch: "main")
  try await driver.updateLocalBranch(repoPath: destination, branch: GitRefPolicy.remoteTrackingBranch(deviceId: "deviceA"), to: newImported.headCommit)
  try await driver.deleteLocalBranch(repoPath: destination, branch: newImported.branch)

  await #expect(throws: LibGit2RepositoryError.self) {
    _ = try await driver.importBundle(oldBundleURL, repoPath: destination, remoteDeviceId: "deviceA", branch: "main")
  }
  let remoteRef = GitRefPolicy.remoteTrackingBranch(deviceId: "deviceA")
  #expect((try await driver.refs(repoPath: destination, names: [remoteRef]))[remoteRef] == newHead)
}

@Test func fakeDuplexBluetoothPairThenSyncTransfersOnlyGitChangesIncrementally() async throws {
#if canImport(CoreBluetooth)
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-duplex-pair-sync-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let repoAPath = root.appendingPathComponent("deviceA", isDirectory: true)
  let repoBPath = root.appendingPathComponent("deviceB", isDirectory: true)
  let driver = BundledLibGit2RepositoryDriver()
  try await driver.ensureRepository(at: repoAPath, mainBranch: "main", deviceBranch: "main")
  try await driver.ensureRepository(at: repoBPath, mainBranch: "main", deviceBranch: "main")

  let deviceASigningKey = P256.Signing.PrivateKey()
  let deviceBSigningKey = P256.Signing.PrivateKey()
  let deviceAAgreementKey = P256.KeyAgreement.PrivateKey()
  let deviceBAgreementKey = P256.KeyAgreement.PrivateKey()
  let deviceAPeer = PairedDevice(
    id: "deviceA",
    name: "Device A",
    publicKey: deviceASigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: deviceAAgreementKey.publicKey.rawRepresentation
  )
  let deviceBPeer = PairedDevice(
    id: "deviceB",
    name: "Device B",
    publicKey: deviceBSigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: deviceBAgreementKey.publicKey.rawRepresentation
  )
  let repoA = LibGit2VaultRepository(repoPath: repoAPath, repoId: "vault", deviceId: "deviceA", driver: driver)
  let repoB = LibGit2VaultRepository(repoPath: repoBPath, repoId: "vault", deviceId: "deviceB", driver: driver)
  let link = FakeDuplexBluetoothLink(knobs: FakeDuplexBluetoothKnobs(smallMTU: 180))
  let transportAEvents = RecordingSyncTransportEventSink()
  let transportBEvents = RecordingSyncTransportEventSink()
  // The product's request timeout (30 s), not a short one: a passive side's heads reply
  // runs its preflight commit first, and under gate load the first one here that commits
  // real changes (device A's, in the third sync) once took over 2 s, so B's heads wait
  // ended the sync with "Timed out reaching the sync peer". This test checks transfers.
  let configuration = BluetoothSyncConfiguration(chunkSize: 32)

  let transportA = CoreBluetoothSyncTransport(
    configuration: configuration,
    bundleDirectory: root.appendingPathComponent("transportA", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "deviceA",
    headProvider: repoA,
    bundleProvider: repoA,
    pairedPeerProvider: { deviceId in deviceId == "deviceB" ? deviceBPeer : nil },
    passiveLocalChangePreflight: {
      try await repoA.commitLocalChanges(deviceId: "deviceA")
    },
    writeLock: NoopRepoWriteLock(),
    passiveBundleHandler: { url, manifest, peer in
      await SyncCoordinator(
        repository: repoA,
        transport: UnavailableSyncTransport(reason: "passive"),
        draftState: EmptyDraftState(),
        statusSink: RecordingStatusSink(),
        state: PersistentSyncState(repoId: "vault", deviceId: "deviceA", pairedDevices: ["deviceB": deviceBPeer]),
        writeSection: NoopRepoWriteLock()
      ).applyReceivedBundle(url, manifest: manifest, from: peer)
    },
    outboundEnvelopeOverride: { envelope in
      try await link.deliver(from: "deviceA", envelope: envelope)
    },
    signingPrivateKeyProvider: { deviceASigningKey },
    keyAgreementPrivateKeyProvider: { deviceAAgreementKey }
  )
  let transportB = CoreBluetoothSyncTransport(
    configuration: configuration,
    bundleDirectory: root.appendingPathComponent("transportB", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "deviceB",
    headProvider: repoB,
    bundleProvider: repoB,
    pairedPeerProvider: { deviceId in deviceId == "deviceA" ? deviceAPeer : nil },
    passiveLocalChangePreflight: {
      try await repoB.commitLocalChanges(deviceId: "deviceB")
    },
    writeLock: NoopRepoWriteLock(),
    passiveBundleHandler: { url, manifest, peer in
      await SyncCoordinator(
        repository: repoB,
        transport: UnavailableSyncTransport(reason: "passive"),
        draftState: EmptyDraftState(),
        statusSink: RecordingStatusSink(),
        state: PersistentSyncState(repoId: "vault", deviceId: "deviceB", pairedDevices: ["deviceA": deviceAPeer]),
        writeSection: NoopRepoWriteLock()
      ).applyReceivedBundle(url, manifest: manifest, from: peer)
    },
    outboundEnvelopeOverride: { envelope in
      try await link.deliver(from: "deviceB", envelope: envelope)
    },
    signingPrivateKeyProvider: { deviceBSigningKey },
    keyAgreementPrivateKeyProvider: { deviceBAgreementKey }
  )
  transportA.eventSink = { kind, token, message in
    Task {
      await transportAEvents.record(kind: kind, token: token, message: message)
    }
  }
  transportB.eventSink = { kind, token, message in
    Task {
      await transportBEvents.record(kind: kind, token: token, message: message)
    }
  }
  await link.attach(deviceId: "deviceA", transport: transportA)
  await link.attach(deviceId: "deviceB", transport: transportB)

  let taskURL = repoAPath.appendingPathComponent("task/a.toml")
  try FileManager.default.createDirectory(at: taskURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("title = \"A task\"\n".utf8).write(to: taskURL)
  let resultAB = await SyncCoordinator(
    repository: repoA,
    transport: transportA,
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault", deviceId: "deviceA", pairedDevices: ["deviceB": deviceBPeer]),
    writeSection: NoopRepoWriteLock()
  ).syncWithDevice(deviceBPeer)
  #expect(resultAB.status == .complete)
  // The events are recorded from tasks: wait for the last ones each side reports.
  try await waitUntil {
    let aDone = await transportAEvents.messages(kind: .progress).contains("received_sync_result_complete")
    let bDone = await transportBEvents.messages(kind: .progress).contains("sending_sync_result_complete")
    return aDone && bDone
  }
  let transportAProgress = await transportAEvents.messages(kind: .progress)
  let transportBProgress = await transportBEvents.messages(kind: .progress)
  #expect(transportAProgress.contains("sending_bundle_manifest"))
  #expect(transportAProgress.contains("sent_bundle_manifest_waiting_for_ack"))
  #expect(transportAProgress.contains("received_sync_result_complete"))
  #expect(transportBProgress.contains("received_bundle_manifest"))
  #expect(transportBProgress.contains("applying_received_bundle"))
  #expect(transportBProgress.contains("sending_sync_result_complete"))

  let refsB = try await driver.refs(repoPath: repoBPath, names: [GitRefPolicy.remoteTrackingBranch(deviceId: "deviceA")])
  #expect(refsB[GitRefPolicy.remoteTrackingBranch(deviceId: "deviceA")] != nil)
  #expect(try String(contentsOf: repoBPath.appendingPathComponent("task/a.toml"), encoding: .utf8).contains("A task"))
  let stateBURL = repoBPath.appendingPathComponent(".poutine/sync-state.json")
  #expect(try String(contentsOf: stateBURL, encoding: .utf8).contains(#""deviceA""#))

  let noteURL = repoBPath.appendingPathComponent("note/b.md")
  try FileManager.default.createDirectory(at: noteURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("# B note\n".utf8).write(to: noteURL)
  let resultBA = await SyncCoordinator(
    repository: repoB,
    transport: transportB,
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault", deviceId: "deviceB", pairedDevices: ["deviceA": deviceAPeer]),
    writeSection: NoopRepoWriteLock()
  ).syncWithDevice(deviceAPeer)
  #expect(resultBA.status == .complete)
  #expect(try String(contentsOf: repoAPath.appendingPathComponent("note/b.md"), encoding: .utf8).contains("B note"))

  let aSecondURL = repoAPath.appendingPathComponent("task/a-second.toml")
  try Data("title = \"A second task\"\n".utf8).write(to: aSecondURL)
  let bSecondURL = repoBPath.appendingPathComponent("note/b-second.md")
  try Data("# B second note\n".utf8).write(to: bSecondURL)
  let resultBoth = await SyncCoordinator(
    repository: repoB,
    transport: transportB,
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault", deviceId: "deviceB", pairedDevices: ["deviceA": deviceAPeer]),
    writeSection: NoopRepoWriteLock()
  ).syncWithDevice(deviceAPeer)
  if resultBoth.status != .complete {
    Issue.record("Simultaneous change sync failed: \(resultBoth.message ?? "no message")")
    Issue.record("Transport A progress: \(await transportAEvents.messages(kind: .progress))")
    Issue.record("Transport B progress: \(await transportBEvents.messages(kind: .progress))")
    Issue.record("Transport A errors: \(await transportAEvents.messages(kind: .error))")
    Issue.record("Transport B errors: \(await transportBEvents.messages(kind: .error))")
  }
  #expect(resultBoth.status == .complete)
  #expect(try String(contentsOf: repoAPath.appendingPathComponent("note/b-second.md"), encoding: .utf8).contains("B second note"))
  #expect(try String(contentsOf: repoBPath.appendingPathComponent("task/a-second.toml"), encoding: .utf8).contains("A second task"))

  let manifestCountBeforeNoop = await link.envelopeCount { envelope in
    if case .bundleManifest = envelope { return true }
    return false
  }
  let headsB = try await repoB.readLocalRefs()
  let noChangePlan = try await repoA.commits(remoteNeeds: "main", remoteHeads: headsB)
  #expect(!noChangePlan.hasCommits)
  let noopResult = await SyncCoordinator(
    repository: repoA,
    transport: transportA,
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault", deviceId: "deviceA", pairedDevices: ["deviceB": deviceBPeer]),
    writeSection: NoopRepoWriteLock()
  ).syncWithDevice(deviceBPeer)
  #expect(noopResult.status == .complete)
  let manifestCountAfterNoop = await link.envelopeCount { envelope in
    if case .bundleManifest = envelope { return true }
    return false
  }
  #expect(manifestCountAfterNoop == manifestCountBeforeNoop)
#endif
}

@Test func libGit2VaultRepositoryRejectsImportedBundleThatDoesNotMatchRequestedPlan() async {
  let driver = RecordingBootstrapGitDriver()
  let repository = LibGit2VaultRepository(
    repoPath: URL(fileURLWithPath: "/tmp/vault"),
    repoId: "vault",
    deviceId: "iphone_alex",
    driver: driver
  )
  let expectedPlan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "expected-head", commits: ["expected-head"])

  await #expect(throws: SyncProtocolError.invalidEnvelope) {
    _ = try await repository.importBundle(
      URL(fileURLWithPath: "/tmp/incoming.bundle"),
      from: PairedDevice(id: "ipad_alex", name: "iPad"),
      expectedPlan: expectedPlan
    )
  }
  #expect(await driver.updatedBranches.isEmpty)
}

@Test func bundledLibGit2DriverMergesDivergentIndependentRepos() async throws {
  let fixture = bundledLibGit2TwoDeviceFixture(filePrefix: "poutine-divergent-sync")
  defer { try? FileManager.default.removeItem(at: fixture.root) }

  try await fixture.ensureDeviceA()
  let aHead = try await fixture.commitFile(on: fixture.deviceA, relativePath: "task/from-a.toml", contents: "title = \"from A\"\n", message: "A")

  try await fixture.ensureDeviceB()
  _ = try await fixture.commitFile(on: fixture.deviceB, relativePath: "note/from-b.md", contents: "# from B\n", message: "B")

  let imported = try await fixture.importBundleFromDeviceA(baseCommit: nil, headCommit: aHead)
  let merge = try await fixture.mergeImportedBundleIntoDeviceB(imported, conflictResolver: DefaultPoutineGitConflictResolver())

  #expect(merge == .clean)
  #expect(try String(contentsOf: fixture.deviceB.appendingPathComponent("task/from-a.toml"), encoding: .utf8).contains("from A"))
  #expect(try String(contentsOf: fixture.deviceB.appendingPathComponent("note/from-b.md"), encoding: .utf8).contains("from B"))
}

@Test func bundledLibGit2DriverReportsConflictsForDivergentSamePathChanges() async throws {
  let fixture = bundledLibGit2TwoDeviceFixture(filePrefix: "poutine-conflict-sync")
  defer { try? FileManager.default.removeItem(at: fixture.root) }

  try await fixture.ensureDeviceA()
  let aHead = try await fixture.commitFile(on: fixture.deviceA, relativePath: "task/shared.toml", contents: "title = \"from A\"\n", message: "A")

  try await fixture.ensureDeviceB()
  let bURL = fixture.deviceB.appendingPathComponent("task/shared.toml")
  _ = try await fixture.commitFile(on: fixture.deviceB, relativePath: "task/shared.toml", contents: "title = \"from B\"\n", message: "B")

  let imported = try await fixture.importBundleFromDeviceA(baseCommit: nil, headCommit: aHead)
  let merge = try await fixture.mergeImportedBundleIntoDeviceB(imported, conflictResolver: DefaultPoutineGitConflictResolver())

  guard case .conflicts(let conflicts) = merge else {
    Issue.record("Expected merge conflict, got \(merge)")
    return
  }
  #expect(conflicts.contains { $0.path == "task/shared.toml" })
  #expect(conflicts.contains { $0.localValue?.contains("from B") == true })
  #expect(conflicts.contains { $0.remoteValue?.contains("from A") == true })
  #expect(try String(contentsOf: bURL, encoding: .utf8).contains("from B"))
}

@Test func bundledLibGit2DriverUsesStructuredResolverForDifferentTomlFields() async throws {
  let fixture = bundledLibGit2TwoDeviceFixture(filePrefix: "poutine-structured-driver-conflict")
  defer { try? FileManager.default.removeItem(at: fixture.root) }

  try await fixture.ensureDeviceA()
  let sharedA = fixture.deviceA.appendingPathComponent("task/shared.toml")
  let baseHead = try await fixture.commitFile(on: fixture.deviceA, relativePath: "task/shared.toml", contents: "title = \"Original\"\nstatus = \"Todo\"\n", message: "Base")

  try FileManager.default.copyItem(at: fixture.deviceA, to: fixture.deviceB)

  try Data("title = \"Original\"\nstatus = \"Done\"\n".utf8).write(to: sharedA)
  try await fixture.driver.stageAllVaultFiles(repoPath: fixture.deviceA, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  let aHead = try #require(await fixture.driver.commit(repoPath: fixture.deviceA, message: "A status", identity: fixture.identity, branch: "main"))

  let sharedB = fixture.deviceB.appendingPathComponent("task/shared.toml")
  try Data("title = \"Local\"\nstatus = \"Todo\"\n".utf8).write(to: sharedB)
  try await fixture.driver.stageAllVaultFiles(repoPath: fixture.deviceB, excluding: MobileVaultBootstrapper.gitExcludedPaths)
  _ = try #require(await fixture.driver.commit(repoPath: fixture.deviceB, message: "B title", identity: fixture.identity, branch: "main"))

  let imported = try await fixture.importBundleFromDeviceA(baseCommit: baseHead, headCommit: aHead)
  PoutineMobileJSRuntime.install()
  let merge = try await fixture.mergeImportedBundleIntoDeviceB(imported, conflictResolver: StructuredPoutineGitConflictResolver())

  #expect(merge == .clean)
  let merged = try String(contentsOf: sharedB, encoding: .utf8)
  #expect(merged.contains("title = \"Local\""))
  #expect(merged.contains("status = \"Done\""))
}

@Test func mobileVaultBootstrapCreatesUsableVaultWhenGitBackendIsUnavailable() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-mobile-bootstrap-degraded-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let bootstrapper = MobileVaultBootstrapper(
    fileSystem: SandboxedMobileVaultFileSystemAdapter(vaultRoot: root),
    gitDriver: UnavailableLibGit2RepositoryDriver()
  )

  let result = try await bootstrapper.bootstrapIfNeeded(repoId: "vault_mobile", deviceId: "iphone_alex")

  #expect(result.status == .createdWithoutGit)
  #expect(!result.gitBackendAvailable)
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(VaultObjectDirectories.task).path))
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("tasks").path))
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("settings/settings.yaml").path))
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent("project/project_inbox.toml").path))
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(".poutine/bootstrap.json").path))
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(".poutine/git-unavailable.json").path))

  let second = try await bootstrapper.bootstrapIfNeeded(repoId: "vault_mobile", deviceId: "iphone_alex")

  #expect(second.status == .ready)
  #expect(!second.gitBackendAvailable)
}

@Test func mobileVaultBootstrapCanStillFailFastWhenDegradedGitIsDisabled() async {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-mobile-bootstrap-fail-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let bootstrapper = MobileVaultBootstrapper(
    fileSystem: SandboxedMobileVaultFileSystemAdapter(vaultRoot: root),
    gitDriver: UnavailableLibGit2RepositoryDriver(),
    allowsDegradedGitBootstrap: false
  )

  await #expect(throws: LibGit2RepositoryError.backendUnavailable) {
    try await bootstrapper.bootstrapIfNeeded(repoId: "vault_mobile", deviceId: "iphone_alex")
  }
}

@Test func mobilePaperEditingCapabilitiesAreIPadOnlyAndPreserveFailureStates() {
  let ipad = MobilePaperEditingCapabilities(policy: PoutineMobilePlatformPolicy(deviceKind: .iPad))
  let iphone = MobilePaperEditingCapabilities(policy: PoutineMobilePlatformPolicy(deviceKind: .iPhone))

  #expect(ipad.supportsPencilInput)
  #expect(ipad.supportsUndo)
  #expect(ipad.supportsEraser)
  #expect(ipad.prefersPencilOnlyDrawing)
  #expect(ipad.showsRecognitionFailureState)
  #expect(ipad.autosavesAtomically)
  #expect(!iphone.supportsPencilInput)
  #expect(!iphone.supportsUndo)
  #expect(!iphone.supportsEraser)
}

@Test func digitalPageEditingSessionTracksUndoForInkChanges() {
  let page = DigitalPaperPage(id: "paper_1", date: "2026-05-25", rows: [DigitalPaperRow(id: "row_1", type: .task)])
  var session = DigitalPaperEditingSession(page: page)

  session.recordEdit(.ink) { draft in
    draft.rows[0] = draft.rows[0].updatingCell(.name, renderedImageData: Data("cell image".utf8))
  }

  #expect(session.canUndo)
  #expect(session.page.rows[0].cells[.name]?.status == .recognizing)
  session.undoLastEdit()
  #expect(!session.canUndo)
  #expect(session.page == page)
}

@Test func digitalPageFileStorePersistsInkSidecarJSON() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-page-store-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let page = DigitalPaperPage(
    id: "paper_00000001",
    date: "2026-05-25",
    name: "Persisted page",
    rows: [DigitalPaperRow(id: "row_1", type: .note, height: 80, cells: [.body: HandwritingCell(recognizedText: "Saved ink text", status: .recognized)])]
  )
  let store = DigitalPaperFileStore(repoPath: root)

  let url = try await store.saveInkDocument(page.inkDocument())
  let loaded = try store.loadInkDocument(paperId: page.id)

  #expect(url.path.hasSuffix("paper/paper_00000001.ink.json"))
  #expect(loaded.paperId == page.id)
  #expect(loaded.rows.first?.cells.first?.extractedText == "Saved ink text")
}

@Test func digitalPaperInkCellPersistsLastRecognizedTextStrokeFingerprint() throws {
  // Regression: prior to this, DigitalInkCell did not store the fingerprint,
  // so every cell with ink re-HTRed on every page open because
  // reconcileRecognitionTargets compared against nil.
  let timestamp = fixtureISODate("2026-05-25T10:00:00Z")
  let cell = DigitalInkCell(
    key: .title,
    extractedText: "Ship the editor",
    recognitionStatus: .recognized,
    lastRecognizedTextStrokeFingerprint: "text-v1:abc\ndef",
    updatedAt: timestamp
  )
  let document = DigitalPaperInkDocument(
    paperId: "paper_fingerprint",
    createdAt: timestamp,
    updatedAt: timestamp,
    rows: [
      DigitalInkRow(id: "row_1", type: .task, startOffset: 0, endOffset: 120, height: 120, cells: [cell]),
    ]
  )

  let decoded = try DigitalPaperInkDocument.decodeJSON(document.encodedJSON())
  let roundtripped = decoded.rows.first?.cells.first(where: { $0.key == .title })
  #expect(roundtripped?.lastRecognizedTextStrokeFingerprint == "text-v1:abc\ndef")
  // And the projection to HandwritingCell carries it through.
  #expect(roundtripped?.handwritingCell.lastRecognizedTextStrokeFingerprint == "text-v1:abc\ndef")
}

@Test func digitalPageTableLayoutPersistsColumnWidthsRowTypesAndCellText() throws {
  let layout = PaperTableLayout().resizingColumn(.title, to: 520)
  let timestamp = fixtureISODate("2026-05-25T10:00:00Z")
  let document = DigitalPaperInkDocument(
    paperId: "paper_table",
    createdAt: timestamp,
    updatedAt: timestamp,
    tableLayout: layout,
    rows: [
      DigitalInkRow(
        id: "row_1",
        type: .task,
        startOffset: 0,
        endOffset: 120,
        height: 120,
        cells: [
          DigitalInkCell(key: .title, extractedText: "Ship the editor"),
          DigitalInkCell(key: .body, extractedText: "Keep ink visible"),
        ]
      ),
    ]
  )

  let decoded = try DigitalPaperInkDocument.decodeJSON(document.encodedJSON())

  #expect(decoded.tableLayout.columns.first { $0.key == .title }?.width == 520)
  #expect(decoded.tableLayout.columns.first { $0.key == .title }?.label == "Title/Body")
  #expect(decoded.rows.first?.type == .task)
  #expect(decoded.rows.first?.height == 120)
  #expect(decoded.rows.first?.cells.contains { $0.key == .title && $0.extractedText == "Ship the editor" } == true)
}

@Test func digitalPaperInkDocumentRebuildsRuntimePaperFromCoreModel() {
  let timestamp = fixtureISODate("2026-05-25T10:00:00Z")
  let document = DigitalPaperInkDocument(
    paperId: "paper_rebuild",
    createdAt: timestamp,
    updatedAt: timestamp,
    tableLayout: PaperTableLayout().resizingColumn(.title, to: 530),
    headerCells: [
      DigitalInkCell(key: .date, extractedText: "2026-05-25", recognitionStatus: .recognized, updatedAt: timestamp),
      DigitalInkCell(key: .name, extractedText: "Planning", recognitionStatus: .recognized, updatedAt: timestamp),
      DigitalInkCell(key: .project, extractedText: "project_1", recognitionStatus: .recognized, updatedAt: timestamp),
      DigitalInkCell(key: .participants, extractedText: "person_1, person_2", recognitionStatus: .recognized, updatedAt: timestamp),
    ],
    rows: [
      DigitalInkRow(
        id: "row_1",
        type: .task,
        objectId: "task_1",
        savedObjectFields: ["title": "Ship editor"],
        startOffset: 0,
        endOffset: 120,
        height: 120,
        cells: [
          DigitalInkCell(key: .title, extractedText: "Ship editor", generatedText: "Ship editor.", recognitionStatus: .recognized, updatedAt: timestamp),
          DigitalInkCell(key: .dueDate, extractedText: "Friday", generatedText: "2026-05-29", recognitionStatus: .recognized, updatedAt: timestamp),
        ]
      ),
    ]
  )

  let page = document.page()

  #expect(page.id == "paper_rebuild")
  #expect(page.date == "2026-05-25")
  #expect(page.name == "Planning")
  #expect(page.projectId == "project_1")
  #expect(page.participants == ["person_1", "person_2"])
  #expect(page.tableLayout.columns.first { $0.key == .title }?.width == 530)
  #expect(page.rows.first?.objectId == "task_1")
  #expect(page.rows.first?.savedObjectFields?["title"] == "Ship editor")
  #expect(page.rows.first?.cells[.title]?.generatedText == "Ship editor.")
}

@Test func digitalPageMapsStrokeMidpointsToRowAndCell() {
  let page = DigitalPaperPage(
    id: "paper_table",
    date: "2026-05-25",
    rows: [
      DigitalPaperRow(id: "row_1", type: .task, height: 100),
      DigitalPaperRow(id: "row_2", type: .note, height: 120),
    ]
  )

  let titleX = PaperTableLayout.defaultColumns[0].width + 4
  let titleBodyX = PaperTableLayout.defaultColumns[0].width + PaperTableLayout.defaultColumns[1].width - 4

  #expect(page.rowAndCellForStrokeMidpoint(x: titleX, y: 50)?.rowId == "row_1")
  #expect(page.rowAndCellForStrokeMidpoint(x: titleX, y: 50)?.cellKey == .title)
  #expect(page.rowAndCellForStrokeMidpoint(x: titleBodyX, y: 140)?.rowId == "row_2")
  #expect(page.rowAndCellForStrokeMidpoint(x: titleBodyX, y: 140)?.cellKey == .title)
}

@Test func digitalPageOnlyMaterializesBottomRowForInkInEditableBottomCells() {
  let page = DigitalPaperPage(
    id: "paper_table",
    date: "2026-05-25",
    rows: [
      DigitalPaperRow(id: "row_1", type: .task, height: 100),
    ]
  )
  let typeX = 4.0
  let titleX = PaperTableLayout.defaultColumns[0].width + 4
  let belowRealRowY = 110.0
  let belowSyntheticRowY = 210.0

  #expect(page.visibleRowAndCellForStrokeMidpoint(x: titleX, y: belowRealRowY)?.rowId == "new_2")
  #expect(page.rowsForInfiniteScroll.last?.type == .task)
  #expect(page.shouldMaterializeBottomRowForStrokeMidpoint(x: titleX, y: belowRealRowY))
  #expect(!page.shouldMaterializeBottomRowForStrokeMidpoint(x: typeX, y: belowRealRowY))
  #expect(!page.shouldMaterializeBottomRowForStrokeMidpoint(x: titleX, y: 50))
  #expect(page.shouldMaterializeBottomRowForStrokeMidpoint(x: titleX, y: belowSyntheticRowY))
}

@Test func digitalPageBuildsCreatePayloadFieldsFromCells() {
  let row = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "Ship table editor", status: .recognized),
      .body: HandwritingCell(recognizedText: "Persist the cells", status: .recognized),
      .assignee: HandwritingCell(recognizedText: "person_alex", status: .recognized),
      .dueDate: HandwritingCell(recognizedText: "2026-06-01", status: .recognized),
      .urgent: HandwritingCell(recognizedText: "yes", status: .recognized),
    ]
  )
  let page = DigitalPaperPage(id: "paper_table", date: "2026-05-25", rows: [row])

  let fields = page.createPayloadFields(for: row)

  #expect(fields["title"] == "Ship table editor")
  #expect(fields["body"] == "Persist the cells")
  #expect(fields["assignee"] == "person_alex")
  #expect(fields["dueDate"] == "2026-06-01")
  #expect(fields["urgent"] == "true")
  #expect(fields["extracted"]?.contains("Persist the cells") == true)
  #expect(page.canCreateObject(from: row))
  #expect(page.createPayloadValidationError(for: row) == nil)
}

@Test func digitalPaperRowPresentationSharesDisplayAndCreatePayloadSelection() {
  let row = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "ship\neditor", generatedText: "Ship editor.", status: .recognized),
      .body: HandwritingCell(recognizedText: "write\ntests", generatedText: "Write tests.", status: .recognized),
      .assignee: HandwritingCell(recognizedText: "Alex", generatedText: "person_alex", status: .recognized),
      .dueDate: HandwritingCell(recognizedText: "Friday", generatedText: "2026-05-29", status: .recognized),
      .urgent: HandwritingCell(recognizedText: "Y", generatedText: "Yes", status: .recognized),
    ],
    assigneeId: "person_alex",
    urgent: true,
    dueDate: "2026-05-29"
  )
  let presentation = DigitalPaperRowPresentation(row: row) { id in
    id == "person_alex" ? "Alex Morgan" : nil
  }
  let page = DigitalPaperPage(id: "paper_table", date: "2026-05-25", rows: [row])

  #expect(presentation.extractedText[.title] == "ship editor write tests")
  #expect(presentation.extractedText[.assignee] == digitalPageNoExtractedTextPlaceholder)
  #expect(presentation.generatedText[.title] == "Ship editor.\nWrite tests.")
  #expect(presentation.generatedText[.assignee] == "Alex Morgan")
  #expect(presentation.generatedText[.dueDate] == digitalPageDueDateDisplayText("2026-05-29"))
  #expect(presentation.generatedText[.urgent] == "Yes")
  #expect(presentation.payloadFields == page.createPayloadFields(for: row))
}

@Test func digitalPageTaskPayloadNormalizesOcrTextToSingleLines() {
  let taskRow = DigitalPaperRow(
    id: "row_task",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "Ship table\neditor", status: .recognized),
      .body: HandwritingCell(recognizedText: "Persist\ncells", status: .recognized),
      .assignee: HandwritingCell(recognizedText: "Alex\nMorgan", status: .recognized),
    ]
  )
  let noteRow = DigitalPaperRow(
    id: "row_note",
    type: .note,
    cells: [
      .title: HandwritingCell(recognizedText: "Meeting\nnotes", status: .recognized),
      .body: HandwritingCell(recognizedText: "Keep\nline breaks", status: .recognized),
    ]
  )
  let page = DigitalPaperPage(id: "paper_table", date: "2026-05-25", rows: [taskRow, noteRow])

  let taskFields = page.createPayloadFields(for: taskRow)
  let noteFields = page.createPayloadFields(for: noteRow)

  #expect(digitalPageTaskSingleLineText("One\nTwo\r\nThree") == "One Two Three")
  #expect(taskFields["title"] == "Ship table editor")
  #expect(taskFields["body"] == "Persist cells")
  #expect(taskFields["assignee"] == "Alex Morgan")
  #expect(taskFields["extracted"]?.contains("\n") == false)
  #expect(noteFields["title"] == "Meeting\nnotes")
  #expect(noteFields["body"] == "Keep\nline breaks")
  #expect(noteFields["extracted"]?.contains("\n") == true)
}

@Test func digitalPageBuildsTitleAndBodyFromSingleTitleBodyColumn() {
  let row = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "ship the table editor", generatedText: "Ship the table editor.", status: .recognized),
    ]
  )
  let page = DigitalPaperPage(id: "paper_table", date: "2026-05-25", rows: [row])

  let fields = page.createPayloadFields(for: row)

  #expect(fields["title"] == "Ship the table editor.")
  #expect(fields["body"] == "Ship the table editor.")
  #expect(page.canCreateObject(from: row))
}

@Test func digitalPageRequiresValidTitleBodyAndRecognitionBeforeCreatingRowObject() {
  let page = DigitalPaperPage(id: "paper_table", date: "2026-05-25")
  let validRow = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "Ship table editor", status: .recognized),
      .body: HandwritingCell(recognizedText: "Persist the cells", status: .recognized),
    ]
  )
  let missingTitleBody = DigitalPaperRow(
    id: "row_2",
    type: .task,
    cells: [:]
  )
  let recognizingTitle = DigitalPaperRow(
    id: "row_3",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "Ship table editor", status: .recognizing),
      .body: HandwritingCell(recognizedText: "Persist the cells", status: .recognized),
    ]
  )
  let invalidDueDate = DigitalPaperRow(
    id: "row_4",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "Ship table editor", status: .recognized),
      .body: HandwritingCell(recognizedText: "Persist the cells", status: .recognized),
      .dueDate: HandwritingCell(recognizedText: "tomorrow", status: .recognized),
    ]
  )
  let placeholderTitle = DigitalPaperRow(
    id: "row_placeholder_title",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: digitalPageNoExtractedTextPlaceholder, status: .recognized),
      .body: HandwritingCell(recognizedText: "Persist the cells", status: .recognized),
    ]
  )
  let createdRow = DigitalPaperRow(
    id: "row_5",
    type: .note,
    objectId: "note_1",
    cells: [
      .title: HandwritingCell(recognizedText: "A note", status: .recognized),
      .body: HandwritingCell(recognizedText: "Already created", status: .recognized),
    ]
  )

  #expect(page.canCreateObject(from: validRow))
  #expect(page.createPayloadValidationError(for: missingTitleBody) == "Title is required.")
  #expect(page.createPayloadValidationError(for: recognizingTitle) == "Handwriting recognition is still running.")
  #expect(page.createPayloadValidationError(for: invalidDueDate) == "Due date must be YYYY-MM-DD.")
  #expect(page.createPayloadValidationError(for: placeholderTitle) == "Title is required.")
  #expect(page.createPayloadValidationError(for: createdRow) == "Row has already been created.")
}

@Test func digitalPagePrefersGeneratedRecognitionForCreatePayloadFields() {
  let row = DigitalPaperRow(
    id: "row_1",
    type: .task,
    cells: [
      .title: HandwritingCell(recognizedText: "ship table", generatedText: "Ship the table editor", status: .recognized),
      .assignee: HandwritingCell(recognizedText: "Alex", generatedText: "person_alex", status: .recognized),
      .dueDate: HandwritingCell(recognizedText: "tomorrow", generatedText: "2026-06-01", status: .recognized),
      .urgent: HandwritingCell(recognizedText: "✓", generatedText: "Yes", status: .recognized),
    ]
  )
  let page = DigitalPaperPage(id: "paper_table", date: "2026-05-25", rows: [row])

  let fields = page.createPayloadFields(for: row)

  #expect(fields["title"] == "Ship the table editor")
  #expect(fields["assignee"] == "person_alex")
  #expect(fields["dueDate"] == "2026-06-01")
  #expect(fields["urgent"] == "true")
  #expect(fields["extracted"]?.contains("Ship the table editor") == true)
}

@Test func digitalPageNotePayloadIgnoresTaskOnlyFields() {
  let row = DigitalPaperRow(
    id: "row_note",
    type: .note,
    cells: [
      .title: HandwritingCell(recognizedText: "Project notes", status: .recognized),
      .body: HandwritingCell(recognizedText: "Keep the freeform summary", status: .recognized),
      .assignee: HandwritingCell(recognizedText: "Alex", generatedText: "person_alex", status: .recognized),
      .dueDate: HandwritingCell(recognizedText: "tomorrow", generatedText: "2026-06-01", status: .recognized),
      .urgent: HandwritingCell(recognizedText: "Y", generatedText: "Yes", status: .recognized),
    ],
    assigneeId: "person_alex",
    urgent: true,
    dueDate: "2026-06-01"
  )
  let page = DigitalPaperPage(id: "paper_table", date: "2026-05-25", rows: [row])

  let fields = page.createPayloadFields(for: row)

  #expect(fields["title"] == "Project notes")
  #expect(fields["body"] == "Keep the freeform summary")
  #expect(fields["assignee"] == nil)
  #expect(fields["dueDate"] == nil)
  #expect(fields["urgent"] == nil)
  #expect(fields["extracted"] == "Project notes\nKeep the freeform summary")
  #expect(page.createPayloadValidationError(for: row) == nil)
}

@Test func digitalPageCanCreatePayloadFromSelectedTitleBodySource() {
  let row = DigitalPaperRow(
    id: "row_1",
    type: .note,
    cells: [
      .title: HandwritingCell(recognizedText: "rough\ntitle", generatedText: "Polished title", status: .recognized),
      .body: HandwritingCell(recognizedText: "rough\nbody", generatedText: "Polished body", status: .recognized),
    ]
  )
  let page = DigitalPaperPage(id: "paper_table", date: "2026-05-25", rows: [row])

  let modelFields = page.createPayloadFields(for: row, titleBodySource: .model)
  let ocrFields = page.createPayloadFields(for: row, titleBodySource: .ocr)
  let singleLineOcrFields = page.createPayloadFields(for: row, titleBodySource: .ocr, forceSingleLineTitleBody: true)

  #expect(modelFields["title"] == "Polished title")
  #expect(modelFields["body"] == "Polished body")
  #expect(ocrFields["title"] == "rough\ntitle")
  #expect(ocrFields["body"] == "rough\nbody")
  #expect(singleLineOcrFields["title"] == "rough title")
  #expect(singleLineOcrFields["body"] == "rough body")
  #expect(singleLineOcrFields["extracted"]?.contains("\n") == false)
}

@Test func digitalPageGeneratedTitleBodyPromptRequestsGrammarAndPunctuationImprovements() {
  let prompt = digitalPageGeneratedTitleBodyPrompt(rawText: "Ship table editor", rowType: .task)

  #expect(prompt.contains("Improve the grammar and punctuation of the input if useful."))
  #expect(prompt.contains("Output only the improved input text."))
  #expect(prompt.contains("Do not add commentary, explanation, labels, quotes, bullets, prefixes, suffixes, or feedback."))
  #expect(prompt.contains("If no improvement is needed, output the input exactly."))
  #expect(prompt.contains("Input:\nShip table editor"))
}

@Test func digitalPageTableLayoutDropsLegacyNonVisibleColumns() throws {
  let jsonText = """
  {
    "columns": [
      { "key": "type", "label": "Type", "width": 88, "minimumWidth": 76 },
      { "key": "title", "label": "Title/Body", "width": 560, "minimumWidth": 240 },
      { "key": "body", "label": "Body", "width": 320, "minimumWidth": 180 },
      { "key": "assignee", "label": "Assignee", "width": 140, "minimumWidth": 104 },
      { "key": "dueDate", "label": "Due Date", "width": 132, "minimumWidth": 104 },
      { "key": "urgent", "label": "Urgent", "width": 58, "minimumWidth": 58 },
      { "key": "extracted", "label": "Extracted", "width": 220, "minimumWidth": 160 },
      { "key": "create", "label": "Create", "width": 88, "minimumWidth": 76 }
    ]
  }
  """
  let json = Data(jsonText.utf8)

  let layout = try JSONDecoder().decode(PaperTableLayout.self, from: json)

  #expect(layout.columns.map(\.key) == [.type, .title, .assignee, .dueDate, .urgent])
  #expect(layout.columns.first { $0.key == .title }?.width == 560)
  #expect(layout.columns.first { $0.key == .urgent }?.width == 61)
  #expect(layout.columns.first { $0.key == .urgent }?.minimumWidth == 61)
}

@Test func digitalPageTableLayoutFitsScreenWidthByResizingTitleBodyColumn() {
  let layout = PaperTableLayout()
  let fittedWide = layout.fittingTitleColumn(toTotalWidth: 1024)
  let fittedNarrow = fittedWide.fittingTitleColumn(toTotalWidth: 768)

  #expect(fittedWide.columns.map(\.key) == [.type, .title, .assignee, .dueDate, .urgent])
  #expect(fittedWide.columns.first { $0.key == .urgent }?.width == 70)
  #expect(fittedWide.totalWidth == 1024)
  #expect(fittedWide.columns.first { $0.key == .title }?.width == 554)
  #expect(fittedNarrow.totalWidth == 768)
  #expect(fittedNarrow.columns.first { $0.key == .title }?.width == 298)
}

@Test func digitalPaperInkDocumentIncludesHeaderFieldsFromPaperRecord() {
  let page = DigitalPaperPage(
    id: "paper_header",
    date: "2026-05-25",
    name: "Planning",
    projectId: "project_1",
    participants: ["person_1", "person_2"]
  )
  let document = page.inkDocument()

  #expect(document.headerCells.contains { $0.key == .date && $0.extractedText == "2026-05-25" })
  #expect(document.headerCells.contains { $0.key == .name && $0.extractedText == "Planning" })
  #expect(document.headerCells.contains { $0.key == .project && $0.extractedText == "project_1" })
  #expect(document.headerCells.contains { $0.key == .participants && $0.extractedText == "person_1, person_2" })
}

@Test func digitalPageAppliesObjectMetadataToEmptyHeaderCells() {
  let page = DigitalPaperPage(id: "paper_header_metadata", date: "", name: "")
    .applyingObjectMetadata(
      date: "2026-05-25",
      name: "Planning",
      projectId: "project_mobile",
      taskId: "task_followup",
      participants: ["person_1", "person_2"]
    )

  #expect(page.date == "2026-05-25")
  #expect(page.name == "Planning")
  #expect(page.projectId == "project_mobile")
  #expect(page.taskId == "task_followup")
  #expect(page.participants == ["person_1", "person_2"])
  #expect(page.headerCells[.project]?.recognizedText == "project_mobile")
  #expect(page.headerCells[.participants]?.recognizedText == "person_1, person_2")
}

@Test func digitalPaperObjectMetadataDoesNotOverwriteRecognizedHeaderText() {
  let original = DigitalPaperPage(
    id: "paper_header_existing",
    date: "2026-05-24",
    name: "Existing",
    headerCells: [
      .project: HandwritingCell(recognizedText: "Handwritten Project", status: .recognized),
      .participants: HandwritingCell(recognizedText: "Handwritten Participants", status: .recognized),
    ]
  )

  let page = original.applyingObjectMetadata(
    projectId: "project_mobile",
    participants: ["person_1", "person_2"]
  )

  #expect(page.projectId == "project_mobile")
  #expect(page.participants == ["person_1", "person_2"])
  #expect(page.headerCells[.project]?.recognizedText == "Handwritten Project")
  #expect(page.headerCells[.participants]?.recognizedText == "Handwritten Participants")
}

@Test func digitalPageHeaderHitTestingTargetsProjectAndParticipantsCells() {
  let page = DigitalPaperPage(id: "paper_header_hit", date: "2026-05-25")

  #expect(page.headerCellKey(atX: 0, totalWidth: 1000) == .project)
  #expect(page.headerCellKey(atX: 419, totalWidth: 1000) == .project)
  #expect(page.headerCellKey(atX: 420, totalWidth: 1000) == .participants)
  #expect(page.headerCellKey(atX: 999, totalWidth: 1000) == .participants)
  #expect(page.headerCellKey(atX: -1, totalWidth: 1000) == nil)
  #expect(page.headerCellKey(atX: 1000, totalWidth: 1000) == nil)
}

@Test func digitalPaperInkDocumentDefaultsAMissingTableLayout() throws {
  let jsonText = """
  {
    "format": "poutine.paperInk.v2",
    "pageId": "paper_old",
    "createdAt": "2026-05-25T10:00:00Z",
    "updatedAt": "2026-05-25T10:00:00Z",
    "headerCells": [],
    "rows": []
  }
  """
  let json = Data(jsonText.utf8)

  let decoded = try DigitalPaperInkDocument.decodeJSON(json)

  #expect(decoded.tableLayout.columns.map(\.key) == [.type, .title, .assignee, .dueDate, .urgent])
  #expect(decoded.tableLayout.columns.first { $0.key == .title }?.label == "Title/Body")
}

@Test func digitalInkDocumentsCompactStrokesAndWarnWhenLarge() throws {
  let points = (0..<900).map { index in
    DigitalInkPoint(x: Double(index) * 0.1, y: Double(index) * 0.1)
  }
  let stroke = DigitalInkStroke(strokeId: "stroke_1", points: points)
  let document = DigitalPaperInkDocument(
    paperId: "paper_big",
    rows: [
      DigitalInkRow(
        id: "row_1",
        type: .note,
        startOffset: 0,
        endOffset: 100,
        height: 100,
        cells: [DigitalInkCell(key: .body, strokes: [stroke])]
      ),
    ]
  )

  let compacted = document.compacted(minimumPointDistance: 2, maximumPointCountPerStroke: 64)

  #expect(compacted.rows[0].cells[0].strokes[0].points.count <= 64)
  #expect(compacted.thumbnailPath == DigitalPaperInkDocument.thumbnailPath(paperId: "paper_big"))
  #expect(DigitalPaperSizeWarning(byteCount: DigitalPaperInkDocument.warningByteThreshold)?.severity == .warning)
  #expect(DigitalPaperSizeWarning(byteCount: DigitalPaperInkDocument.criticalByteThreshold)?.severity == .critical)
}

@Test func staleRecognitionDoesNotOverwriteManualCorrection() {
  let strokeTime = fixtureISODate("2026-05-25T10:00:00Z")
  let correctionTime = fixtureISODate("2026-05-25T10:01:00Z")
  let recognitionTime = fixtureISODate("2026-05-25T10:02:00Z")
  let cell = HandwritingCell(renderedImageData: Data("cell image".utf8), recognizedText: "", status: .recognizing, updatedAt: strokeTime)
    .correctingText("Corrected by user", at: correctionTime)

  let recognized = cell.applyingRecognition(text: "stale model text", strokeUpdatedAt: strokeTime, at: recognitionTime)

  #expect(recognized.recognizedText == "Corrected by user")
  #expect(recognized.status == .error)
  #expect(recognized.errorMessage?.contains("stale") == true)
}

@Test func failedRecognitionClearsRecognitionPhase() {
  let cell = HandwritingCell(
    renderedImageData: Data("cell image".utf8),
    recognizedText: "old text",
    status: .recognizing,
    phase: .norm
  )

  let failed = cell.markingRecognitionFailed("Vision failed")

  #expect(failed.status == .error)
  #expect(failed.phase == nil)
  #expect(failed.errorMessage == "Vision failed")
}

@Test func failedRecognitionCanStoreCurrentTextAndGeneratedPlaceholder() {
  let strokeTime = fixtureISODate("2026-05-25T10:00:00Z")
  let recognitionTime = fixtureISODate("2026-05-25T10:01:00Z")
  let row = DigitalPaperRow(
    id: "row_1",
    type: .task,
    height: 120,
    cells: [
      .dueDate: HandwritingCell(
        renderedImageData: Data("cell image".utf8),
        recognizedText: "old text",
        generatedText: "2026-05-26",
        status: .recognizing,
        updatedAt: strokeTime
      ),
    ]
  )

  let failed = row.applyingRecognition(
    DigitalPaperRecognitionUpdate(
      rowId: "row_1",
      cellKey: .dueDate,
      status: .error,
      text: "nonsense",
      generatedText: digitalPageNoExtractedTextPlaceholder,
      errorMessage: "Unable to normalize date.",
      textStrokeFingerprint: "fingerprint_1"
    ),
    at: recognitionTime
  )

  #expect(failed.cells[.dueDate]?.status == .error)
  #expect(failed.cells[.dueDate]?.recognizedText == "nonsense")
  #expect(failed.cells[.dueDate]?.generatedText == digitalPageNoExtractedTextPlaceholder)
  #expect(failed.cells[.dueDate]?.errorMessage == "Unable to normalize date.")
  #expect(failed.cells[.dueDate]?.lastRecognizedTextStrokeFingerprint == "fingerprint_1")
}

@Test func recognitionReplacesPreviouslyExtractedText() {
  let strokeTime = fixtureISODate("2026-05-25T10:00:00Z")
  let recognitionTime = fixtureISODate("2026-05-25T10:01:00Z")
  let cell = HandwritingCell(renderedImageData: Data("cell image".utf8), recognizedText: "old text", status: .recognizing, updatedAt: strokeTime)

  let recognized = cell.applyingRecognition(text: "new text", strokeUpdatedAt: strokeTime, at: recognitionTime)

  #expect(recognized.recognizedText == "new text")
  #expect(recognized.recognizedText != "old text\nnew text")
  #expect(recognized.status == .recognized)
  #expect(recognized.phase == nil)
}

@Test func recognitionClearsPreviousGeneratedTextWhenNoNewGeneratedTextExists() {
  let strokeTime = fixtureISODate("2026-05-25T10:00:00Z")
  let recognitionTime = fixtureISODate("2026-05-25T10:01:00Z")
  let cell = HandwritingCell(
    renderedImageData: Data("cell image".utf8),
    recognizedText: "old text",
    generatedText: "Old generated text.",
    status: .recognizing,
    updatedAt: strokeTime
  )

  let recognized = cell.applyingRecognition(text: "new text", generatedText: nil, strokeUpdatedAt: strokeTime, at: recognitionTime)

  #expect(recognized.recognizedText == "new text")
  #expect(recognized.generatedText == nil)
  #expect(recognized.status == .recognized)
  #expect(recognized.phase == nil)
}

@Test func recognitionStoresGeneratedTextBesideExtractedText() {
  let strokeTime = fixtureISODate("2026-05-25T10:00:00Z")
  let recognitionTime = fixtureISODate("2026-05-25T10:01:00Z")
  let cell = HandwritingCell(renderedImageData: Data("cell image".utf8), recognizedText: "", status: .recognizing, updatedAt: strokeTime)

  let recognized = cell.applyingRecognition(text: "ship table", generatedText: "Ship the table editor", strokeUpdatedAt: strokeTime, at: recognitionTime)

  #expect(recognized.recognizedText == "ship table")
  #expect(recognized.generatedText == "Ship the table editor")
  #expect(recognized.status == .recognized)
}

@Test func digitalPageAutosaveCheckpointsInkBeforeRecognitionAndObjectWrites() {
  let plan = DigitalPaperAutosavePlan()

  #expect(plan.requiresInkBeforeRecognition)
  #expect(plan.phases == [.checkpointInk, .checkpointRecognition, .commitLinkedObjects])
}

@Test func digitalPaperObjectCreationHasUndoScope() {
  let page = DigitalPaperPage(id: "paper_1", date: "2026-05-25", rows: [DigitalPaperRow(id: "row_1", type: .task)])
  var session = DigitalPaperEditingSession(page: page)

  session.recordObjectCreation(rowId: "row_1", objectId: "task_1")

  #expect(session.page.rows[0].objectId == "task_1")
  session.undoLastEdit()
  #expect(session.page.rows[0].objectId == nil)
}

@Test func syncCoordinatorSendsImportsMergesAndIndexesInOrder() async {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "mac-head", commits: ["mac-head"]),
    incoming: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "ipad-head", commits: ["ipad-head"])
  )
  let transport = RecordingTransport()
  let statusSink = RecordingStatusSink()
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: transport,
    draftState: EmptyDraftState(),
    statusSink: statusSink,
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))

  #expect(result.status == .complete)
  #expect(await repository.didCommit)
  #expect(await transport.sentBundles == ["main"])
  #expect(await repository.importedDevices == ["ipad_alex"])
  #expect(await repository.mergedBranches == ["refs/remotes/ipad_alex/main"])
  let persistedState = await repository.persistedStates.last
  #expect(persistedState?.pairedDevices["ipad_alex"]?.lastSentHead == "mac-head")
  #expect(persistedState?.pairedDevices["ipad_alex"]?.lastReceivedHead == "ipad-head")
  #expect(persistedState?.pairedDevices["ipad_alex"]?.lastSyncAt != nil)
  #expect(await statusSink.statuses == [.committing, .exchangingHeads, .receiving, .importing, .merging, .sending, .indexed, .complete])
}

/// FLAKE-AE: a sync the peer refused while its own sync ran (busy, or its head moved under this
/// pull) waits for that sync to end and runs once more; any other failure, or a second refusal,
/// ends it, and only the last attempt reports the error.
@Test(arguments: [
  ([SyncProtocolError.remoteSyncTransient("Another sync is already running")] as [Error], SyncStatus.complete, 1, 2),
  ([SyncBundleRefused(reason: .staleHead, message: "moved", deviceName: "iPad")], .complete, 1, 2),
  ([SyncProtocolError.remoteSyncTransient("busy"), SyncProtocolError.remoteSyncTransient("busy")], .error, 1, 2),
  ([SyncProtocolError.remoteSyncFailed("failed")], .error, 0, 1),
  ([SyncProtocolError.invalidSignature], .error, 0, 1),
  ([SyncProtocolError.timedOut], .error, 0, 1),
  ([SyncBundleRefused(reason: .declinedHistory, message: "kept", deviceName: "iPad")], .error, 0, 1),
])
func syncCoordinatorRerunsOnceAfterThePeersSyncOnlyWhenThePeerWasMidSync(failures: [Error], status: SyncStatus, waits: Int, attempts: Int) async {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "mac-head", commits: ["mac-head"]),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: [])
  )
  let transport = RecordingTransport(sendFailures: failures)
  let statusSink = RecordingStatusSink()
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: transport,
    draftState: EmptyDraftState(),
    statusSink: statusSink,
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))

  #expect(result.status == status)
  #expect(await transport.peerSyncWaits == waits)
  #expect(await transport.sentBundles.count == attempts)
  #expect(await statusSink.statuses.filter { $0 == .error }.count == (status == .error ? 1 : 0))
}

/// L2417: a peer whose `SYNC_ENDED` never comes ends the sync in the typed timeout, once, with no
/// second attempt and one error status.
@Test func syncCoordinatorReportsTheTypedTimeoutWhenThePeerNeverSaysItsSyncEnded() async {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "mac-head", commits: ["mac-head"]),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: [])
  )
  let transport = RecordingTransport(sendFailures: [SyncProtocolError.remoteSyncTransient("busy")], peerNeverEnds: true)
  let statusSink = RecordingStatusSink()
  let coordinator = SyncCoordinator(
    repository: repository, transport: transport, draftState: EmptyDraftState(), statusSink: statusSink,
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"), writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))

  #expect(result.status == .error)
  #expect(result.errorClass == .transient)
  #expect(result.message == SyncProtocolError.peerSyncEndTimedOut.errorDescription)
  #expect(await transport.sentBundles.count == 1)
  #expect(await statusSink.statuses.filter { $0 == .error }.count == 1)
}

@Test func syncCoordinatorReusedInstanceKeepsPersistedStateCurrent() async {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    localHeads: ["main": "mac-head", GitRefPolicy.remoteTrackingBranch(deviceId: "ipad_alex"): "base"]
  )
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let firstResult = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))
  let secondResult = await coordinator.syncWithDevice(PairedDevice(id: "iphone_alex", name: "Alex's iPhone"))

  #expect(firstResult.status == .complete)
  #expect(secondResult.status == .complete)
  let persistedState = await repository.persistedStates.last
  #expect(persistedState?.pairedDevices.keys.sorted() == ["ipad_alex", "iphone_alex"])
}

@Test func syncCoordinatorAppliesPassiveReceivedBundleImportsAndMerges() async throws {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    localHeads: ["main": "mac-head", GitRefPolicy.remoteTrackingBranch(deviceId: "ipad_alex"): "base"]
  )
  let statusSink = RecordingStatusSink()
  let draftState = RecordingDraftState()
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: draftState,
    statusSink: statusSink,
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await applyPassiveBundle(coordinator, baseCommit: "base")

  #expect(result.status == .complete)
  #expect(await draftState.saveCount == 1)
  #expect(await repository.didCommit)
  let operations = await repository.operations
  #expect(Array(operations.prefix(2)) == ["commit", "import"])
  #expect(await repository.importedDevices == ["ipad_alex"])
  #expect(await repository.mergedBranches == ["refs/remotes/ipad_alex/main"])
  #expect(await repository.persistedStates.last?.pairedDevices["ipad_alex"]?.lastSyncAt != nil)
  #expect(await repository.persistedStates.last?.pairedDevices["ipad_alex"]?.lastReceivedHead == "ipad-head")
  #expect(result.message?.contains("head ipad-head") == true)
  #expect(await statusSink.statuses == [.committing, .importing, .merging, .indexed, .complete])
}

@Test func syncCoordinatorRejectsPassiveBundleWhoseBaseDoesNotMatchKnownRemoteRef() async throws {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    localHeads: ["main": "mac-head", GitRefPolicy.remoteTrackingBranch(deviceId: "ipad_alex"): "known-head"]
  )
  let statusSink = RecordingStatusSink()
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: statusSink,
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await applyPassiveBundle(coordinator, baseCommit: "older-head")

  #expect(result.status == .error)
  #expect(await repository.importedDevices.isEmpty)
  #expect(await statusSink.statuses == [.committing, .error])
}

/// FLAKE-AE: a push with no base while this device tracks a head for the pusher is a security
/// refusal. Two overlapping syncs never produce it (PassivePushBaseTests has the one that is).
@Test func syncCoordinatorRefusesAWholeHistoryPushWhileItTracksThePushersHeadAsSecurity() async {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    localHeads: ["main": "mac-head", GitRefPolicy.remoteTrackingBranch(deviceId: "ipad_alex"): "known-head"]
  )
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await applyPassiveBundle(coordinator, baseCommit: nil)

  #expect(result.status == .error && result.errorClass == .security)
  #expect(await repository.importedDevices.isEmpty)
}

@Test func syncCoordinatorAcceptsPassiveBundleBasedOnKnownAncestorObject() async throws {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    localHeads: ["main": "mac-head", GitRefPolicy.remoteTrackingBranch(deviceId: "ipad_alex"): "known-head"],
    existingCommits: ["base-ancestor", "known-head", "mac-head"],
    ancestorPairs: [["base-ancestor", "known-head"]]
  )
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await applyPassiveBundle(coordinator, baseCommit: "base-ancestor")

  #expect(result.status == .complete)
  #expect(await repository.importedDevices == ["ipad_alex"])
}

@Test func syncCoordinatorActiveCompletionMessageReportsTransferredRecordCounts() async {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "mac-head", commits: ["mac-1", "mac-2"]),
    incoming: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "ipad-head", commits: ["ipad-1"]),
    changedPathsByHead: [
      "mac-head": [
        SyncChangedPath(path: "task/task_local.toml", status: "M"),
        SyncChangedPath(path: "note/note_local.md", status: "A"),
      ],
      "ipad-head": [
        SyncChangedPath(path: "project/project_remote.toml", status: "M"),
      ],
    ]
  )
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))

  #expect(result.status == .complete)
  #expect(result.message == "Sync complete: sent 2, received 1 records.")
}

@Test func syncCoordinatorWritesJournalEntriesForCompletedSync() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-sync-journal-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let repository = RecordingRepository(
    repoPath: root,
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: [])
  )
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))

  #expect(result.status == .complete)
  let health = try await SyncJournalManager(repoPath: root).computeHealth()
  #expect(health.lastSuccessfulSyncAt != nil)
  #expect(health.pendingJournalSteps.isEmpty)
}

@Test func syncCoordinatorReportsLocalizedBundleErrors() async {
  let repository = RecordingRepository(
    outgoing: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "mac-head", commits: ["mac-head"]),
    incoming: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "ipad-head", commits: [])
  )
  await repository.setCreateBundleError(LibGit2RepositoryError.bundleUnsupported)
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))

  #expect(result.status == .error)
  #expect(result.message == LibGit2RepositoryError.bundleUnsupported.errorDescription)
}

@Test func syncCoordinatorRejectsConcurrentSyncWhenVaultLockIsHeld() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-sync-locked-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let lock = SyncLockManager(repoPath: root)
  _ = try await lock.acquire(deviceId: "other_device")
  let repository = RecordingRepository(
    repoPath: root,
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: [])
  )
  let statusSink = RecordingStatusSink()
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: statusSink,
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))
  await lock.release()

  #expect(result.status == .error)
  #expect(result.message?.contains("Another sync is already running for device other_device") == true)
  #expect(!(await repository.didCommit))
  #expect(await statusSink.statuses == [.error])
}

@Test func syncCoordinatorPersistsConflictsToInbox() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-sync-conflict-inbox-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let repository = RecordingRepository(
    repoPath: root,
    outgoing: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "", commits: []),
    incoming: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "ipad-head", commits: ["ipad-head"])
  )
  await repository.setMergeConflicts([
    ConflictRecord(id: "task/shared.toml", path: "task/shared.toml", objectType: "tasks", field: "title")
  ])
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))

  #expect(result.status == .conflict)
  let inbox = ConflictInboxManager(repoPath: root)
  let entries = try await inbox.list()
  #expect(entries.count == 1)
  #expect(entries[0].id == "ipad_alex:task/shared.toml")
  #expect(entries[0].objectPath == "task/shared.toml")
  #expect(entries[0].pendingFields == ["title"])
  #expect(entries[0].conflictCopyPath == ".poutine/sync/conflicts/ipad_alex_task_shared.toml.json")
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(entries[0].conflictCopyPath ?? "").path))
  #expect(await repository.persistedStates.last?.pairedDevices["ipad_alex"]?.lastReceivedHead != "ipad-head")
  #expect(await repository.persistedStates.last?.pairedDevices["ipad_alex"]?.lastSyncAt == nil)
}

@Test func syncCoordinatorDoesNotPersistSentHeadWhenLaterReceiveConflicts() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-sync-partial-state-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let repository = RecordingRepository(
    repoPath: root,
    outgoing: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "mac-head", commits: ["mac-head"]),
    incoming: SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "ipad-head", commits: ["ipad-head"])
  )
  await repository.setMergeConflicts([
    ConflictRecord(id: "task/shared.toml", path: "task/shared.toml", objectType: "tasks")
  ])
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: RecordingTransport(),
    draftState: EmptyDraftState(),
    statusSink: RecordingStatusSink(),
    state: PersistentSyncState(repoId: "vault_abc", deviceId: "macbook_alex"),
    writeSection: NoopRepoWriteLock()
  )

  let result = await coordinator.syncWithDevice(PairedDevice(id: "ipad_alex", name: "Alex's iPad"))

  #expect(result.status == .conflict)
  #expect(await repository.persistedStates.isEmpty)
  #expect(!(await repository.operations.contains("finalize")))
}

@Test func mobileAppStorePolicyRejectsDesktopHelperAssumptions() {
  let policy = MobileAppStoreCompliancePolicy()

  #expect(!policy.usesBackgroundDaemons)
  #expect(!policy.usesLocalHelperServer)
  #expect(policy.requiresUserInitiatedModelDownloads)
  #expect(!policy.installsAllModelsByDefault)
  #expect(policy.supportsModelDownloadCancellation)
  #expect(policy.supportsModelDeletion)
  #expect(policy.requiresStorageDisclosureBeforeDownload)
}

@Test func mobileLifecyclePolicyMakesEveryLongJobResumable() {
  let policy = MobileLifecyclePolicy()

  #expect(policy.resumableJobs == Set(MobileLongJobKind.allCases))
  #expect(policy.persistsProgressBeforeSuspension)
  #expect(policy.resumesInterruptedJobsOnLaunch)
  #expect(policy.cancelsSafelyOnUserRequest)
}

@Test func syncJournalTracksIdempotentResumeStepsAndStaleLocks() {
  let started = fixtureISODate("2026-05-25T10:00:00Z")
  let later = fixtureISODate("2026-05-25T10:03:00Z")
  let journal = MobileSyncJournal(syncId: "sync_1", deviceId: "ipad_alex", remoteDeviceId: "macbook_alex")
    .marking(.creatingBundle, state: .running, at: started)
    .marking(.creatingBundle, state: .failed, at: later)
    .marking(.sendingBundle, state: .pending, at: later)
  let lock = MobileSyncLock(ownerDeviceId: "ipad_alex", syncId: "sync_1", acquiredAt: started, heartbeatAt: started)

  #expect(journal.pendingResumeEntries.map(\.phase) == [.creatingBundle, .sendingBundle])
  #expect(journal.entries.first?.attempt == 1)
  #expect(lock.isStale(now: later, timeout: 120))
}

@Test func syncHealthAndDiagnosticBundleExposeUserVisibleRecoveryData() {
  let staleLock = MobileSyncLock(ownerDeviceId: "iphone_alex", syncId: "sync_2")
  let health = MobileSyncHealthSnapshot(
    status: .conflict,
    pendingJournalStepCount: 2,
    pendingConflictCount: 1,
    staleLock: staleLock,
    storageWarning: "Low storage"
  )
  let diagnostics = MobileDiagnosticBundleManifest(repoId: "vault_mobile", deviceId: "iphone_alex")

  #expect(health.status == .conflict)
  #expect(health.pendingJournalStepCount == 2)
  #expect(health.pendingConflictCount == 1)
  #expect(health.staleLock == staleLock)
  #expect(health.storageWarning == "Low storage")
  #expect(diagnostics.includesSyncJournal)
  #expect(diagnostics.includesSyncHealth)
  #expect(diagnostics.includesConflictInbox)
  #expect(diagnostics.includesGitRefs)
  #expect(diagnostics.redactsSecrets)
}

@Test func conflictInboxSeparatesAutoMergesFromUserDecisions() {
  let inbox = MobileConflictInbox(items: [
    MobileConflictInboxItem(
      id: "conflict_1",
      objectId: "task_1",
      objectType: "task",
      sourceDeviceId: "ipad_alex",
      path: "task/task_1.toml",
      state: .autoMerged,
      autoMergedFields: ["dueDate"]
    ),
    MobileConflictInboxItem(
      id: "conflict_2",
      objectId: "note_1",
      objectType: "note",
      sourceDeviceId: "iphone_alex",
      path: "note/note_1.md",
      state: .needsDecision,
      conflictedFields: ["body"],
      temporaryConflictObjectId: "note_1_conflict_iphone_alex"
    ),
  ])

  #expect(inbox.unresolvedItems.count == 1)
  #expect(inbox.unresolvedItems.first?.temporaryConflictObjectId == "note_1_conflict_iphone_alex")
  #expect(inbox.items.first?.autoMergedFields == ["dueDate"])
}

@Test func sharedDomainBoundaryKeepsRulesSharedButUIPlatformSpecific() {
  let boundary = MobileSharedDomainBoundary()

  #expect(boundary.sharedRules == Set(MobileSharedDomainRule.allCases))
  #expect(boundary.sharedRules.contains(.objectSchemas))
  #expect(boundary.sharedRules.contains(.serialization))
  #expect(boundary.sharedRules.contains(.idGeneration))
  #expect(boundary.sharedRules.contains(.datePolicy))
  #expect(boundary.sharedRules.contains(.searchIndexingRules))
  #expect(boundary.sharedRules.contains(.syncPlanning))
  #expect(boundary.sharedRules.contains(.conflictResolution))
  #expect(boundary.sharedRules.contains(.promptConstruction))
  #expect(boundary.sharedRules.contains(.deterministicDueDateExtraction))
  #expect(boundary.platformSpecificBoundaries.contains(.reactDesktopUI))
  #expect(boundary.platformSpecificBoundaries.contains(.swiftUIMobileUI))
  #expect(boundary.platformSpecificBoundaries.contains(.swiftMarkdownEditor))
  #expect(boundary.platformSpecificBoundaries.contains(.pencilKitPaperEditor))
}

@Test func mobileEditorPolicyUsesNativeEditorsInsteadOfMDXEditor() {
  let policy = MobileEditorPolicy()

  #expect(!policy.usesMDXEditorOnIOS)
  #expect(policy.usesSwiftNativeMarkdownEditor)
  #expect(policy.supportsMarkdownImageInsertion)
  #expect(policy.supportsObjectLinks)
  #expect(policy.supportsThumbnailAssets)
  #expect(policy.usesNativeMarkdownPopovers)
  #expect(policy.paperEditorUsesPencilKit)
  #expect(policy.paperEditorSupportsPalmRejection)
  #expect(policy.paperEditorSupportsUndo)
  #expect(policy.paperEditorSupportsEraser)
  #expect(policy.paperEditorShowsHTRFailureState)
}

@Test func mobileModelManagerPolicyRequiresSafeLocalModelLifecycle() {
  let policy = MobileModelManagerPolicy()

  #expect(policy.checksAvailableMemoryBeforeLoad)
  #expect(policy.hasPerDeviceRecommendedDefaults)
  #expect(policy.supportsGracefulFallback)
  #expect(policy.supportsCancellation)
  #expect(policy.queuesRequests)
  #expect(policy.observesThermalState)
  #expect(policy.observesBatteryState)
  #expect(policy.limitsIPhoneModels)
  #expect(policy.prioritizesPencilResponsiveness)
  #expect(policy.pausesHeavyWorkOnLowBatteryOrUnplugged)
}

@Test func mobileDataSafetyAccessibilityAndSecurityPoliciesCoverMobileFailureModes() {
  let dataSafety = MobileDataSafetyPolicy()
  let accessibility = MobileAccessibilityPolicy()
  let security = MobileSecurityPolicy()

  #expect(dataSafety.atomicObjectWrites)
  #expect(dataSafety.assetGarbageCollectionTestsRequired)
  #expect(dataSafety.hasRecoverVaultFlow)
  #expect(dataSafety.exposesLastSuccessfulSyncCommitAndIndexTimes)
  #expect(dataSafety.sqliteIsDerivedOnly)
  #expect(dataSafety.usesPagedVaultQueries)
  #expect(dataSafety.protectsAgainstHalfSyncedExternalVaultPackages)
  #expect(dataSafety.explainsLocalVsPoutineSyncedStorage)
  #expect(dataSafety.supportsDeviceMigrationIdentityRepair)
  #expect(dataSafety.preservesRepoIdAcrossDeviceRestore)

  #expect(accessibility.voiceOverLabelsRequired)
  #expect(accessibility.supportsDynamicType)
  #expect(accessibility.supportsReducedMotion)
  #expect(accessibility.enforcesContrast)
  #expect(accessibility.supportsHardwareKeyboard)
  #expect(accessibility.minimumHitTargetPoints == 44)

  #expect(security.encryptsSyncPayloads)
  #expect(security.signsSyncPayloads)
  #expect(security.enforcesRevokedDevices)
  #expect(security.supportsKeyRotation)
  #expect(security.bindsDeviceIdentityToPublicKey)
  #expect(security.preventsReplayWithNonces)
  #expect(security.validatesImportedBundlesBeforeFetch)
  #expect(security.sanitizesObjectLinks)
}

@Test func ipadSpecificPoliciesCoverGesturesWindowsVaultsMigrationAndSafariHandoff() {
  let gestures = IPadPageGesturePolicy()
  let windows = IPadWindowLayoutPolicy()
  let loading = MobileVaultLoadingPolicy()
  let externalVaults = MobileExternalVaultPolicy()
  let migration = MobileDeviceMigrationPolicy()
  let safariHandoff = MobileSafariHandoffPolicy()
  let paperConflicts = DigitalPaperConflictPolicy()

  #expect(gestures.pencilDrawingHasPriority)
  #expect(gestures.rowResizeRequiresExplicitHandle)
  #expect(gestures.scrollingDisabledWhileDrawing)
  #expect(gestures.scribbleDisabledInInkCells)
  #expect(gestures.palmRejectionRequired)

  #expect(windows.layoutClass(width: 390) == .narrowFloating)
  #expect(windows.layoutClass(width: 640) == .splitView)
  #expect(windows.layoutClass(width: 1024) == .regular)
  #expect(windows.layoutClass(width: 1024, isExternalDisplay: true) == .externalDisplay)
  #expect(windows.keepsPagePortrait)

  #expect(loading.initialPageSize == 100)
  #expect(loading.loadsAssetsLazily)
  #expect(loading.loadsPaperInkOnDemand)
  #expect(loading.keepsSQLiteAsIndexOnly)

  #expect(externalVaults.importsThroughStagingDirectory)
  #expect(externalVaults.rejectsHalfSyncedICloudPackages)
  #expect(externalVaults.explainsFilesAppCopiesAreNotLiveSync)

  #expect(migration.preservesRepoId)
  #expect(migration.rotatesDeviceIdAfterRestore)
  #expect(migration.createsNewDeviceBranchAfterRestore)
  #expect(migration.requiresRepairingPairingKeys)
  #expect(migration.keepsOldDeviceBranchReadOnly)

  #expect(safariHandoff.persistsPayloadBeforeOpeningApp)
  #expect(safariHandoff.supportsRetryAfterSlowLaunch)
  #expect(safariHandoff.usesContainingAppInbox)
  #expect(safariHandoff.validatesScreenshotAndSelectionPayload)

  #expect(paperConflicts.resolvesByRowWhenRowsDoNotOverlap)
  #expect(paperConflicts.createsConflictCopyForSameRowInkEdits)
  #expect(paperConflicts.keepsBothInkVersions)
  #expect(paperConflicts.surfacesConflictInInbox)
}

@Test func digitalPaperRowResizePolicyIgnoresSyntheticInfiniteScrollRow() {
  let policy = DigitalPaperRowResizePolicy()

  #expect(policy.editableRowIndex(forRenderedRowBorderIndex: 0, realRowCount: 2) == 0)
  #expect(policy.editableRowIndex(forRenderedRowBorderIndex: 1, realRowCount: 2) == 1)
  #expect(policy.editableRowIndex(forRenderedRowBorderIndex: 2, realRowCount: 2) == nil)
  #expect(policy.editableRowIndex(forRenderedRowBorderIndex: 0, realRowCount: 0) == nil)
  #expect(policy.target(forRenderedRowBorderIndex: 0, realRowCount: 2) == .realRow(0))
  #expect(policy.target(forRenderedRowBorderIndex: 1, realRowCount: 2) == .realRow(1))
  #expect(policy.target(forRenderedRowBorderIndex: 2, realRowCount: 2) == .bottomPlaceholder)
  #expect(policy.target(forRenderedRowBorderIndex: 0, realRowCount: 0) == .bottomPlaceholder)
  #expect(policy.target(forRenderedRowBorderIndex: 3, realRowCount: 2) == nil)
}

@Test func digitalPaperRowTypeChangesCanMaterializeSyntheticInfiniteScrollRows() {
  #expect(digitalPageCanChangeRowType(rowId: "row_1"))
  #expect(digitalPageCanChangeRowType(rowId: "new_2"))
}

@Test func mobileSceneAndMultiwindowPoliciesKeepDraftsPerScene() {
  let scene = MobileSceneRestorationState(
    sceneId: "scene_a",
    selectedSection: "Tasks",
    activeModelId: MobileModelCatalog.defaultModelId,
    openRoutes: ["tasks", "task:task_1"],
    unsavedComposerText: "draft",
    inProgressRecordingId: "transcript_260525_1000",
    currentPageEditId: "paper_1"
  )
  let scenePolicy = MobileScenePersistencePolicy()
  let multiwindow = MobileMultiwindowEditPolicy()

  #expect(scene.sceneId == "scene_a")
  #expect(scene.openRoutes == ["tasks", "task:task_1"])
  #expect(scene.unsavedComposerText == "draft")
  #expect(scene.inProgressRecordingId == "transcript_260525_1000")
  #expect(scene.currentPageEditId == "paper_1")
  #expect(scenePolicy.storesStatePerScene)
  #expect(scenePolicy.avoidsGlobalLastOpenTabsBlob)
  #expect(scenePolicy.capturesCrashRecoveryDraftsPerScene)
  #expect(scenePolicy.restoresSceneTabsIndependently)
  #expect(multiwindow.usesPerSceneDraftIdentity)
  #expect(multiwindow.detectsSameObjectOpenInMultipleScenes)
  #expect(multiwindow.serializesSavesPerObject)
  #expect(multiwindow.warnsBeforeConcurrentPageEditing)
  #expect(multiwindow.supportsMacAndIPadMultiwindow)
}

@Test func mobileInputDropShareAndMediaPoliciesCoverIPadNativeWorkflows() {
  let keyboard = MobileKeyboardShortcutPolicy()
  let pointer = MobilePointerInteractionPolicy()
  let dropShare = MobileDropAndSharePolicy()
  let capturePDF = MobileCaptureAndPDFPolicy()

  #expect(keyboard.supportedShortcuts == Set(MobileKeyboardShortcut.allCases))
  #expect(keyboard.commandEnterSendsMessages)
  #expect(keyboard.escapeDismissesTransientUI)
  #expect(pointer.supportsHover)
  #expect(pointer.supportsRightClickContextMenus)
  #expect(pointer.supportsPointerDragAndDrop)
  #expect(pointer.usesVisibleResizeHandles)
  #expect(pointer.keepsTouchAndPointerActionsEquivalent)
  #expect(dropShare.acceptedDropPayloads == Set(MobileDropPayloadKind.allCases))
  #expect(dropShare.validatesSecurityScopedResources)
  #expect(dropShare.copiesImportedFilesIntoVaultAssets)
  #expect(dropShare.supportsShareExtension)
  #expect(dropShare.shareSources.contains("Photos"))
  #expect(dropShare.shareSources.contains("Files"))
  #expect(capturePDF.supportsDocumentScanner)
  #expect(capturePDF.supportsCameraImport)
  #expect(capturePDF.supportsPDFAttachments)
  #expect(capturePDF.supportsPDFPreview)
  #expect(capturePDF.supportsPDFPageLinks)
  #expect(capturePDF.supportsPDFTextExtraction)
}

@Test func mobileSystemRecordingLayoutAndUndoPoliciesCoverIOSExpectations() {
  let storage = MobileStorageBreakdown(vaultBytes: 10, assetBytes: 20, modelBytes: 30, paperInkBytes: 40)
  let recording = MobileRecordingPolicy()
  let layout = MobileLayoutAdaptationPolicy()
  let undo = MobileUndoIntegrationPolicy()

  #expect(storage.totalBytes == 100)
  #expect(recording.handlesAudioRouteChanges)
  #expect(recording.usesIntentionalAudioSessionCategory)
  #expect(recording.avoidsInterruptingOtherAudioUnlessRequired)
  #expect(recording.checkpointsInProgressRecordings)
  #expect(recording.supportsTranscriptLiveActivity)
  #expect(layout.iPhonePortraitOnly)
  #expect(layout.iPadPagesPortraitOnly)
  #expect(layout.iPadNonPageScreensSupportLandscape)
  #expect(layout.handlesFloatingKeyboard)
  #expect(layout.handlesSplitKeyboard)
  #expect(layout.respectsSafeAreas)
  #expect(undo.mapsThreeFingerUndoRedo)
  #expect(undo.mapsKeyboardUndoRedo)
  #expect(undo.routesUndoToActiveEditor)
  #expect(undo.separatesPageCellUndoFromObjectCreationUndo)
}

private actor RecordingRepository: GitVaultRepository {
  let repoPath: URL
  let outgoing: SyncBundlePlan
  let incoming: SyncBundlePlan
  var didCommit = false
  var importedDevices: [String] = []
  var mergedBranches: [String] = []
  var createBundleError: Error?
  var mergeConflicts: [ConflictRecord] = []
  var persistedStates: [PersistentSyncState] = []
  var resolvedMergeDevices: [String] = []
  var localHeads: [String: String]
  var existingCommits: Set<String>
  var ancestorPairs: Set<[String]>
  var changedPathsByHead: [String: [SyncChangedPath]]
  var operations: [String] = []

  init(
    repoPath: URL = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-recording-repo-\(UUID().uuidString)", isDirectory: true),
    outgoing: SyncBundlePlan,
    incoming: SyncBundlePlan,
    localHeads: [String: String] = ["main": "mac-head"],
    existingCommits: Set<String>? = nil,
    ancestorPairs: Set<[String]> = [],
    changedPathsByHead: [String: [SyncChangedPath]] = [:]
  ) {
    // A repository's folder exists (sync runtime files never create a vault folder: VaultRuntimeFolder).
    try? FileManager.default.createDirectory(at: repoPath, withIntermediateDirectories: true)
    // A vault without a members file syncs with nobody (SYNC-8).
    self.repoPath = repoPath
    self.outgoing = outgoing
    self.incoming = incoming
    self.localHeads = localHeads
    self.existingCommits = existingCommits ?? Set(localHeads.values)
    self.ancestorPairs = ancestorPairs
    self.changedPathsByHead = changedPathsByHead
  }

  /// Every commit holds the vault's one members file (the test copy on disk), so no sync changes membership.
  func fileData(atCommit commit: String, path: String) async throws -> Data? {
    try? Data(contentsOf: repoPath.appendingPathComponent(path))
  }

  func mergeBase(_ a: String, _ b: String) async throws -> String? { nil }

  func commitLocalChanges(deviceId: String) async throws {
    didCommit = true
    operations.append("commit")
  }

  func readLocalRefs() async throws -> SyncHeadSummary {
    SyncHeadSummary(repoId: "vault_abc", deviceId: "macbook_alex", heads: localHeads)
  }

  func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    outgoing
  }

  func historyRoots(reachableFrom head: String) async throws -> [String] {
    outgoing.historyRoots
  }

  func commits(localNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    incoming
  }

  func createBundle(plan: SyncBundlePlan) async throws -> URL {
    if let createBundleError { throw createBundleError }
    return URL(fileURLWithPath: "/tmp/\(plan.headCommit).bundle")
  }

  func createBundle(plan: SyncBundlePlan, hiding: [String]) async throws -> URL {
    try await createBundle(plan: plan)
  }

  func importBundle(_ bundleURL: URL, from device: PairedDevice, expectedPlan: SyncBundlePlan) async throws -> SyncImportedBundle {
    operations.append("import")
    importedDevices.append(device.id)
    return SyncImportedBundle(branch: "refs/remotes/\(device.id)/main", headCommit: expectedPlan.headCommit)
  }

  func mergeImportedDeviceBranch(_ branch: String, from device: PairedDevice) async throws -> [ConflictRecord] {
    operations.append("merge")
    mergedBranches.append(branch)
    return mergeConflicts
  }

  func finalizeImportedDeviceBranch(_ branch: String, from device: PairedDevice) async throws {
    operations.append("finalize")
  }

  @discardableResult
  func commitResolvedMerge(from remoteDeviceId: String, deviceId: String) async throws -> Bool {
    resolvedMergeDevices.append(remoteDeviceId)
    return true
  }

  func pendingMergeHead(from remoteDeviceId: String) async throws -> String? { nil }
  func holdForPendingMerge(paths: [String]) async throws {}
  func pendingMergeWorkingTreePaths() async throws -> [SyncChangedPath] { [] }
  nonisolated var conflictFieldWriter: (any ConflictFieldWriting)? { nil }

  func persistSyncState(_ state: PersistentSyncState) async throws {
    operations.append("persist")
    persistedStates.append(state)
  }

  func objectExists(commit: String) async throws -> Bool {
    existingCommits.contains(commit)
  }

  func commits(reachableFrom head: String, hiding: [String]) async throws -> [String] {
    []
  }

  func isAncestor(_ ancestor: String, of descendant: String) async throws -> Bool {
    ancestor == descendant || ancestorPairs.contains([ancestor, descendant])
  }

  func changedPaths(from baseCommit: String?, to headCommit: String) async throws -> [SyncChangedPath] {
    changedPathsByHead[headCommit] ?? []
  }

  func setCreateBundleError(_ error: Error) {
    createBundleError = error
  }

  func setMergeConflicts(_ conflicts: [ConflictRecord]) {
    mergeConflicts = conflicts
  }
}

private actor RecordingTransport: SyncTransport {
  var sentBundles: [String] = []
  /// What the peer answers the next pushes with, in order (then it accepts them).
  private var sendFailures: [Error]
  private(set) var peerSyncWaits = 0
  /// Set: the peer's `SYNC_ENDED` never comes.
  private let peerNeverEnds: Bool

  init(sendFailures: [Error] = [], peerNeverEnds: Bool = false) {
    self.sendFailures = sendFailures
    self.peerNeverEnds = peerNeverEnds
  }

  func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    SyncHeadSummary(repoId: "vault_abc", deviceId: device.id, heads: ["main": "ipad-head"])
  }

  func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws {
    sentBundles.append(plan.branch)
    if !sendFailures.isEmpty { throw sendFailures.removeFirst() }
  }

  func waitForPeerSyncToEnd(_ device: PairedDevice) async throws {
    peerSyncWaits += 1
    if peerNeverEnds { throw SyncProtocolError.peerSyncEndTimedOut }
  }

  func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL {
    URL(fileURLWithPath: "/tmp/incoming.bundle")
  }
}

private struct EmptyDraftState: DraftStateProvider {
  func ensureNoUnsavedDraftsOrCommitThem() async throws {}
}

private actor RecordingDraftState: DraftStateProvider {
  private(set) var saveCount = 0

  func ensureNoUnsavedDraftsOrCommitThem() async throws {
    saveCount += 1
  }
}

private actor RecordingStatusSink: SyncStatusSink {
  var statuses: [SyncStatus] = []

  func emit(_ status: SyncStatus) async {
    statuses.append(status)
  }
}

/// Set once a send under test has ended, however it ended.
private actor SendEnded {
  private(set) var value = false
  func mark() { value = true }
}

private actor EnvelopeRecorder {
  private(set) var envelopes: [BluetoothSyncEnvelope] = []

  func record(_ envelope: BluetoothSyncEnvelope) {
    envelopes.append(envelope)
  }
}

/// A Bluetooth transport for "vault" on "iphone_alex" whose outbound envelopes go nowhere.
private func silentBluetoothTransport(
  configuration: BluetoothSyncConfiguration = BluetoothSyncConfiguration(),
  bundleDirectory: URL = FileManager.default.temporaryDirectory,
  signingKey: P256.Signing.PrivateKey = P256.Signing.PrivateKey(),
  timeoutScheduler: BluetoothTimeoutScheduler? = nil
) -> CoreBluetoothSyncTransport {
  // A receive signs its bundle request (S32b), so even a silent transport holds a key.
  CoreBluetoothSyncTransport(
    configuration: configuration,
    bundleDirectory: bundleDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in },
    signingPrivateKeyProvider: { signingKey },
    timeoutScheduler: timeoutScheduler
  )
}

/// A fresh replay-nonce store in its own temp folder (the transport persists every nonce).
private func testNonceStore() -> SyncNonceStore {
  SyncNonceStore(fileURL: FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-test-nonces-\(UUID().uuidString)", isDirectory: true)
    .appendingPathComponent("nonces.json"))
}

private actor UnpairNoticeRecorder {
  private(set) var deviceIds: [String] = []
  private(set) var reasons: [String] = []

  func record(notice: BluetoothUnpairNotice, device: PairedDevice) {
    deviceIds.append(device.id)
    reasons.append(notice.reason)
  }
}

private actor StaticSyncHeadProvider: SyncHeadProvider {
  let heads: SyncHeadSummary

  init(heads: SyncHeadSummary) {
    self.heads = heads
  }

  func readLocalRefs() async throws -> SyncHeadSummary {
    heads
  }
}

private actor StaticSyncBundleProvider: SyncBundleProvider {
  let heads: SyncHeadSummary
  let bundleURL: URL
  private(set) var requestedPlans: [SyncBundlePlan] = []

  init(heads: SyncHeadSummary, bundleURL: URL) {
    self.heads = heads
    self.bundleURL = bundleURL
  }

  func readLocalRefs() async throws -> SyncHeadSummary {
    heads
  }

  func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    guard let headCommit = heads.heads[branch] else {
      return SyncBundlePlan(branch: branch, baseCommit: nil, headCommit: "", commits: [])
    }
    let baseCommit = remoteHeads.heads[GitRefPolicy.remoteTrackingBranch(deviceId: heads.deviceId, branch: branch)]
    return SyncBundlePlan(branch: branch, baseCommit: baseCommit, headCommit: headCommit, commits: baseCommit == headCommit ? [] : [headCommit])
  }

  func createBundle(plan: SyncBundlePlan) async throws -> URL {
    requestedPlans.append(plan)
    return bundleURL
  }
}

#if canImport(CoreBluetooth)
/// A transport's timeouts, fired by the test (`BluetoothTimeoutScheduler`): a test of what a
/// timeout does fires it once the event it races has happened, not by wall-clock time.
final class ManualBluetoothTimeouts: Sendable {

  private struct State {
    var pending: [@Sendable () -> Void] = []
  }
  private let state = Mutex(State())
  var scheduler: BluetoothTimeoutScheduler {
    { [self] _, fire in state.withLock { s in s.pending.append(fire) } }
  }

  var pendingCount: Int { state.withLock { s in s.pending.count } }

  /// Fires every timeout armed so far, in order; returns how many.
  @discardableResult
  func fireAll() -> Int {
    let due = state.withLock { s -> [@Sendable () -> Void] in
      defer { s.pending.removeAll() }
      return s.pending
    }
    due.forEach { $0() }
    return due.count
  }
}

/// A transport's events, recorded as the sink is called (no task in between), so a count read
/// right after the call that emits is exact. A progress status says the operation it names is
/// pending, so what the test delivers next answers it.
final class BluetoothProgressLog: Sendable {

  private struct State {
    var events: [(kind: CoreBluetoothSyncTransportEventKind, token: String?, message: String?)] = []
  }
  private let state = Mutex(State())
  init(_ transport: CoreBluetoothSyncTransport) {
    transport.eventSink = { [self] kind, token, message in
      state.withLock { s in s.events.append((kind, token, message)) }
    }
  }

  func contains(_ status: String) -> Bool { state.withLock { s in s.events.contains { $0.kind == .progress && $0.message == status } } }

  func count(_ kind: CoreBluetoothSyncTransportEventKind) -> Int { state.withLock { s in s.events.filter { $0.kind == kind }.count } }

  func tokens(_ kind: CoreBluetoothSyncTransportEventKind) -> [String?] { state.withLock { s in s.events.filter { $0.kind == kind }.map(\.token) } }

  func messages(_ kind: CoreBluetoothSyncTransportEventKind) -> [String?] { state.withLock { s in s.events.filter { $0.kind == kind }.map(\.message) } }

  func waitFor(_ status: String) async throws {
    try await waitUntil { self.contains(status) }
  }
}

/// Waits for the transport's refusal report. A heads reply task reports it right after it
/// refuses the heads, so a heads reply it should not have sent would already be recorded: an
/// exact barrier for a negative check, where a fixed sleep proves nothing under load.
private func waitForRefusal(_ events: BluetoothProgressLog, count: Int = 1) async throws {
  try await waitUntil { events.count(.envelopeRefused) + events.count(.error) >= count }
}

/// What a nearby sender can put on the air against a sync with ipad_alex: none of it is the
/// active peer's verified message. An unpair notice claiming another device (forged, and one
/// that device really signed), heads that are unsigned or signed with a stranger's key, an
/// undecodable frame, done markers and bundle requests that are unsigned or signed with a
/// stranger's key (S32b), an unsigned error result and a forged ack.
private func forgedEnvelopesAgainstASync(otherDeviceKey: P256.Signing.PrivateKey) throws -> [Data] {
  let stranger = P256.Signing.PrivateKey()
  let codec = BluetoothEnvelopeCodec()
  let forgedPlan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "forged-head", commits: ["forged-head"])
  let forgedDone = SyncBundleDoneBody(manifest: BundleManifest(
    bundleId: "forged-bundle", repoId: "vault", fromDeviceId: "ipad_alex", branch: "main", baseCommit: nil,
    headCommit: "forged-head", byteLength: 0, chunkCount: 0, sha256: ""
  ))
  return [
    try codec.encode(.unpairNotice(BluetoothUnpairNotice(fromDeviceId: "mac_alex", toDeviceId: "iphone_alex", reason: "forged").signed(with: stranger))),
    try codec.encode(.unpairNotice(BluetoothUnpairNotice(fromDeviceId: "mac_alex", toDeviceId: "iphone_alex", reason: "revoked").signed(with: otherDeviceKey))),
    try codec.encode(.heads(SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "forged-head"]))),
    try codec.encode(.heads(SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "forged-head"]).signed(with: stranger, recipientKeyId: "iphone_alex"))),
    Data("not an envelope".utf8),
    try codec.encode(.bundleDone(SyncBundleDone(body: forgedDone, fromDeviceId: "ipad_alex", toDeviceId: "iphone_alex"))),
    try codec.encode(.bundleDone(.signed(forgedDone, from: "ipad_alex", to: "iphone_alex", with: stranger))),
    try codec.encode(.bundleRequest(SyncBundleRequest(body: forgedPlan, fromDeviceId: "ipad_alex", toDeviceId: "iphone_alex"))),
    try codec.encode(.bundleRequest(.signed(forgedPlan, from: "ipad_alex", to: "iphone_alex", with: stranger))),
    try codec.encode(.syncResult(SyncResult(status: .error, message: "forged", fromDeviceId: "ipad_alex", toDeviceId: "iphone_alex"))),
    try codec.encode(.bundleAck(BluetoothBundleAck(
      bundleId: "forged-bundle",
      chunkIndex: BluetoothTransportAck.manifestIndex,
      manifestDigest: "",
      fromDeviceId: "ipad_alex",
      toDeviceId: "iphone_alex"
    ).signed(with: stranger))),
  ]
}

/// An envelope the active peer did not verifiably send is refused and dropped: the receive goes
/// on until its own timeout, which the test fires once the refusal is reported and the timeout
/// is armed. The receive arms it only after its request is out, on a task of its own that a
/// loaded machine runs late: fired before that, nothing was due, nothing ever ended the receive
/// and the run hung at 0% CPU (m114).
private func expectDroppedWhileReceiving(
  _ data: Data,
  transport: CoreBluetoothSyncTransport,
  timeouts: ManualBluetoothTimeouts,
  receiveTask: Task<URL, Error>,
  reason: String?
) async throws {
  let events = BluetoothProgressLog(transport)
  transport.handleIncomingEnvelopeData(data)
  try await waitForRefusal(events)
  #expect(events.messages(.envelopeRefused) == [reason])
  try await waitUntil { timeouts.pendingCount >= 1 }
  #expect(timeouts.fireAll() >= 1)
  await #expect(throws: SyncProtocolError.bundleTimedOut) {
    _ = try await receiveTask.value
  }
}

/// Puts every forged envelope on the transport and returns once each is refused (or, where the
/// rule is broken, has failed the sync), so what the test sends next comes after all of them.
private func deliverForgedEnvelopes(_ forged: [Data], to transport: CoreBluetoothSyncTransport, events: BluetoothProgressLog) async throws {
  for data in forged { transport.handleIncomingEnvelopeData(data) }
  try await waitForRefusal(events, count: forged.count)
}

private struct MobileBluetoothTransportFixture {
  let localPrivateKey: P256.Signing.PrivateKey
  let remotePrivateKey: P256.Signing.PrivateKey
  let localHeads: SyncHeadSummary
  let recorder: RecordingOutboundEnvelopeSink
  let transport: CoreBluetoothSyncTransport
}

private func mobileBluetoothTransportFixture(
  bundleDirectory: URL = FileManager.default.temporaryDirectory,
  localPrivateKey: P256.Signing.PrivateKey = P256.Signing.PrivateKey(),
  remotePrivateKey: P256.Signing.PrivateKey = P256.Signing.PrivateKey(),
  localHeads: SyncHeadSummary = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"]),
  signingPrivateKeyProvider: (@Sendable () throws -> P256.Signing.PrivateKey)? = nil
) -> MobileBluetoothTransportFixture {
  let recorder = RecordingOutboundEnvelopeSink()
  let signingProvider: @Sendable () throws -> P256.Signing.PrivateKey = signingPrivateKeyProvider ?? { localPrivateKey }
  let transport = CoreBluetoothSyncTransport(
    bundleDirectory: bundleDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    headProvider: StaticSyncHeadProvider(heads: localHeads),
    pairedPeerProvider: { deviceId in
      PairedDevice(id: deviceId, name: "iPad", publicKey: remotePrivateKey.publicKey.rawRepresentation)
    },
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { envelope in
      await recorder.record(envelope)
    },
    signingPrivateKeyProvider: signingProvider
  )
  return MobileBluetoothTransportFixture(
    localPrivateKey: localPrivateKey,
    remotePrivateKey: remotePrivateKey,
    localHeads: localHeads,
    recorder: recorder,
    transport: transport
  )
}

private struct ActiveBundleSendFixture {
  let bundleURL: URL
  let transport: CoreBluetoothSyncTransport
  let peer: PairedDevice
  let plan: SyncBundlePlan
  let timeouts: ManualBluetoothTimeouts
}

/// Starts the fixture's bundle send and, once it holds its peer (its manifest is out), expects
/// an exchange with `peer` to be refused; then fires the send's ack timeout, so the send ends
/// .timedOut. The timeout fires only here: a real 0.05 s timer once ended the send first.
private func expectExchangeRefusedDuringActiveSend(_ fixture: ActiveBundleSendFixture, exchangeWith peer: PairedDevice) async throws {
  let progress = BluetoothProgressLog(fixture.transport)
  let sendTask = Task {
    try await fixture.transport.sendBundle(fixture.bundleURL, plan: fixture.plan, to: fixture.peer)
  }
  try await progress.waitFor("sent_bundle_manifest_waiting_for_ack")
  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])
  await #expect(throws: SyncProtocolError.invalidEnvelope) {
    _ = try await fixture.transport.exchangeHeads(localHeads, with: peer)
  }
  try await waitUntil { fixture.timeouts.pendingCount == 1 }
  #expect(fixture.timeouts.fireAll() == 1)
  await #expect(throws: SyncProtocolError.timedOut) {
    try await sendTask.value
  }
}

/// Starts a bundle receive and returns once it waits for the peer's bundle, so what the test
/// delivers next answers it. A fixed sleep here was overrun under load: the envelope came
/// before the wait and the receive timed out instead.
private func receiveWaitingForBundle(_ transport: CoreBluetoothSyncTransport, plan: SyncBundlePlan, from peer: PairedDevice) async throws -> Task<URL, Error> {
  let progress = BluetoothProgressLog(transport)
  let receiveTask = Task { try await transport.receiveBundle(for: plan, from: peer) }
  try await progress.waitFor("requesting_peer_bundle")
  return receiveTask
}

private func activeBundleSendFixture(filePrefix: String) throws -> ActiveBundleSendFixture {
  let localSigningKey = P256.Signing.PrivateKey()
  let localAgreementKey = P256.KeyAgreement.PrivateKey()
  let peerSigningKey = P256.Signing.PrivateKey()
  let peerAgreementKey = P256.KeyAgreement.PrivateKey()
  let bundleURL = FileManager.default.temporaryDirectory
    .appendingPathComponent("\(filePrefix)-\(UUID().uuidString).pack")
  try Data("bundle payload".utf8).write(to: bundleURL)

  let timeouts = ManualBluetoothTimeouts()
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 32, requestTimeoutSeconds: 0.05),
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { _ in },
    signingPrivateKeyProvider: { localSigningKey },
    keyAgreementPrivateKeyProvider: { localAgreementKey },
    timeoutScheduler: timeouts.scheduler
  )
  let peer = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: peerSigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: peerAgreementKey.publicKey.rawRepresentation
  )
  return ActiveBundleSendFixture(
    bundleURL: bundleURL,
    transport: transport,
    peer: peer,
    plan: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "head-a", commits: ["head-a"]),
    timeouts: timeouts
  )
}

private struct MobileIdleBundleReplyFixture {
  let localSigningKey: P256.Signing.PrivateKey
  let remoteSigningKey: P256.Signing.PrivateKey
  let bundleURL: URL
  let provider: StaticSyncBundleProvider
  let recorder: AutoAckOutboundEnvelopeSink
  let transport: CoreBluetoothSyncTransport
  let timeouts: ManualBluetoothTimeouts
}

/// Holds a send until the test opens it.
actor SendGate {
  private var open = false
  private var waiters: [CheckedContinuation<Void, Never>] = []
  func wait() async {
    if open { return }
    await withCheckedContinuation { waiters.append($0) }
  }
  func release() {
    open = true
    waiters.forEach { $0.resume() }
    waiters = []
  }
}

/// `serving` stands in for the static provider as the transport's head and bundle provider, and
/// `writeLock` is the lock its passive serve reads under.
private func mobileIdleBundleReplyFixture(
  filePrefix: String,
  requestTimeoutSeconds: TimeInterval,
  serving: SyncBundleProvider? = nil,
  writeLock: RepoWriteLocking,
  syncEndedGate: SendGate? = nil
) async throws -> MobileIdleBundleReplyFixture {
  let localSigningKey = P256.Signing.PrivateKey()
  let remoteSigningKey = P256.Signing.PrivateKey()
  let localAgreementKey = P256.KeyAgreement.PrivateKey()
  let remoteAgreementKey = P256.KeyAgreement.PrivateKey()
  let localHeads = SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "local-head"])
  let bundleURL = FileManager.default.temporaryDirectory
    .appendingPathComponent("\(filePrefix)-\(UUID().uuidString).pack")
  try Data("bundle payload".utf8).write(to: bundleURL)

  let provider = StaticSyncBundleProvider(heads: localHeads, bundleURL: bundleURL)
  let recorder = AutoAckOutboundEnvelopeSink(remoteSigningKey: remoteSigningKey)
  let timeouts = ManualBluetoothTimeouts()
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 32, requestTimeoutSeconds: requestTimeoutSeconds),
    bundleDirectory: FileManager.default.temporaryDirectory,
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    headProvider: serving ?? provider,
    bundleProvider: serving ?? provider,
    pairedPeerProvider: { deviceId in
      PairedDevice(
        id: deviceId,
        name: "iPad",
        publicKey: remoteSigningKey.publicKey.rawRepresentation,
        keyAgreementPublicKey: remoteAgreementKey.publicKey.rawRepresentation
      )
    },
    writeLock: writeLock,
    outboundEnvelopeOverride: { envelope in
      await recorder.recordAndAck(envelope)
      if case .syncEnded = envelope { await syncEndedGate?.wait() }
    },
    signingPrivateKeyProvider: { localSigningKey },
    keyAgreementPrivateKeyProvider: { localAgreementKey },
    timeoutScheduler: timeouts.scheduler
  )
  await recorder.attach(transport)
  return MobileIdleBundleReplyFixture(
    localSigningKey: localSigningKey,
    remoteSigningKey: remoteSigningKey,
    bundleURL: bundleURL,
    provider: provider,
    recorder: recorder,
    transport: transport,
    timeouts: timeouts
  )
}

/// The peer's signed heads, then its bundle request once the transport's signed head reply is
/// out (as a real peer asks), and the transport's answer. With `afterPassiveContextTimeout` the
/// passive context's timeout fires before the request arrives; `beforeRequest` runs just before it.
/// A request the peer did not sign (`signer`) gets no answer: the helper waits for its refusal.
private func requestBundleFromIdleFixture(
  _ fixture: MobileIdleBundleReplyFixture,
  afterPassiveContextTimeout: Bool,
  signer: IdleBundleRequestSigner = .peer,
  requested: SyncBundlePlan? = nil,
  beforeRequest: () async throws -> Void = {}
) async throws -> (plan: SyncBundlePlan, envelopes: [BluetoothSyncEnvelope]) {
  let codec = BluetoothEnvelopeCodec()
  _ = try await exchangePeerHeadsWithIdleFixture(fixture)
  if afterPassiveContextTimeout {
    // The only timeout armed so far is the passive context's; it runs on the state queue
    // before the request below.
    #expect(fixture.timeouts.fireAll() == 1)
  }
  try await beforeRequest()

  let plan = requested ?? SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "local-head", commits: ["local-head"])
  let request = switch signer {
  case .peer: try SyncBundleRequest.signed(plan, from: "ipad_alex", to: "iphone_alex", with: fixture.remoteSigningKey)
  case .stranger: try SyncBundleRequest.signed(plan, from: "ipad_alex", to: "iphone_alex", with: P256.Signing.PrivateKey())
  case .nobody: SyncBundleRequest(body: plan, fromDeviceId: "ipad_alex", toDeviceId: "iphone_alex")
  }
  let events = BluetoothProgressLog(fixture.transport)
  fixture.transport.handleIncomingEnvelopeData(try codec.encode(.bundleRequest(request)))
  guard signer == .peer else {
    try await waitForRefusal(events)
    #expect(events.count(.envelopeRefused) == 1)
    #expect(events.count(.error) == 0)
    return (plan, await fixture.recorder.envelopes)
  }
  try await waitUntil {
    await fixture.recorder.envelopes.contains { envelope in
      switch envelope {
      case .bundleManifest, .syncResult, .bundleRefusal: return true
      default: return false
      }
    }
  }
  return (plan, await fixture.recorder.envelopes)
}

/// The peer's signed heads, and the transport's signed head reply once it is out.
private func exchangePeerHeadsWithIdleFixture(_ fixture: MobileIdleBundleReplyFixture) async throws -> SyncHeadSummary? {
  let remoteHeads = try SyncHeadSummary(
    repoId: "vault",
    deviceId: "ipad_alex",
    heads: [
      "main": "remote-head",
      GitRefPolicy.remoteTrackingBranch(deviceId: "iphone_alex"): "base",
    ]
  )
    .signed(with: fixture.remoteSigningKey, recipientKeyId: "iphone_alex")
  fixture.transport.handleIncomingEnvelopeData(try BluetoothEnvelopeCodec().encode(.heads(remoteHeads)))
  try await waitUntil {
    await fixture.recorder.envelopes.contains { if case .heads = $0 { return true } else { return false } }
  }
  guard case .heads(let reply)? = await fixture.recorder.envelopes.first(where: { if case .heads = $0 { return true } else { return false } }) else { return nil }
  return reply
}

private enum IdleBundleRequestSigner {
  case peer, stranger, nobody
}

private struct MobilePassiveBundleExchangeFixture {
  let iphoneSigningKey: P256.Signing.PrivateKey
  let bundleURL: URL
  let ipadPeer: PairedDevice
  let outboundRecorder: RecordingOutboundEnvelopeSink
  let senderRecorder: AutoAckOutboundEnvelopeSink
  let iphoneTransport: CoreBluetoothSyncTransport
  let ipadTransport: CoreBluetoothSyncTransport
}

private func mobilePassiveBundleExchangeFixture(
  filePrefix: String,
  bundleProvider: SyncBundleProvider? = nil,
  passiveBundleHandler: @escaping SyncPassiveBundleHandler
) async throws -> MobilePassiveBundleExchangeFixture {
  let iphoneSigningKey = P256.Signing.PrivateKey()
  let ipadSigningKey = P256.Signing.PrivateKey()
  let iphoneAgreementKey = P256.KeyAgreement.PrivateKey()
  let ipadAgreementKey = P256.KeyAgreement.PrivateKey()
  let bundleURL = FileManager.default.temporaryDirectory
    .appendingPathComponent("\(filePrefix)-\(UUID().uuidString).pack")
  try Data("passive bundle payload".utf8).write(to: bundleURL)
  let outboundRecorder = RecordingOutboundEnvelopeSink()
  let senderRecorder = AutoAckOutboundEnvelopeSink(remoteSigningKey: ipadSigningKey)
  // Armed, never fired by the clock. A 1 s receive timeout expired under suite
  // load before the next chunk was applied; these tests wait on the event.
  let timeoutScheduler = ManualBluetoothTimeouts().scheduler

  let iphonePeer = PairedDevice(
    id: "iphone_alex",
    name: "iPhone",
    publicKey: iphoneSigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: iphoneAgreementKey.publicKey.rawRepresentation
  )
  let ipadPeer = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: ipadSigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: ipadAgreementKey.publicKey.rawRepresentation
  )
  let iphoneTransport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 32, requestTimeoutSeconds: 1),
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("\(filePrefix)-iphone-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { envelope in
      await senderRecorder.recordAndAck(envelope)
    },
    signingPrivateKeyProvider: { iphoneSigningKey },
    keyAgreementPrivateKeyProvider: { iphoneAgreementKey },
    timeoutScheduler: timeoutScheduler
  )
  await senderRecorder.attach(iphoneTransport)
  let ipadTransport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 32, requestTimeoutSeconds: 1),
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("\(filePrefix)-ipad-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "ipad_alex",
    headProvider: StaticSyncHeadProvider(heads: SyncHeadSummary(repoId: "vault", deviceId: "ipad_alex", heads: ["main": "ipad-head"])),
    bundleProvider: bundleProvider,
    pairedPeerProvider: { deviceId in
      deviceId == "iphone_alex" ? iphonePeer : nil
    },
    writeLock: NoopRepoWriteLock(),
    passiveBundleHandler: passiveBundleHandler,
    outboundEnvelopeOverride: { envelope in
      await outboundRecorder.record(envelope)
    },
    signingPrivateKeyProvider: { ipadSigningKey },
    keyAgreementPrivateKeyProvider: { ipadAgreementKey },
    timeoutScheduler: timeoutScheduler
  )

  return MobilePassiveBundleExchangeFixture(
    iphoneSigningKey: iphoneSigningKey,
    bundleURL: bundleURL,
    ipadPeer: ipadPeer,
    outboundRecorder: outboundRecorder,
    senderRecorder: senderRecorder,
    iphoneTransport: iphoneTransport,
    ipadTransport: ipadTransport
  )
}

/// With `earlyDone`, the sender's own signed done marker comes right after its manifest, before
/// the chunks. With `forged`, as a nearby sender who heard the bundle id could put them on the air
/// (S32b): every real chunk has a forged one with its bundle id and index (and a checksum of its
/// own payload) just before it and just after it, and the real done marker has two forged ones
/// for the same manifest just before it, one unsigned and one under a stranger's key.
private func sendPassiveBundleThroughFixture(_ fixture: MobilePassiveBundleExchangeFixture, earlyDone: Bool = false, forged: Bool = false, head: String = "iphone-head", historyRoots: [String] = []) async throws {
  let codec = BluetoothEnvelopeCodec()
  let signedLocalHeads = try SyncHeadSummary(repoId: "vault", deviceId: "iphone_alex", heads: ["main": "iphone-head"])
    .signed(with: fixture.iphoneSigningKey, recipientKeyId: "ipad_alex")
  fixture.ipadTransport.handleIncomingEnvelopeData(try codec.encode(.heads(signedLocalHeads)))
  // The bundle follows the passive side's signed head reply (its peer context is set by then).
  try await waitUntil {
    await fixture.outboundRecorder.envelopes.contains { if case .heads = $0 { return true } else { return false } }
  }
  let plan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: head, commits: [head], historyRoots: historyRoots)
  try await fixture.iphoneTransport.sendBundle(fixture.bundleURL, plan: plan, to: fixture.ipadPeer)
  for envelope in await fixture.senderRecorder.envelopes {
    switch envelope {
    case .bundleManifest(let manifest):
      fixture.ipadTransport.handleIncomingEnvelopeData(try codec.encode(envelope))
      if earlyDone {
        let done = try SyncBundleDone.signed(SyncBundleDoneBody(manifest: manifest), from: "iphone_alex", to: "ipad_alex", with: fixture.iphoneSigningKey)
        fixture.ipadTransport.handleIncomingEnvelopeData(try codec.encode(.bundleDone(done)))
      }
    case .bundleDone(let done) where forged:
      let unsigned = SyncBundleDone(body: done.body, fromDeviceId: "iphone_alex", toDeviceId: "ipad_alex")
      let stranger = try SyncBundleDone.signed(done.body, from: "iphone_alex", to: "ipad_alex", with: P256.Signing.PrivateKey())
      fixture.ipadTransport.handleIncomingEnvelopeData(try codec.encode(.bundleDone(unsigned)))
      fixture.ipadTransport.handleIncomingEnvelopeData(try codec.encode(.bundleDone(stranger)))
      fixture.ipadTransport.handleIncomingEnvelopeData(try codec.encode(envelope))
    case .bundleChunk(let chunk) where forged:
      let forged = try codec.encode(.bundleChunk(BundleChunk(
        bundleId: chunk.bundleId, chunkIndex: chunk.chunkIndex, totalChunks: chunk.totalChunks, payload: Data(repeating: 0x5A, count: chunk.byteLength)
      )))
      fixture.ipadTransport.handleIncomingEnvelopeData(forged)
      fixture.ipadTransport.handleIncomingEnvelopeData(try codec.encode(envelope))
      fixture.ipadTransport.handleIncomingEnvelopeData(forged)
    case .bundleChunk, .bundleDone:
      fixture.ipadTransport.handleIncomingEnvelopeData(try codec.encode(envelope))
    default:
      break
    }
  }
}

private struct CompleteResultBundleFixture {
  let remoteSigningKey: P256.Signing.PrivateKey
  let bundleURL: URL
  let sink: CompleteResultWithoutDoneAckSink
  let transport: CoreBluetoothSyncTransport
  let peer: PairedDevice
  let plan: SyncBundlePlan
}

private func completeResultBundleFixture(
  filePrefix: String,
  timeoutScheduler: BluetoothTimeoutScheduler? = nil
) async throws -> CompleteResultBundleFixture {
  let localSigningKey = P256.Signing.PrivateKey()
  let remoteSigningKey = P256.Signing.PrivateKey()
  let localAgreementKey = P256.KeyAgreement.PrivateKey()
  let remoteAgreementKey = P256.KeyAgreement.PrivateKey()
  let bundleURL = FileManager.default.temporaryDirectory
    .appendingPathComponent("\(filePrefix)-\(UUID().uuidString).pack")
  try Data("bundle payload".utf8).write(to: bundleURL)

  let sink = CompleteResultWithoutDoneAckSink(remoteSigningKey: remoteSigningKey)
  let transport = CoreBluetoothSyncTransport(
    configuration: BluetoothSyncConfiguration(chunkSize: 32, requestTimeoutSeconds: 1),
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("\(filePrefix)-transport-\(UUID().uuidString)", isDirectory: true),
    nonceStore: testNonceStore(),
    localRepoId: "vault",
    localDeviceId: "iphone_alex",
    writeLock: NoopRepoWriteLock(),
    outboundEnvelopeOverride: { envelope in
      await sink.recordAndRespond(envelope)
    },
    signingPrivateKeyProvider: { localSigningKey },
    keyAgreementPrivateKeyProvider: { localAgreementKey },
    timeoutScheduler: timeoutScheduler
  )
  await sink.attach(transport)
  let peer = PairedDevice(
    id: "ipad_alex",
    name: "iPad",
    publicKey: remoteSigningKey.publicKey.rawRepresentation,
    keyAgreementPublicKey: remoteAgreementKey.publicKey.rawRepresentation
  )
  return CompleteResultBundleFixture(
    remoteSigningKey: remoteSigningKey,
    bundleURL: bundleURL,
    sink: sink,
    transport: transport,
    peer: peer,
    plan: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "iphone-head", commits: ["iphone-head"])
  )
}
#endif

private struct SignedBundlePayloadFixture {
  let payload: Data
  let chunk: BundleChunk
  let manifest: BundleManifest
}

private func signedBundlePayloadFixture(
  payload: Data,
  nonce: String = "123456789012",
  privateKey: P256.Signing.PrivateKey
) throws -> SignedBundlePayloadFixture {
  let chunk = BundleChunk(bundleId: "bundle_1", chunkIndex: 0, totalChunks: 1, payload: payload)
  let manifest = try BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault_abc",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: nil,
    headCommit: "head",
    byteLength: payload.count,
    chunkCount: 1,
    sha256: BundleChunk.sha256Hex(payload),
    chunkSha256s: [chunk.checksum],
    nonce: Data(nonce.utf8)
  ).signed(with: privateKey)
  return SignedBundlePayloadFixture(payload: payload, chunk: chunk, manifest: manifest)
}

private func mergedStructuredFieldsBothOrientations(
  base: [String: String],
  ours: [String: String],
  theirs: [String: String],
  failureMessage: Comment
) -> ([String: String], [String: String])? {
  PoutineMobileJSRuntime.install()
  let forward = PoutineConflictResolver.mergeStructuredFields(path: "task/t.toml", objectType: "task", base: base, ours: ours, theirs: theirs)
  let swapped = PoutineConflictResolver.mergeStructuredFields(path: "task/t.toml", objectType: "task", base: base, ours: theirs, theirs: ours)
  guard case let .merged(forwardFields) = forward, case let .merged(swappedFields) = swapped else {
    Issue.record(failureMessage)
    return nil
  }
  return (forwardFields, swappedFields)
}

private struct BundledLibGit2TwoDeviceFixture {
  let root: URL
  let deviceA: URL
  let deviceB: URL
  let bundleURL: URL
  let driver: BundledLibGit2RepositoryDriver
  let identity: GitCommitIdentity

  func ensureDeviceA() async throws {
    try await driver.ensureRepository(at: deviceA, mainBranch: "main", deviceBranch: "main")
  }

  func ensureDeviceB() async throws {
    try await driver.ensureRepository(at: deviceB, mainBranch: "main", deviceBranch: "main")
  }

  func commitFile(on repoPath: URL, relativePath: String, contents: String, message: String) async throws -> String {
    let url = repoPath.appendingPathComponent(relativePath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(contents.utf8).write(to: url)
    try await driver.stageAllVaultFiles(repoPath: repoPath, excluding: MobileVaultBootstrapper.gitExcludedPaths)
    return try #require(await driver.commit(repoPath: repoPath, message: message, identity: identity, branch: "main"))
  }

  func importBundleFromDeviceA(baseCommit: String?, headCommit: String) async throws -> GitImportResult {
    try await driver.createBundle(repoPath: deviceA, baseCommit: baseCommit, headCommit: headCommit, branch: "main", destination: bundleURL)
    return try await driver.importBundle(bundleURL, repoPath: deviceB, remoteDeviceId: "deviceA", branch: "main")
  }

  func mergeImportedBundleIntoDeviceB(_ imported: GitImportResult, conflictResolver: PoutineGitConflictResolving) async throws -> GitMergeResult {
    try await driver.merge(
      repoPath: deviceB,
      branch: imported.branch,
      into: "main",
      conflictResolver: conflictResolver,
      excluding: MobileVaultBootstrapper.gitExcludedPaths
    )
  }
}

private func bundledLibGit2TwoDeviceFixture(filePrefix: String) -> BundledLibGit2TwoDeviceFixture {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("\(filePrefix)-\(UUID().uuidString)", isDirectory: true)
  return BundledLibGit2TwoDeviceFixture(
    root: root,
    deviceA: root.appendingPathComponent("deviceA", isDirectory: true),
    deviceB: root.appendingPathComponent("deviceB", isDirectory: true),
    bundleURL: root.appendingPathComponent("a.bundle"),
    driver: BundledLibGit2RepositoryDriver(),
    identity: GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local")
  )
}

private func passiveBundleManifest(baseCommit: String?) -> BundleManifest {
  BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault_abc",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: baseCommit,
    headCommit: "ipad-head",
    byteLength: 12,
    chunkCount: 1,
    sha256: BundleChunk.sha256Hex(Data("bundle bytes".utf8)),
    nonce: Data("123456789012".utf8)
  )
}

private func applyPassiveBundle(_ coordinator: SyncCoordinator, baseCommit: String?) async -> SyncResult {
  await coordinator.applyReceivedBundle(
    URL(fileURLWithPath: "/tmp/incoming.bundle"),
    manifest: passiveBundleManifest(baseCommit: baseCommit),
    from: PairedDevice(id: "ipad_alex", name: "Alex's iPad")
  )
}

private actor RecordingOutboundEnvelopeSink {
  private(set) var envelopes: [BluetoothSyncEnvelope] = []
  /// What `probe` read as each envelope went out (in step with `envelopes`): a test's view of the
  /// transport at the moment of the send.
  private(set) var probed: [Int] = []
  private var probe: (@Sendable () -> Int)?

  func setProbe(_ probe: @escaping @Sendable () -> Int) { self.probe = probe }

  func record(_ envelope: BluetoothSyncEnvelope) {
    envelopes.append(envelope)
    probed.append(probe?() ?? 0)
  }
}

private actor RecordingSyncTransportEventSink {
  private(set) var events: [(kind: CoreBluetoothSyncTransportEventKind, token: String?, message: String?)] = []

  func record(kind: CoreBluetoothSyncTransportEventKind, token: String?, message: String?) {
    events.append((kind: kind, token: token, message: message))
  }

  func contains(kind: CoreBluetoothSyncTransportEventKind, token: String) -> Bool {
    events.contains { $0.kind == kind && $0.token == token }
  }

  func count(kind: CoreBluetoothSyncTransportEventKind) -> Int {
    events.filter { $0.kind == kind }.count
  }

  func messages(kind: CoreBluetoothSyncTransportEventKind) -> [String] {
    events.compactMap { $0.kind == kind ? $0.message : nil }
  }
}

private actor PassiveBundleApplyRecorder {
  private(set) var applied: [(url: URL, manifest: BundleManifest, peer: PairedDevice)] = []

  func record(url: URL, manifest: BundleManifest, peer: PairedDevice) {
    applied.append((url, manifest, peer))
  }
}

#if canImport(CoreBluetooth)
private struct FakeDuplexBluetoothKnobs: Sendable {
  var dropEveryNthEnvelope: Int?
  var delayedAckNanoseconds: UInt64
  var duplicateEveryNthEnvelope: Int?
  var reorderEveryPair: Bool
  var smallMTU: Int

  init(
    dropEveryNthEnvelope: Int? = nil,
    delayedAckNanoseconds: UInt64 = 0,
    duplicateEveryNthEnvelope: Int? = nil,
    reorderEveryPair: Bool = false,
    smallMTU: Int = 185
  ) {
    self.dropEveryNthEnvelope = dropEveryNthEnvelope
    self.delayedAckNanoseconds = delayedAckNanoseconds
    self.duplicateEveryNthEnvelope = duplicateEveryNthEnvelope
    self.reorderEveryPair = reorderEveryPair
    self.smallMTU = smallMTU
  }
}

private actor FakeDuplexBluetoothLink {
  private let codec = BluetoothEnvelopeCodec()
  private let knobs: FakeDuplexBluetoothKnobs
  private var transports: [String: CoreBluetoothSyncTransport] = [:]
  private var deliveredEnvelopes: [BluetoothSyncEnvelope] = []
  private var deliveryCount = 0
  private var reorderedEnvelope: (from: String, envelope: BluetoothSyncEnvelope)?
  private var pendingFramesByDeviceId: [String: [String: BluetoothTransportFrameBuffer]] = [:]

  init(knobs: FakeDuplexBluetoothKnobs = FakeDuplexBluetoothKnobs()) {
    self.knobs = knobs
  }

  func attach(deviceId: String, transport: CoreBluetoothSyncTransport) {
    transports[deviceId] = transport
  }

  func deliver(from deviceId: String, envelope: BluetoothSyncEnvelope) async throws {
    deliveryCount += 1
    deliveredEnvelopes.append(envelope)
    if let dropEveryNthEnvelope = knobs.dropEveryNthEnvelope,
       dropEveryNthEnvelope > 0,
       deliveryCount % dropEveryNthEnvelope == 0 {
      return
    }
    if case .bundleAck = envelope, knobs.delayedAckNanoseconds > 0 {
      try await Task.sleep(nanoseconds: knobs.delayedAckNanoseconds)
    }
    if knobs.reorderEveryPair {
      if let held = reorderedEnvelope {
        reorderedEnvelope = nil
        try deliverNow(from: deviceId, envelope: envelope)
        try deliverNow(from: held.from, envelope: held.envelope)
      } else {
        reorderedEnvelope = (deviceId, envelope)
      }
    } else {
      try deliverNow(from: deviceId, envelope: envelope)
    }
    if let duplicateEveryNthEnvelope = knobs.duplicateEveryNthEnvelope,
       duplicateEveryNthEnvelope > 0,
       deliveryCount % duplicateEveryNthEnvelope == 0 {
      try deliverNow(from: deviceId, envelope: envelope)
    }
  }

  func envelopeCount(where matches: @Sendable (BluetoothSyncEnvelope) -> Bool) -> Int {
    deliveredEnvelopes.filter(matches).count
  }

  private func deliverNow(from deviceId: String, envelope: BluetoothSyncEnvelope) throws {
    guard let targetEntry = transports.first(where: { $0.key != deviceId }) else {
      throw SyncProtocolError.notConnected
    }
    let targetDeviceId = targetEntry.key
    let target = targetEntry.value
    let data = try codec.encode(envelope)
    if data.count <= knobs.smallMTU {
      target.handleIncomingEnvelopeData(data)
      return
    }
    let frames = try CoreBluetoothSyncTransport.makeTransportFrames(
      messageId: UUID().uuidString,
      envelopeData: data,
      maxFrameBytes: knobs.smallMTU
    )
    var pendingFrames = pendingFramesByDeviceId[targetDeviceId] ?? [:]
    for frame in frames {
      if let reassembled = try CoreBluetoothSyncTransport.reassembleTransportFrame(frame, pendingFrames: &pendingFrames) {
        target.handleIncomingEnvelopeData(reassembled)
      }
    }
    pendingFramesByDeviceId[targetDeviceId] = pendingFrames
  }
}

private actor AutoAckOutboundEnvelopeSink {
  private(set) var envelopes: [BluetoothSyncEnvelope] = []
  private var transport: CoreBluetoothSyncTransport?
  private let codec = BluetoothEnvelopeCodec()
  private let remoteSigningKey: P256.Signing.PrivateKey
  private var manifestDigestByBundleId: [String: String] = [:]

  init(remoteSigningKey: P256.Signing.PrivateKey) {
    self.remoteSigningKey = remoteSigningKey
  }

  func attach(_ transport: CoreBluetoothSyncTransport) {
    self.transport = transport
  }

  func recordAndAck(_ envelope: BluetoothSyncEnvelope) {
    envelopes.append(envelope)
    do {
      switch envelope {
      case .bundleManifest(let manifest):
        let digest = SHA256.hash(data: manifest.signingPayload).map { String(format: "%02x", $0) }.joined()
        manifestDigestByBundleId[manifest.bundleId] = digest
        transport?.handleIncomingEnvelopeData(try codec.encode(.bundleAck(try BluetoothBundleAck(
          bundleId: manifest.bundleId,
          chunkIndex: BluetoothTransportAck.manifestIndex,
          manifestDigest: digest,
          fromDeviceId: manifest.recipientKeyId ?? "ipad_alex",
          toDeviceId: manifest.fromDeviceId
        ).signed(with: remoteSigningKey))))
      case .bundleChunk(let chunk):
        transport?.handleIncomingEnvelopeData(try codec.encode(.bundleAck(try BluetoothBundleAck(
          bundleId: chunk.bundleId,
          chunkIndex: chunk.chunkIndex,
          manifestDigest: manifestDigestByBundleId[chunk.bundleId] ?? "",
          fromDeviceId: "ipad_alex",
          toDeviceId: "iphone_alex"
        ).signed(with: remoteSigningKey))))
      case .bundleDone(let done):
        let bundleId = done.body.bundleId
        transport?.handleIncomingEnvelopeData(try codec.encode(.bundleAck(try BluetoothBundleAck(
          bundleId: bundleId,
          chunkIndex: BluetoothTransportAck.doneIndex,
          manifestDigest: manifestDigestByBundleId[bundleId] ?? "",
          fromDeviceId: "ipad_alex",
          toDeviceId: "iphone_alex"
        ).signed(with: remoteSigningKey))))
      default:
        break
      }
    } catch {
      Issue.record("Unable to auto-ack outbound envelope: \(error)")
    }
  }
}

private actor CompleteResultWithoutDoneAckSink {
  private(set) var envelopes: [BluetoothSyncEnvelope] = []
  private var transport: CoreBluetoothSyncTransport?
  private let codec = BluetoothEnvelopeCodec()
  private let remoteSigningKey: P256.Signing.PrivateKey
  private var manifestByBundleId: [String: BundleManifest] = [:]
  private var storedDoneAck: BluetoothBundleAck?

  init(remoteSigningKey: P256.Signing.PrivateKey) {
    self.remoteSigningKey = remoteSigningKey
  }

  func attach(_ transport: CoreBluetoothSyncTransport) {
    self.transport = transport
  }

  func recordAndRespond(_ envelope: BluetoothSyncEnvelope) {
    envelopes.append(envelope)
    do {
      switch envelope {
      case .bundleManifest(let manifest):
        manifestByBundleId[manifest.bundleId] = manifest
        transport?.handleIncomingEnvelopeData(try codec.encode(.bundleAck(try ack(
          bundleId: manifest.bundleId,
          chunkIndex: BluetoothTransportAck.manifestIndex,
          manifestDigest: manifest.ackDigest,
          toDeviceId: manifest.fromDeviceId
        ))))
      case .bundleChunk(let chunk):
        transport?.handleIncomingEnvelopeData(try codec.encode(.bundleAck(try ack(
          bundleId: chunk.bundleId,
          chunkIndex: chunk.chunkIndex,
          manifestDigest: manifestByBundleId[chunk.bundleId]?.ackDigest ?? "",
          toDeviceId: "iphone_alex"
        ))))
      case .bundleDone(let done):
        let bundleId = done.body.bundleId
        guard let manifest = manifestByBundleId[bundleId] else { return }
        let result = try SyncResult(status: .complete)
          .withBundleContext(manifest: manifest)
          .signed(with: remoteSigningKey, fromDeviceId: "ipad_alex", toDeviceId: manifest.fromDeviceId)
        storedDoneAck = try ack(
          bundleId: bundleId,
          chunkIndex: BluetoothTransportAck.doneIndex,
          manifestDigest: manifest.ackDigest,
          toDeviceId: manifest.fromDeviceId
        )
        transport?.handleIncomingEnvelopeData(try codec.encode(.syncResult(result)))
      default:
        break
      }
    } catch {
      Issue.record("Unable to complete outbound envelope with sync result: \(error)")
    }
  }

  func deliverStoredDoneAck() {
    guard let storedDoneAck else { return }
    do {
      transport?.handleIncomingEnvelopeData(try codec.encode(.bundleAck(storedDoneAck)))
    } catch {
      Issue.record("Unable to deliver stored done ack: \(error)")
    }
  }

  private func ack(bundleId: String, chunkIndex: Int, manifestDigest: String, toDeviceId: String) throws -> BluetoothBundleAck {
    try BluetoothBundleAck(
      bundleId: bundleId,
      chunkIndex: chunkIndex,
      manifestDigest: manifestDigest,
      fromDeviceId: "ipad_alex",
      toDeviceId: toDeviceId
    ).signed(with: remoteSigningKey)
  }
}
#endif

actor RecordingBootstrapGitDriver: LibGit2RepositoryDriver {
  struct EnsureCall: Equatable {
    var mainBranch: String
    var deviceBranch: String
  }

  var ensureRepositoryCalls: [EnsureCall] = []
  var commits: [String] = []
  var stageExcludedPaths: [[String]] = []
  var updatedBranches: [String] = []

  func ensureRepository(at repoPath: URL, mainBranch: String, deviceBranch: String) async throws {
    ensureRepositoryCalls.append(EnsureCall(mainBranch: mainBranch, deviceBranch: deviceBranch))
  }

  func worktreeDeletedPaths(repoPath: URL) async throws -> [String] { [] }

  func hasWorkingTreeChanges(repoPath: URL) async throws -> Bool {
    true
  }

  func stageAllVaultFiles(repoPath: URL, excluding excludedPaths: [String]) async throws {
    stageExcludedPaths.append(excludedPaths)
  }

  func commit(repoPath: URL, message: String, identity: GitCommitIdentity, branch: String) async throws -> String? {
    commits.append(message)
    return "initial"
  }

  func refs(repoPath: URL, names: [String]) async throws -> [String: String] {
    [:]
  }

  func listRefs(repoPath: URL, prefix: String) async throws -> [String: String] {
    [:]
  }

  func objectExists(repoPath: URL, commit: String) async throws -> Bool {
    false
  }

  func isAncestor(repoPath: URL, ancestor: String, descendant: String) async throws -> Bool {
    false
  }

  func revList(repoPath: URL, from baseCommit: String?, to headCommit: String) async throws -> [String] {
    []
  }

  func commits(repoPath: URL, reachableFrom headCommit: String, hiding: [String]) async throws -> [String] {
    []
  }

  func createBundle(repoPath: URL, baseCommit: String?, headCommit: String, branch: String, hiding: [String], destination: URL) async throws {}

  func verifyBundle(_ bundleURL: URL, repoPath: URL) async throws {}

  func importBundle(_ bundleURL: URL, repoPath: URL, remoteDeviceId: String, branch: String) async throws -> GitImportResult {
    GitImportResult(branch: branch, headCommit: "imported")
  }

  func updateLocalBranch(repoPath: URL, branch: String, to commit: String) async throws {
    updatedBranches.append(branch)
  }

  func deleteLocalBranch(repoPath: URL, branch: String) async throws {}

  func merge(repoPath: URL, branch: String, into mainBranch: String, conflictResolver: PoutineGitConflictResolving, excluding excludedPaths: [String], heldDeletions: Set<String>, peer: PairedDevice) async throws -> GitMergeResult {
    .clean
  }

  func commitMergeResolution(repoPath: URL, branch: String, into mainBranch: String, identity: GitCommitIdentity, message: String, excluding excludedPaths: [String]) async throws -> String? {
    nil
  }
}

/// Reproduces "object updates do not sync": create an object, sync it, then
/// UPDATE it and re-sync — the receiver's WORKING TREE must reflect the new
/// content (creates worked via RECREATE_MISSING; the bug was that the merge
/// checkout didn't overwrite already-present files).
@Suite struct LibGit2UpdateSyncSuite {
  private func write(_ text: String, to file: String, at root: URL) throws {
    try Data(text.utf8).write(to: root.appendingPathComponent(file), options: .atomic)
  }
  private func read(_ file: String, at root: URL) -> String? {
    try? String(contentsOf: root.appendingPathComponent(file), encoding: .utf8)
  }

  @Test func libgit2SyncAppliesUpdatesToExistingFilesInWorkingTree() async throws {
    let driver = BundledLibGit2RepositoryDriver()
    PoutineMobileJSRuntime.install()
    let resolver = StructuredPoutineGitConflictResolver()
    let identity = GitCommitIdentity(name: "Test", email: "t@poutine.local")
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("upd-\(UUID().uuidString)")
    let aPath = tmp.appendingPathComponent("a"); let bPath = tmp.appendingPathComponent("b")
    try FileManager.default.createDirectory(at: aPath, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: bPath, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }

    // A creates shared.txt = v1.
    try await driver.ensureRepository(at: aPath, mainBranch: "main", deviceBranch: "device/A")
    try write("v1\n", to: "shared.txt", at: aPath)
    try await driver.stageAllVaultFiles(repoPath: aPath, excluding: [])
    let maybeC1 = try await driver.commit(repoPath: aPath, message: "v1", identity: identity, branch: "main")
    let c1 = try #require(maybeC1)

    // B receives C1 (create) and merges → working tree should have v1.
    try await driver.ensureRepository(at: bPath, mainBranch: "main", deviceBranch: "device/B")
    let b1 = tmp.appendingPathComponent("b1.bundle")
    try await driver.createBundle(repoPath: aPath, baseCommit: nil, headCommit: c1, branch: "main", destination: b1)
    let imp1 = try await driver.importBundle(b1, repoPath: bPath, remoteDeviceId: "A", branch: "main")
    _ = try await driver.merge(repoPath: bPath, branch: imp1.branch, into: "main", conflictResolver: resolver, excluding: [])
    #expect(read("shared.txt", at: bPath) == "v1\n")

    // A UPDATES shared.txt = v2.
    try write("v2\n", to: "shared.txt", at: aPath)
    try await driver.stageAllVaultFiles(repoPath: aPath, excluding: [])
    let maybeC2 = try await driver.commit(repoPath: aPath, message: "v2", identity: identity, branch: "main")
    let c2 = try #require(maybeC2)

    // B receives C1..C2 (update) and merges → working tree MUST now have v2.
    let b2 = tmp.appendingPathComponent("b2.bundle")
    try await driver.createBundle(repoPath: aPath, baseCommit: c1, headCommit: c2, branch: "main", destination: b2)
    let imp2 = try await driver.importBundle(b2, repoPath: bPath, remoteDeviceId: "A", branch: "main")
    _ = try await driver.merge(repoPath: bPath, branch: imp2.branch, into: "main", conflictResolver: resolver, excluding: [])
    #expect(read("shared.txt", at: bPath) == "v2\n")
  }
}
