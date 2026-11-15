import Foundation
import PoutineSyncCore
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutinePairingQRApple
@testable import PoutineBluetoothSyncHelperCore

// The command handler now translates the stdio protocol into operations on a
// transport-backed `MacSyncServing` (the real one wraps `LanTcpSyncTransport`).
// Discovery and the pairing handshake stream asynchronously through the service's
// own event sink, so these tests cover the handler's request/response routing,
// its local trust edits (rotate/revoke/notify-unpair), and trusted-peer gating.

@Test func helperCommandCodecRoundTripsStructuredCommands() throws {
  let codec = SyncHelperJSONCodec()
  let command = SyncHelperCommand(
    id: "cmd_1",
    command: .sync,
    deviceId: "ipad_alex",
    localHeads: SyncHeadSummary(repoId: "vault_abc", deviceId: "macbook_alex", heads: ["device/macbook_alex": "a1"])
  )

  let data = try JSONEncoder.poutineHelper.encode(command)
  let decoded = try codec.decodeCommand(data)

  #expect(decoded == command)
}

@Test func helperRejectsMalformedJsonCommand() throws {
  let codec = SyncHelperJSONCodec()
  #expect(throws: Error.self) {
    _ = try codec.decodeCommand(Data(#"{"id":"cmd_1","command":"missing_command"}"#.utf8))
  }
}

@Test func helperStartsTransportAndDiscovery() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  let start = await handler.handle(SyncHelperCommand(id: "start_1", command: .startSyncTransport))
  let scan = await handler.handle(SyncHelperCommand(id: "scan_1", command: .scan))

  #expect(start.isEmpty)
  #expect(scan.isEmpty)
  #expect(await service.startedTransport)
  #expect(await service.startedDiscovery)
}

/// A QR renderer a test injects: one fixed matrix for every payload.
private struct FixedPairingQr: PairingQrRendering {
  func modules(for payload: String) -> [String]? { ["10", "01"] }
}

@Test func helperAdvertiseOpensPairingSessionAndRepliesWithTheInvitation() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  let events = await handler.handle(SyncHelperCommand(
    id: "adv_1",
    command: .advertise,
    localDeviceName: "Alex's Mac",
    pairingSessionId: "session_1",
    nonce: "nonce-1234567"
  ))

  #expect(events.count == 1)
  #expect(events[0].kind == .progress)
  #expect(events[0].commandId == "adv_1")
  #expect(events[0].pairingProgress == true)
  #expect(events[0].message == "Advertising Alex's Mac for pairing")
  #expect(await service.advertised.first?.pairingSessionId == "session_1")
  // The reply carries what the Sync panel shows: QR payload, grouped code, QR modules.
  let invitation = try #require(events[0].pairingInvitation)
  let advertised = try #require(await service.lastInvitation)
  #expect(invitation.pairingSessionId == "session_1")
  #expect(invitation.uri == advertised.uri)
  #expect(invitation.code == advertised.groupedCode)
  #expect(invitation.code.split(separator: " ").count == 6)
  #expect(try PairingCredential.parse(invitation.uri) == .invitation(advertised))
  #expect(invitation.qrModules.count >= 21)
  #expect(invitation.qrModules.allSatisfy { $0.count == invitation.qrModules.count })
  // The secret is only in the invitation, never in the message.
  #expect(events[0].message?.contains(advertised.code) == false)

  // CH19: the QR renderer is the handler's, injected at init (CoreImage by default).
  let injected = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: RecordingMacSyncService(), qr: FixedPairingQr())
  let injectedEvents = await injected.handle(SyncHelperCommand(id: "adv_2", command: .advertise, pairingSessionId: "session_2", nonce: "nonce-7654321"))
  #expect(injectedEvents.first?.pairingInvitation?.qrModules == ["10", "01"])
}

@Test func helperRejectsInvalidAdvertiseAndPairCommands() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  let badAdvertise = await handler.handle(SyncHelperCommand(command: .advertise, pairingSessionId: "", nonce: "n"))
  let noCode = await handler.handle(SyncHelperCommand(command: .pair, deviceId: "ipad_alex"))
  let badPair = await handler.handle(SyncHelperCommand(command: .pair, deviceId: "ipad_alex", pairingCode: "bad"))

  #expect(badAdvertise.map(\.kind) == [.error])
  // SYNC-CLASS-2: a failed advertise ends the pairing session it was opening.
  #expect(badAdvertise.first?.errorClass == .pairing && badAdvertise.first?.advertiseFailure == true)
  #expect(noCode.map(\.kind) == [.error])
  #expect(noCode.first?.advertiseFailure == nil)
  #expect(badPair.map(\.kind) == [.syncTransportError])
  #expect(badPair.first?.message?.hasPrefix("Pairing failed:") == true)
  #expect(badPair.first?.errorClass == .pairing)
  #expect(await service.advertised.isEmpty)
  #expect(await service.paired.isEmpty)
}

@Test func helperPairDelegatesTypedCodesAndScannedPayloadsToTransport() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  // The handshake (and the `paired` event) stream from the service's transport
  // sink, and pair runs in a detached task, so handle() returns no events.
  let typed = PairingCode.grouped(PairingCode.generate())
  let events = await handler.handle(SyncHelperCommand(command: .pair, pairingCode: typed))
  #expect(events.isEmpty)
  for _ in 0..<100 where await service.paired.isEmpty { try? await Task.sleep(nanoseconds: 20_000_000) }
  #expect(await service.paired.first == typed)

  // A scanned QR pairs the same way: the code alone finds the advertiser.
  let scanned = PairingInvitation(code: PairingCode.generate(), pairingSessionId: "s", nonce: "n", deviceId: "iphone_sam", deviceName: "Sam's iPhone", fingerprint: "fp").uri
  #expect(await handler.handle(SyncHelperCommand(command: .pair, pairingCode: scanned)).isEmpty)
  for _ in 0..<100 where await service.paired.count < 2 { try? await Task.sleep(nanoseconds: 20_000_000) }
  #expect(await service.paired.last == scanned)
}

@Test func helperSyncsWithTrustedDevice() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: Data())]
  ))
  let service = RecordingMacSyncService()
  let sink = EventSink()
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: service, emit: sink.emit)

  let events = await handler.handle(SyncHelperCommand(id: "sync_1", command: .sync, deviceId: "ipad_alex"))

  #expect(events.isEmpty) // the sync's terminal event streams via the sink
  let emitted = await sink.wait()
  #expect(emitted.count == 1)
  #expect(emitted[0].commandId == "sync_1")
  #expect(emitted[0].kind == .syncComplete)
  #expect(emitted[0].status == .complete)
  #expect(await service.synced.first?.id == "ipad_alex")
}

@Test func helperReportsConflictsFromSync() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: Data())]
  ))
  let service = RecordingMacSyncService(result: SyncResult(status: .conflict, message: "review needed"))
  let sink = EventSink()
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: service, emit: sink.emit)

  let events = await handler.handle(SyncHelperCommand(command: .sync, deviceId: "ipad_alex"))

  #expect(events.isEmpty)
  let emitted = await sink.wait()
  #expect(emitted.count == 1)
  #expect(emitted[0].kind == .syncComplete)
  #expect(emitted[0].status == .conflict)
  #expect(emitted[0].errorClass == .conflict)
}

/// W1: an error result's class reaches the terminal event; a success carries none.
@Test func helperSyncOutcomeEventsCarryTheResultsErrorClass() {
  let refused = syncOutcomeEvent(commandId: "c1", outcome: MacSyncOutcome(result: .failure(LanFrameSecurityError.malformedFrame), changedPaths: nil))
  #expect(refused.kind == .error && refused.errorClass == .security)
  let busy = syncOutcomeEvent(commandId: "c2", outcome: MacSyncOutcome(result: .failure(SyncProtocolError.timedOut), changedPaths: nil))
  #expect(busy.errorClass == .transient)
  let done = syncOutcomeEvent(commandId: "c3", outcome: MacSyncOutcome(result: SyncResult(status: .complete), changedPaths: []))
  #expect(done.kind == .syncComplete && done.errorClass == nil)
  #expect(done.headsOnly == nil)
  let pushed = syncOutcomeEvent(commandId: "c4", outcome: MacSyncOutcome(result: SyncResult(status: .complete, headsOnly: true), changedPaths: []))
  #expect(pushed.kind == .syncComplete && pushed.headsOnly == true)
}

/// SYNC-CLASS-2: the engine's pairing advertise failure is a pairing-class transport error
/// marked advertiseFailure, and a heads-only completion is marked headsOnly; others carry neither.
@Test func helperMarksEngineAdvertiseFailuresAndHeadsOnlyCompletions() {
  let sink = EventSink()
  MacLanSyncService.map(.advertiseFailed(message: "Cannot advertise over Bonjour."), emit: sink.emit)
  MacLanSyncService.map(.transportError(message: "Wrong pairing codes.", deviceId: nil, errorClass: .pairing), emit: sink.emit)
  MacLanSyncService.map(.syncCompleted(result: SyncResult(status: .complete, headsOnly: true), device: nil, changedPaths: [], passive: false), emit: sink.emit)
  MacLanSyncService.map(.syncCompleted(result: SyncResult(status: .complete), device: nil, changedPaths: [], passive: false), emit: sink.emit)
  let events = sink.collected()
  #expect(events.map(\.kind) == [.syncTransportError, .syncTransportError, .syncComplete, .syncComplete])
  #expect(events.map(\.errorClass) == [.pairing, .pairing, nil, nil])
  #expect(events.map(\.advertiseFailure) == [true, nil, nil, nil])
  #expect(events.map(\.headsOnly) == [nil, nil, true, nil])
}

@Test func helperRejectsSyncForRevokedDevice() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: Data(), revokedAt: Date())]
  ))
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: service)

  let events = await handler.handle(SyncHelperCommand(command: .sync, deviceId: "ipad_alex"))

  #expect(events.count == 1)
  #expect(events[0].kind == .error)
  #expect(events[0].message?.contains("revokedDevice") == true)
  #expect(events[0].errorClass == .security)
  #expect(await service.synced.isEmpty)
}

@Test func helperRejectsSyncForUntrustedDevice() async throws {
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: RecordingMacSyncService())

  let events = await handler.handle(SyncHelperCommand(command: .sync, deviceId: "ipad_alex"))

  #expect(events.count == 1)
  #expect(events[0].kind == .error)
  #expect(events[0].message?.contains("revokedDevice") == true)
  #expect(events[0].errorClass == .security)
}

@Test func helperRevokesTrustedDevice() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: Data())]
  ))
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: service)

  let revoke = await handler.handle(SyncHelperCommand(command: .revoke, deviceId: "ipad_alex"))
  let store = try await trustStore.loadTrustStore()

  #expect(revoke.map(\.kind) == [.unpairNotice, .revoked])
  #expect(revoke[1].message == "ipad_alex")
  #expect(store.devices["ipad_alex"]?.isRevoked == true)
  // PV5: the revoke rotated the tag key, so the advertisement is published under it at once.
  #expect(store.tagKeyGeneration == 1)
  #expect(await service.advertisementRefreshes == 1)
  _ = await handler.handle(SyncHelperCommand(command: .forget, deviceId: "ipad_alex"))
  #expect(await service.advertisementRefreshes == 2)
}

@Test func helperRotatesPairingKey() async throws {
  let initialPrivate = P256.Signing.PrivateKey()
  let initialKey = initialPrivate.publicKey.rawRepresentation
  let rotatedKey = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: initialKey, keyAgreementPublicKey: Data())]
  ))
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: RecordingMacSyncService())

  // Without a rotation signature by the pinned key the renderer can't re-pin the peer.
  let unsigned = await handler.handle(SyncHelperCommand(id: "rotate_0", command: .rotateKey, deviceId: "ipad_alex", newPublicKey: rotatedKey))
  #expect(unsigned.first?.kind != .keyRotated)
  #expect(try await trustStore.loadTrustStore().devices["ipad_alex"]?.publicKey == initialKey)

  let signature = try PairingKeyRotation.sign(deviceId: "ipad_alex", newPublicKey: rotatedKey, keySequence: 1, with: initialPrivate)
  let events = await handler.handle(SyncHelperCommand(id: "rotate_1", command: .rotateKey, deviceId: "ipad_alex", newPublicKey: rotatedKey, rotationSignature: signature))
  let store = try await trustStore.loadTrustStore()

  #expect(events.count == 1)
  #expect(events[0].kind == .keyRotated)
  #expect(store.devices["ipad_alex"]?.publicKey == rotatedKey)
  #expect(store.devices["ipad_alex"]?.keySequence == 2)
}

@Test func helperNotifiesUnpairForTrustedDeviceOnly() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: Data())]
  ))
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: RecordingMacSyncService())

  let trusted = await handler.handle(SyncHelperCommand(command: .notifyUnpair, deviceId: "ipad_alex", reason: "Remove this Mac."))
  let unknown = await handler.handle(SyncHelperCommand(command: .notifyUnpair, deviceId: "ghost"))

  #expect(trusted.count == 1)
  #expect(trusted[0].kind == .unpairNotice)
  #expect(trusted[0].message == "Remove this Mac.")
  #expect(unknown.count == 1)
  #expect(unknown[0].kind == .error)
}

@Test func helperCancelStopsServiceAndAcknowledges() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  let events = await handler.handle(SyncHelperCommand(id: "cancel_1", command: .cancel))

  #expect(events == [SyncHelperEvent(commandId: "cancel_1", kind: .cancelled)])
  #expect(await service.cancelled)
}

@Test func helperSurfacesObservableErrorWhenServiceFails() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: Data())]
  ))
  let sink = EventSink()
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: FailingMacSyncService(), emit: sink.emit)

  let events = await handler.handle(SyncHelperCommand(id: "sync_2", command: .sync, deviceId: "ipad_alex"))

  #expect(events.isEmpty)
  let emitted = await sink.wait()
  #expect(emitted.count == 1)
  #expect(emitted[0].commandId == "sync_2")
  #expect(emitted[0].kind == .error)
  #expect(emitted[0].errorCode?.contains("TestSyncError") == true)
}

@Test func helperListConflictsRepliesByCommandId() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  let events = await handler.handle(SyncHelperCommand(id: "list_1", command: .listConflicts))

  #expect(events.count == 1)
  #expect(events[0].commandId == "list_1")
  #expect(events[0].kind == .conflicts)
  #expect(events[0].conflictEntries == [])
  #expect(events[0].heldDeletions?.map(\.device) == ["peer"])
  #expect(await service.listedConflicts)
}

/// FORK-CHOICE: a forked-push question reaches Electron on the same conflicts reply as a
/// restored-history one, with its typed cause, both heads and each side's summary.
@Test func helperListConflictsCarriesAForkedQuestionWithBothSides() async throws {
  let service = RecordingMacSyncService()
  let question = UnrelatedHistoryQuestion(
    id: "peer", device: "peer", deviceName: "Travel iPad", localHead: "parked", incomingHead: "forked", incomingRoots: [], cause: .forked,
    askedAt: "2026-11-01T00:00:00Z", localSide: HistorySideSummary(commits: 1, fileCount: 2, files: ["a.toml", "b.toml"]),
    incomingSide: HistorySideSummary(commits: 2, fileCount: 1, files: ["c.toml"])
  )
  await service.ask([question])
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)
  let events = await handler.handle(SyncHelperCommand(id: "list_fork", command: .listConflicts))
  #expect(events.first?.unrelatedHistories == [question])
  let event = try #require(events.first)
  let line = String(decoding: try JSONEncoder().encode(event), as: UTF8.self)
  #expect(line.contains("\"cause\":\"forked\""))
  #expect(line.contains("\"incomingSide\":{"))
}

/// SY6: the answer to a restored-history question replies with the peer and the decision.
@Test func helperResolveUnrelatedHistoryRepliesWithTheDecision() async throws {
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: RecordingMacSyncService())
  let events = await handler.handle(SyncHelperCommand(id: "unrelated", command: .resolveUnrelatedHistory, conflictId: "peer", decision: "keepIncoming"))
  #expect(events.map(\.kind) == [.syncConflictResolved])
  #expect(events.first?.conflictId == "peer")
  #expect(events.first?.conflictDecision == "keepIncoming")
}

@Test func helperResolveHeldDeletionRepliesWithRemovedPaths() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  for (decision, removed) in [("apply", ["note/a.md"]), ("keep", [])] {
    let events = await handler.handle(SyncHelperCommand(id: "held_\(decision)", command: .resolveHeldDeletion, conflictId: "peer", decision: decision))
    #expect(events.count == 1)
    #expect(events[0].kind == .syncConflictResolved)
    #expect(events[0].conflictId == "peer")
    #expect(events[0].changedPaths?.map(\.path) == removed)
  }
}

@Test func helperResolveConflictForwardsResolvedEvent() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  let events = await handler.handle(SyncHelperCommand(id: "res_1", command: .resolveConflict, conflictId: "ipad:note/n.toml#title", decision: "keepRemote"))

  #expect(events.count == 1)
  #expect(events[0].commandId == "res_1")
  #expect(events[0].kind == .syncConflictResolved)
  #expect(events[0].conflictId == "ipad:note/n.toml#title")
  #expect(events[0].conflictDecision == "keepRemote")
  #expect(await service.resolvedConflicts.count == 1)
}

@Test func helperResolveConflictRejectsMissingArgs() async throws {
  let service = RecordingMacSyncService()
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: service)

  let events = await handler.handle(SyncHelperCommand(id: "res_2", command: .resolveConflict, conflictId: "ipad:note/n.toml"))

  #expect(events.count == 1)
  #expect(events[0].kind == .error)
}

@Test func helperListPairedDevicesReturnsTrustStore() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", deviceName: "Alex's iPad", publicKey: key, keyAgreementPublicKey: Data([9]), keyId: "k1")]
  ))
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: RecordingMacSyncService())

  let events = await handler.handle(SyncHelperCommand(id: "lp_1", command: .listPairedDevices))

  #expect(events.count == 1)
  #expect(events[0].commandId == "lp_1")
  #expect(events[0].kind == .pairedDevices)
  #expect(events[0].pairedDevices?.count == 1)
  #expect(events[0].pairedDevices?.first?.deviceId == "ipad_alex")
  #expect(events[0].pairedDevices?.first?.deviceName == "Alex's iPad")
  #expect(events[0].pairedDevices?.first?.publicKey == key.base64EncodedString())
  #expect(events[0].pairedDevices?.first?.isRevoked == false)
}

// L2: the paired-device list carries each peer's authenticated wake info.
@Test func helperListPairedDevicesIncludesWakeInfo() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let wake = DeviceWakeInfo(apnsToken: String(repeating: "ab", count: 32), apnsTopic: "app.poutine.ios", apnsEnvironment: "production")
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["iphone": PairedDeviceKey(deviceId: "iphone", deviceName: "iPhone", publicKey: key, keyAgreementPublicKey: Data([9]), keyId: "k1", wake: wake, timeZone: "America/Toronto")]
  ))
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: RecordingMacSyncService())
  let events = await handler.handle(SyncHelperCommand(id: "lp_w", command: .listPairedDevices))
  #expect(events.first?.pairedDevices?.first?.wake == wake)
  #expect(events.first?.pairedDevices?.first?.timeZone == "America/Toronto")
}

@Test func helperClearPairedDevicesEmptiesTrustStore() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: Data([9]), keyId: "k1")]
  ))
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: RecordingMacSyncService())

  let events = await handler.handle(SyncHelperCommand(id: "clr_1", command: .clearPairedDevices))

  #expect(events.count == 1)
  #expect(events[0].commandId == "clr_1")
  #expect(events[0].kind == .pairedDevicesCleared)
  #expect(events[0].message == "1")
  #expect(try await trustStore.loadTrustStore().devices.isEmpty)
}

@Test func helperConflictOpSurfacesServiceError() async throws {
  let handler = SyncHelperCommandHandler(trustStore: InMemoryTrustedDeviceStore(), service: FailingMacSyncService())

  let events = await handler.handle(SyncHelperCommand(id: "list_err", command: .listConflicts))

  #expect(events.count == 1)
  #expect(events[0].commandId == "list_err")
  #expect(events[0].kind == .error)
}

// MARK: - Test doubles

/// Collects events the handler streams from its detached pair/sync tasks, with an
/// async wait so tests don't race the task.
private final class EventSink: Sendable {
  private let events = Mutex<[SyncHelperEvent]>([])
  var emit: @Sendable (SyncHelperEvent) -> Void { { event in self.events.withLock { $0.append(event) } } }
  func collected() -> [SyncHelperEvent] { events.withLock { $0 } }
  func wait(forAtLeast count: Int = 1, timeout: TimeInterval = 2) async -> [SyncHelperEvent] {
    for _ in 0..<Int(timeout * 50) {
      if collected().count >= count { break }
      try? await Task.sleep(nanoseconds: 20_000_000)
    }
    return collected()
  }
}

private actor RecordingMacSyncService: MacSyncServing {
  var startedTransport = false
  var startedDiscovery = false
  var advertised: [(pairingSessionId: String, nonce: String)] = []
  var lastInvitation: PairingInvitation?
  var paired: [String] = []
  var synced: [PairedDevice] = []
  var localName = ""
  var cancelled = false
  var advertisementRefreshes = 0
  private let result: SyncResult

  func refreshAdvertisement() async { advertisementRefreshes += 1 }

  init(result: SyncResult = SyncResult(status: .complete)) {
    self.result = result
  }

  func setLocalDeviceName(_ name: String) async { localName = name }
  func startTransport() async throws { startedTransport = true }
  func startDiscovery() async throws { startedDiscovery = true }
  func advertisePairing(pairingSessionId: String, nonce: String) async throws -> PairingInvitation {
    advertised.append((pairingSessionId, nonce))
    let invitation = PairingInvitation(code: PairingCode.generate(), pairingSessionId: pairingSessionId, nonce: nonce, deviceId: "mac_alex", deviceName: "Alex's Mac", fingerprint: "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU")
    lastInvitation = invitation
    return invitation
  }
  func stopPairing() async {}
  func pair(pairingCode: String) async throws -> PairedDevice {
    paired.append(pairingCode)
    return PairedDevice(id: "peer", name: "peer")
  }
  func sync(with device: PairedDevice) async throws -> MacSyncOutcome {
    synced.append(device)
    return MacSyncOutcome(result: result, changedPaths: [])
  }
  func publicIdentity() async throws -> PairedDevice {
    PairedDevice(id: "local", name: "Local", publicKey: Data([1]), keyAgreementPublicKey: Data([2]))
  }
  func sendUnpairNotice(to device: PairedDevice, reason: String) async throws {}
  func completeDraftFlush(requestId: String) async {}
  func cancel() async { cancelled = true }

  var listedConflicts = false
  var resolvedConflicts: [(id: String, decision: String)] = []
  func listConflicts() async throws -> [EnrichedConflictEntry] {
    listedConflicts = true
    return []
  }
  func resolveConflict(id: String, decision: String) async throws -> [ConflictResolutionEvent] {
    resolvedConflicts.append((id, decision))
    return [ConflictResolutionEvent(kind: .resolved, id: id, decision: decision, objectPath: "note/n.toml")]
  }
  func resolveConflictGroup(_ inputs: [ConflictResolutionInput]) async throws -> [ConflictResolutionEvent] {
    inputs.map { ConflictResolutionEvent(kind: .resolved, id: $0.id, decision: $0.decision, objectPath: "note/n.toml") }
  }
  func promoteConflictCopy(id: String) async throws -> [ConflictResolutionEvent] {
    [ConflictResolutionEvent(kind: .updated, id: id, decision: "promote", objectPath: "note/n.toml")]
  }
  func discardConflictCopy(id: String) async throws -> [ConflictResolutionEvent] {
    [ConflictResolutionEvent(kind: .resolved, id: id, decision: "discard", objectPath: "note/n.toml")]
  }
  func listHeldDeletions() async throws -> [HeldDeletion] {
    [HeldDeletion(id: "peer", device: "peer", files: ["note/a.md": "abc"], vaultFileCount: 12, heldAt: "2026-01-01T00:00:00.000Z")]
  }
  func resolveHeldDeletion(id: String, decision: String) async throws -> [String] { decision == "apply" ? ["note/a.md"] : [] }
  var unrelatedHistories: [UnrelatedHistoryQuestion] = []
  func ask(_ questions: [UnrelatedHistoryQuestion]) { unrelatedHistories = questions }
  func listUnrelatedHistories() async throws -> [UnrelatedHistoryQuestion] { unrelatedHistories }
  func resolveUnrelatedHistory(id: String, decision: String) async throws {}
}

private enum TestSyncError: Error {
  case unavailable
}

private actor FailingMacSyncService: MacSyncServing {
  func setLocalDeviceName(_ name: String) async {}
  func startTransport() async throws { throw TestSyncError.unavailable }
  func startDiscovery() async throws { throw TestSyncError.unavailable }
  func advertisePairing(pairingSessionId: String, nonce: String) async throws -> PairingInvitation { throw TestSyncError.unavailable }
  func stopPairing() async {}
  func pair(pairingCode: String) async throws -> PairedDevice { throw TestSyncError.unavailable }
  func sync(with device: PairedDevice) async throws -> MacSyncOutcome { throw TestSyncError.unavailable }
  func publicIdentity() async throws -> PairedDevice { throw TestSyncError.unavailable }
  func sendUnpairNotice(to device: PairedDevice, reason: String) async throws {}
  func completeDraftFlush(requestId: String) async {}
  func cancel() async {}
  func listConflicts() async throws -> [EnrichedConflictEntry] { throw TestSyncError.unavailable }
  func resolveConflict(id: String, decision: String) async throws -> [ConflictResolutionEvent] { throw TestSyncError.unavailable }
  func resolveConflictGroup(_ inputs: [ConflictResolutionInput]) async throws -> [ConflictResolutionEvent] { throw TestSyncError.unavailable }
  func promoteConflictCopy(id: String) async throws -> [ConflictResolutionEvent] { throw TestSyncError.unavailable }
  func discardConflictCopy(id: String) async throws -> [ConflictResolutionEvent] { throw TestSyncError.unavailable }
  func listHeldDeletions() async throws -> [HeldDeletion] { throw TestSyncError.unavailable }
  func resolveHeldDeletion(id: String, decision: String) async throws -> [String] { throw TestSyncError.unavailable }
  func listUnrelatedHistories() async throws -> [UnrelatedHistoryQuestion] { throw TestSyncError.unavailable }
  func resolveUnrelatedHistory(id: String, decision: String) async throws { throw TestSyncError.unavailable }
}

/// A service that does not implement the LAN-only operations gets the protocol default:
/// `SyncProtocolError.unavailable`, not a success that did nothing. `FailingMacSyncService`
/// leaves those six methods to the default (its own methods throw `TestSyncError` instead).
@Test func macSyncServingDefaultsThrowUnavailable() async {
  let service = FailingMacSyncService()
  await #expect(throws: SyncProtocolError.unavailable) { try await service.setOllamaSharing(port: 11434) }
  await #expect(throws: SyncProtocolError.unavailable) { try await service.allowVaultJoin(deviceId: "peer") }
  await #expect(throws: SyncProtocolError.unavailable) { try await service.setAutoSyncEnabled(true) }
  await #expect(throws: SyncProtocolError.unavailable) { try await service.reconnectPeers() }
  await #expect(throws: SyncProtocolError.unavailable) { try await service.syncAllPeers(trigger: "wake") }
  await #expect(throws: SyncProtocolError.unavailable) { try await service.refreshAdvertisement() }
}

@Test func helperCommandsOnAnUnavailableServiceDoNotReportSuccess() async throws {
  let key = P256.Signing.PrivateKey().publicKey.rawRepresentation
  let trustStore = InMemoryTrustedDeviceStore(store: PairingTrustStore(
    devices: ["ipad_alex": PairedDeviceKey(deviceId: "ipad_alex", publicKey: key, keyAgreementPublicKey: Data())]
  ))
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: FailingMacSyncService())
  let commands = [
    SyncHelperCommand(id: "auto", command: .setAutoSync, enabled: true),
    SyncHelperCommand(id: "redial", command: .reconnectPeers),
    SyncHelperCommand(id: "wake", command: .syncAllPeers, reason: "wake"),
    SyncHelperCommand(id: "ollama", command: .setOllamaShare, ollamaPort: 11434),
    SyncHelperCommand(id: "join", command: .sync, deviceId: "ipad_alex", joinVault: true),
  ]
  for command in commands {
    let events = await handler.handle(command)
    #expect(events.count == 1)
    #expect(events[0].kind == .error)
    #expect(events[0].commandId == command.id)
    #expect(events[0].message == "unavailable")
  }
}

private extension JSONEncoder {
  static var poutineHelper: JSONEncoder {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    return encoder
  }
}
