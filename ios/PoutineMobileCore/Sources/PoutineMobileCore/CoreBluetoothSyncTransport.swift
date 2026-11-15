#if canImport(CoreBluetooth)
import CoreBluetooth
import PoutineCapture
#endif
import Foundation
import os
import PoutineSyncCore
import PoutineFileProtection

#if canImport(CoreBluetooth)
public enum CoreBluetoothSyncTransportEventKind: Equatable, Sendable {
  case started
  case peerFound
  case peerConnected
  case peerDisconnected
  case progress
  case error
  /// An envelope this device dropped because it is not verifiably the active peer's: undecodable,
  /// unsigned, badly signed, replayed, another device's, or one no session has a place for. The
  /// token is the claimed sender when the envelope names one, the message why. No sync state
  /// changed: a refusal like this never ends the sync in progress.
  case envelopeRefused
  /// A signed unpair notice this device did not act on: it failed verification or the handler threw,
  /// so the pairing stands. The token is the claimed sender, the message why. The Sync panel tells
  /// the user (the notice owner), since nothing else changed on screen.
  case unpairNoticeRefused
}

/// When a transport timeout fires: the scheduler calls `fire` once, `seconds` from now. Unset,
/// the transport's state queue clock does. A test passes its own and fires a timeout once the
/// event it checks has happened: a loaded machine delays a real timer's rivals, not their order.
public typealias BluetoothTimeoutScheduler = @Sendable (_ seconds: TimeInterval, _ fire: @escaping @Sendable () -> Void) -> Void

public final class CoreBluetoothSyncTransport: NSObject, SyncTransport, BluetoothUnpairNoticeTransport, Sendable {
  public static let syncPeerFoundNotification = Notification.Name("PoutineSyncPeerFound")
  public static let syncPeerConnectedNotification = Notification.Name("PoutineSyncPeerConnected")
  private static let stateQueueKey = DispatchSpecificKey<Void>()
  private static let logger = PoutineNativeLogger(category: "sync")
  fileprivate static let maxPendingFrameMessages = 16
  /// Reassembly cap; it currently equals the shared body limit (bodyMaxBytes).
  fileprivate static let maxPendingFrameBytes = SharedLimits.bodyMaxBytes
  fileprivate static let frameBufferTTL: TimeInterval = 30
  fileprivate static let connectionReadyTimeout: TimeInterval = 8
  public let configuration: BluetoothSyncConfiguration
  private let stateQueue = DispatchQueue(label: "app.poutine.bluetooth-sync.transport")
  private let localRepoId: String
  private let localDeviceId: String
  private let signingPrivateKeyProvider: @Sendable () throws -> P256.Signing.PrivateKey
  private let keyAgreementPrivateKeyProvider: @Sendable () throws -> P256.KeyAgreement.PrivateKey
  private let headProvider: SyncHeadProvider?
  private let bundleProvider: SyncBundleProvider?
  private let pairedPeerProvider: SyncPairedPeerProvider?
  private let passiveLocalChangePreflight: SyncPassiveLocalChangePreflight?
  /// The repo write lock the passive serve reads this device's heads and plans a pull under
  /// (`SyncBundleRequests.servedHeads`, LAN-PULL-LOCK, BT-PULL-LOCK); the bundle itself is built
  /// outside it.
  let writeLock: RepoWriteLocking
  private let passiveBundleHandler: SyncPassiveBundleHandler?
  private let unpairNoticeHandler: SyncUnpairNoticeHandler?
  private let outboundEnvelopeOverride: (@Sendable (BluetoothSyncEnvelope) async throws -> Void)?
  private let timeoutScheduler: BluetoothTimeoutScheduler?
  /// One turn at a time for the sends that claim the transport for a peer outside a sync of this
  /// device's own: serving a peer's bundle request and the SYNC_ENDED notice it is owed. Both
  /// reserve the transport (`activatePeer`), so run side by side the second fails busy and its
  /// bundle or notice is lost.
  let passiveSendTurn = AsyncTurnLock()
  private let codec: BluetoothEnvelopeCodec
  private let bundleStore: ReceivedBundleStore
  private let nonceStore: SyncNonceStore
  private struct State {
    var peerActivity = SyncPeerActivity()
    var centralManager: CBCentralManager?
    var peripheralManager: CBPeripheralManager?
    var connectedPeripheral: CBPeripheral?
    var connectedCentral: CBCentral?
    var envelopeCharacteristic: CBMutableCharacteristic?
    var writableCharacteristic: CBCharacteristic?
    var writableNotificationsReady: Bool = false
    var pendingHeadsContinuation: CheckedContinuation<SyncHeadSummary, Error>?
    var pendingHeadsWaitId: UUID?
    var pendingBundleContinuation: CheckedContinuation<URL, Error>?
    var pendingBundleWaitId: UUID?
    var pendingWriteContinuation: CheckedContinuation<Void, Error>?
    var notifyReadyContinuation: CheckedContinuation<Void, Error>?
    var notifyReadyWaitId: UUID?
    var connectionReadyContinuations: [UUID: CheckedContinuation<Void, Error>] = [:]
    var pendingAckContinuations: [String: CheckedContinuation<Void, Error>] = [:]
    var pendingAckExpectations: [String: BluetoothAckExpectation] = [:]
    var pendingFrames: [String: BluetoothTransportFrameBuffer] = [:]
    var activePeer: PairedDevice?
    var activePeerHeads: SyncHeadSummary?
    var passivePeerContextWaitId: UUID?
    var recentPassivePeerContext: RecentPassivePeerContext?
    var preferredOutboundRoute: BluetoothSyncOutboundRoute?
    var pendingManifest: BundleManifest?
    var outboundManifests: [String: BundleManifest] = [:]
    var outboundManifestDigests: [String: String] = [:]
    var completedOutboundBundleDigests: [String: String] = [:]
    var completedOutboundBundleDates: [String: Date] = [:]
    var completedInboundDones: [String: CompletedInboundDone] = [:]
    var completedInboundDoneDates: [String: Date] = [:]
    var pendingChunks: [Int: BundleChunk] = [:]
    var completedBundleURL: URL?
    var completedBundleManifest: BundleManifest?
    var pendingBundlePlan: SyncBundlePlan?
    var pendingBundleRequest: SyncBundleRequest?
    var targetPeerDeviceId: String?
    var activePeerReservedForLocalOperation: Bool = false
    var syncDiscoveryTokensByPeripheral: [UUID: [String]] = [:]
    var isStarted: Bool = false
    var faultInjector: SyncFaultInjector?
    var eventSink: (@Sendable (CoreBluetoothSyncTransportEventKind, String?, String?) -> Void)?
  }

  private let state = OSAllocatedUnfairLock(uncheckedState: State())

  private var centralManager: CBCentralManager? {
    get { state.withLockUnchecked { $0.centralManager } }
    set { state.withLockUnchecked { $0.centralManager = newValue } }
  }
  private var peripheralManager: CBPeripheralManager? {
    get { state.withLockUnchecked { $0.peripheralManager } }
    set { state.withLockUnchecked { $0.peripheralManager = newValue } }
  }
  private var connectedPeripheral: CBPeripheral? {
    get { state.withLockUnchecked { $0.connectedPeripheral } }
    set { state.withLockUnchecked { $0.connectedPeripheral = newValue } }
  }
  private var connectedCentral: CBCentral? {
    get { state.withLockUnchecked { $0.connectedCentral } }
    set { state.withLockUnchecked { $0.connectedCentral = newValue } }
  }
  private var envelopeCharacteristic: CBMutableCharacteristic? {
    get { state.withLockUnchecked { $0.envelopeCharacteristic } }
    set { state.withLockUnchecked { $0.envelopeCharacteristic = newValue } }
  }
  private var writableCharacteristic: CBCharacteristic? {
    get { state.withLockUnchecked { $0.writableCharacteristic } }
    set { state.withLockUnchecked { $0.writableCharacteristic = newValue } }
  }
  private var writableNotificationsReady: Bool {
    get { state.withLockUnchecked { $0.writableNotificationsReady } }
    set { state.withLockUnchecked { $0.writableNotificationsReady = newValue } }
  }
  private var pendingHeadsContinuation: CheckedContinuation<SyncHeadSummary, Error>? {
    get { state.withLockUnchecked { $0.pendingHeadsContinuation } }
    set { state.withLockUnchecked { $0.pendingHeadsContinuation = newValue } }
  }
  private var pendingHeadsWaitId: UUID? {
    get { state.withLockUnchecked { $0.pendingHeadsWaitId } }
    set { state.withLockUnchecked { $0.pendingHeadsWaitId = newValue } }
  }
  private var pendingBundleContinuation: CheckedContinuation<URL, Error>? {
    get { state.withLockUnchecked { $0.pendingBundleContinuation } }
    set { state.withLockUnchecked { $0.pendingBundleContinuation = newValue } }
  }
  private var pendingBundleWaitId: UUID? {
    get { state.withLockUnchecked { $0.pendingBundleWaitId } }
    set { state.withLockUnchecked { $0.pendingBundleWaitId = newValue } }
  }
  private var pendingWriteContinuation: CheckedContinuation<Void, Error>? {
    get { state.withLockUnchecked { $0.pendingWriteContinuation } }
    set { state.withLockUnchecked { $0.pendingWriteContinuation = newValue } }
  }
  private var notifyReadyContinuation: CheckedContinuation<Void, Error>? {
    get { state.withLockUnchecked { $0.notifyReadyContinuation } }
    set { state.withLockUnchecked { $0.notifyReadyContinuation = newValue } }
  }
  private var notifyReadyWaitId: UUID? {
    get { state.withLockUnchecked { $0.notifyReadyWaitId } }
    set { state.withLockUnchecked { $0.notifyReadyWaitId = newValue } }
  }
  private var connectionReadyContinuations: [UUID: CheckedContinuation<Void, Error>] {
    get { state.withLockUnchecked { $0.connectionReadyContinuations } }
    set { state.withLockUnchecked { $0.connectionReadyContinuations = newValue } }
  }
  private var pendingAckContinuations: [String: CheckedContinuation<Void, Error>] {
    get { state.withLockUnchecked { $0.pendingAckContinuations } }
    set { state.withLockUnchecked { $0.pendingAckContinuations = newValue } }
  }
  private var pendingAckExpectations: [String: BluetoothAckExpectation] {
    get { state.withLockUnchecked { $0.pendingAckExpectations } }
    set { state.withLockUnchecked { $0.pendingAckExpectations = newValue } }
  }
  private var pendingFrames: [String: BluetoothTransportFrameBuffer] {
    get { state.withLockUnchecked { $0.pendingFrames } }
    set { state.withLockUnchecked { $0.pendingFrames = newValue } }
  }
  private var activePeer: PairedDevice? {
    get { state.withLockUnchecked { $0.activePeer } }
    set { state.withLockUnchecked { $0.activePeer = newValue } }
  }
  private var activePeerHeads: SyncHeadSummary? {
    get { state.withLockUnchecked { $0.activePeerHeads } }
    set { state.withLockUnchecked { $0.activePeerHeads = newValue } }
  }
  private var passivePeerContextWaitId: UUID? {
    get { state.withLockUnchecked { $0.passivePeerContextWaitId } }
    set { state.withLockUnchecked { $0.passivePeerContextWaitId = newValue } }
  }
  private var recentPassivePeerContext: RecentPassivePeerContext? {
    get { state.withLockUnchecked { $0.recentPassivePeerContext } }
    set { state.withLockUnchecked { $0.recentPassivePeerContext = newValue } }
  }
  private var preferredOutboundRoute: BluetoothSyncOutboundRoute? {
    get { state.withLockUnchecked { $0.preferredOutboundRoute } }
    set { state.withLockUnchecked { $0.preferredOutboundRoute = newValue } }
  }
  private var pendingManifest: BundleManifest? {
    get { state.withLockUnchecked { $0.pendingManifest } }
    set { state.withLockUnchecked { $0.pendingManifest = newValue } }
  }
  private var outboundManifests: [String: BundleManifest] {
    get { state.withLockUnchecked { $0.outboundManifests } }
    set { state.withLockUnchecked { $0.outboundManifests = newValue } }
  }
  private var outboundManifestDigests: [String: String] {
    get { state.withLockUnchecked { $0.outboundManifestDigests } }
    set { state.withLockUnchecked { $0.outboundManifestDigests = newValue } }
  }
  private var completedOutboundBundleDigests: [String: String] {
    get { state.withLockUnchecked { $0.completedOutboundBundleDigests } }
    set { state.withLockUnchecked { $0.completedOutboundBundleDigests = newValue } }
  }
  private var completedOutboundBundleDates: [String: Date] {
    get { state.withLockUnchecked { $0.completedOutboundBundleDates } }
    set { state.withLockUnchecked { $0.completedOutboundBundleDates = newValue } }
  }
  private var completedInboundDones: [String: CompletedInboundDone] {
    get { state.withLockUnchecked { $0.completedInboundDones } }
    set { state.withLockUnchecked { $0.completedInboundDones = newValue } }
  }
  private var completedInboundDoneDates: [String: Date] {
    get { state.withLockUnchecked { $0.completedInboundDoneDates } }
    set { state.withLockUnchecked { $0.completedInboundDoneDates = newValue } }
  }
  private var pendingChunks: [Int: BundleChunk] {
    get { state.withLockUnchecked { $0.pendingChunks } }
    set { state.withLockUnchecked { $0.pendingChunks = newValue } }
  }
  private var completedBundleURL: URL? {
    get { state.withLockUnchecked { $0.completedBundleURL } }
    set { state.withLockUnchecked { $0.completedBundleURL = newValue } }
  }
  private var completedBundleManifest: BundleManifest? {
    get { state.withLockUnchecked { $0.completedBundleManifest } }
    set { state.withLockUnchecked { $0.completedBundleManifest = newValue } }
  }
  private var pendingBundlePlan: SyncBundlePlan? {
    get { state.withLockUnchecked { $0.pendingBundlePlan } }
    set { state.withLockUnchecked { $0.pendingBundlePlan = newValue } }
  }
  /// The signed request of the receive in progress: a refusal must answer exactly it.
  private var pendingBundleRequest: SyncBundleRequest? {
    get { state.withLockUnchecked { $0.pendingBundleRequest } }
    set { state.withLockUnchecked { $0.pendingBundleRequest = newValue } }
  }
  private var targetPeerDeviceId: String? {
    get { state.withLockUnchecked { $0.targetPeerDeviceId } }
    set { state.withLockUnchecked { $0.targetPeerDeviceId = newValue } }
  }
  private var activePeerReservedForLocalOperation: Bool {
    get { state.withLockUnchecked { $0.activePeerReservedForLocalOperation } }
    set { state.withLockUnchecked { $0.activePeerReservedForLocalOperation = newValue } }
  }
  private var syncDiscoveryTokensByPeripheral: [UUID: [String]] {
    get { state.withLockUnchecked { $0.syncDiscoveryTokensByPeripheral } }
    set { state.withLockUnchecked { $0.syncDiscoveryTokensByPeripheral = newValue } }
  }
  public private(set) var isStarted: Bool {
    get { state.withLockUnchecked { $0.isStarted } }
    set { state.withLockUnchecked { $0.isStarted = newValue } }
  }
  /// Test-only fault seam (`SyncFaultPoint.receivedBundleChunk`); nil in production.
  public var faultInjector: SyncFaultInjector? {
    get { state.withLockUnchecked { $0.faultInjector } }
    set { state.withLockUnchecked { $0.faultInjector = newValue } }
  }
  public var eventSink: (@Sendable (CoreBluetoothSyncTransportEventKind, String?, String?) -> Void)? {
    get { state.withLockUnchecked { $0.eventSink } }
    set { state.withLockUnchecked { $0.eventSink = newValue } }
  }

  public init(
    configuration: BluetoothSyncConfiguration = BluetoothSyncConfiguration(),
    bundleDirectory: URL,
    nonceStore: SyncNonceStore,
    localRepoId: String = "",
    localDeviceId: String = "",
    headProvider: SyncHeadProvider? = nil,
    bundleProvider: SyncBundleProvider? = nil,
    pairedPeerProvider: SyncPairedPeerProvider? = nil,
    passiveLocalChangePreflight: SyncPassiveLocalChangePreflight? = nil,
    writeLock: RepoWriteLocking,
    passiveBundleHandler: SyncPassiveBundleHandler? = nil,
    unpairNoticeHandler: SyncUnpairNoticeHandler? = nil,
    outboundEnvelopeOverride: (@Sendable (BluetoothSyncEnvelope) async throws -> Void)? = nil,
    signingPrivateKeyProvider: @escaping @Sendable () throws -> P256.Signing.PrivateKey = {
      throw SyncProtocolError.unavailable
    },
    keyAgreementPrivateKeyProvider: @escaping @Sendable () throws -> P256.KeyAgreement.PrivateKey = {
      throw SyncProtocolError.unavailable
    },
    timeoutScheduler: BluetoothTimeoutScheduler? = nil
  ) {
    self.configuration = configuration
    self.timeoutScheduler = timeoutScheduler
    self.localRepoId = localRepoId
    self.localDeviceId = localDeviceId
    self.headProvider = headProvider
    self.bundleProvider = bundleProvider
    self.pairedPeerProvider = pairedPeerProvider
    self.passiveLocalChangePreflight = passiveLocalChangePreflight
    self.writeLock = writeLock
    self.passiveBundleHandler = passiveBundleHandler
    self.unpairNoticeHandler = unpairNoticeHandler
    self.outboundEnvelopeOverride = outboundEnvelopeOverride
    self.signingPrivateKeyProvider = signingPrivateKeyProvider
    self.keyAgreementPrivateKeyProvider = keyAgreementPrivateKeyProvider
    self.codec = BluetoothEnvelopeCodec()
    self.bundleStore = ReceivedBundleStore(directory: bundleDirectory)
    self.nonceStore = nonceStore
    super.init()
    stateQueue.setSpecific(key: Self.stateQueueKey, value: ())
  }

  public func start() throws {
#if targetEnvironment(simulator)
    throw SyncProtocolError.unavailable
#else
    var didStart = false
    stateQueue.sync {
      guard !isStarted else {
        restartCentralScanIfPossible()
        return
      }
      isStarted = true
      didStart = true
      guard outboundEnvelopeOverride == nil else { return }
      self.centralManager = CBCentralManager(delegate: self, queue: stateQueue)
      self.peripheralManager = CBPeripheralManager(delegate: self, queue: stateQueue)
    }
    if didStart {
      eventSink?(.started, nil, "Bluetooth sync transport started.")
    }
#endif
  }

  public func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    try start()
    try onStateQueue { try activatePeer(device) }
    let signedLocalHeads: SyncHeadSummary
    do {
      signedLocalHeads = try signHeads(localHeads, to: device)
    } catch {
      onStateQueue { clearActivePeerIfIdle() }
      throw error
    }
    return try await withCheckedThrowingContinuation { continuation in
      let waitId = UUID()
      onStateQueue {
        pendingHeadsContinuation = continuation
        pendingHeadsWaitId = waitId
      }
      Task {
        do {
          try await send(.heads(signedLocalHeads))
          // The reply wait starts once the heads are out, like an ack wait: armed before the
          // send, a send that starts late (a busy device) timed out before it ran, and a send
          // failure surfaced as .timedOut instead of its own error.
          onStateQueue { scheduleHeadsTimeout(waitId: waitId) }
        } catch {
          onStateQueue {
            if pendingHeadsWaitId == waitId, pendingHeadsContinuation != nil {
              pendingHeadsContinuation = nil
              pendingHeadsWaitId = nil
              clearActivePeerIfIdle()
              continuation.resume(throwing: error)
            }
          }
        }
      }
    }
  }

  public func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws {
    try start()
    try onStateQueue { try activatePeer(device) }
    do {
      let signingPrivateKey = try signingPrivateKeyProvider()
      guard let peerAgreementPublicKey = device.keyAgreementPublicKey else { throw SyncProtocolError.invalidEnvelope }
      let fileByteCount = try bundleFileSize(bundleURL)
      guard fileByteCount <= configuration.maxBundleBytes else {
        throw SyncProtocolError.insecureManifest("bundle exceeds configured size limit")
      }
      let plaintext = try Data(contentsOf: bundleURL, options: [.mappedIfSafe])
      guard plaintext.count <= configuration.maxBundleBytes else {
        throw SyncProtocolError.insecureManifest("bundle exceeds configured size limit")
      }
      let encrypted = try encryptBundleBytes(
        plaintext,
        agreementPrivateKey: keyAgreementPrivateKeyProvider(),
        peerAgreementPublicKeyData: peerAgreementPublicKey,
        fromDeviceId: localDeviceId,
        toDeviceId: device.id,
        plan: plan
      )
      let data = encrypted.ciphertext
      guard data.count <= configuration.maxBundleBytes else {
        throw SyncProtocolError.insecureManifest("encrypted bundle exceeds configured size limit")
      }
      let transfer = try SyncBundleSecurity.makeSignedTransfer(
        bundleData: data,
        chunkSize: configuration.chunkSize,
        plan: plan,
        repoId: localRepoId,
        fromDeviceId: localDeviceId,
        toDevice: device,
        encryptionNonce: encrypted.nonce,
        signingPrivateKey: signingPrivateKey
      )
      let manifest = transfer.manifest
      onStateQueue {
        outboundManifests[manifest.bundleId] = manifest
        outboundManifestDigests[manifest.bundleId] = manifest.ackDigest
      }
      defer {
        onStateQueue {
          outboundManifests.removeValue(forKey: manifest.bundleId)
          outboundManifestDigests.removeValue(forKey: manifest.bundleId)
          clearActivePeerIfIdle()
        }
      }
      try await sendAndWaitForAck(.bundleManifest(manifest), bundleId: manifest.bundleId, chunkIndex: BluetoothTransportAck.manifestIndex)
      for chunk in transfer.chunks {
        try await sendAndWaitForAck(.bundleChunk(chunk), bundleId: manifest.bundleId, chunkIndex: chunk.chunkIndex)
      }
      let done = try SyncBundleDone.signed(SyncBundleDoneBody(manifest: manifest), from: localDeviceId, to: device.id, with: signingPrivateKey)
      try await sendAndWaitForAck(.bundleDone(done), bundleId: manifest.bundleId, chunkIndex: BluetoothTransportAck.doneIndex)
      onStateQueue {
        pendingAckExpectations = pendingAckExpectations.filter { $0.value.bundleId != manifest.bundleId }
      }
    } catch {
      onStateQueue { clearActivePeerIfIdle() }
      throw error
    }
  }

  public func sendUnpairNotice(to device: PairedDevice, reason: String = "revoked") async throws {
    try start()
    try onStateQueue { try activatePeer(device) }
    let notice: BluetoothUnpairNotice
    do {
      notice = try BluetoothUnpairNotice(
        fromDeviceId: localDeviceId,
        toDeviceId: device.id,
        reason: reason
      ).signed(with: signingPrivateKeyProvider())
      try await send(.unpairNotice(notice))
      onStateQueue { clearActivePeerIfIdle() }
    } catch {
      onStateQueue { clearActivePeerIfIdle() }
      throw error
    }
  }

  public var maxBundleBytes: Int { configuration.maxBundleBytes }

  public func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL {
    try start()
    try onStateQueue {
      try activatePeer(device)
      pendingBundlePlan = plan
    }
    let completed = onStateQueue { () -> (URL, BundleManifest)? in
      guard let completedBundleURL, let completedBundleManifest else { return nil }
      return (completedBundleURL, completedBundleManifest)
    }
    if let (completedBundleURL, completedBundleManifest) = completed {
      do {
        try validate(completedBundleManifest, matches: plan, from: device)
        let publicKey = try P256.Signing.PublicKey(rawRepresentation: device.publicKey)
        try completedBundleManifest.validateSecurity(publicKey: publicKey)
      } catch {
        onStateQueue {
          self.completedBundleURL = nil
          self.completedBundleManifest = nil
          pendingBundlePlan = nil
          clearActivePeerIfIdle()
        }
        throw error
      }
      onStateQueue {
        self.completedBundleURL = nil
        self.completedBundleManifest = nil
        pendingBundlePlan = nil
        clearActivePeerIfIdle()
      }
      return completedBundleURL
    }
    return try await withCheckedThrowingContinuation { continuation in
      let waitId = UUID()
      onStateQueue {
        emitBundleProgress("requesting_peer_bundle")
        pendingBundleContinuation = continuation
        pendingBundleWaitId = waitId
      }
      Task {
        do {
          let request = try SyncBundleRequest.signed(plan, from: localDeviceId, to: device.id, with: signingPrivateKeyProvider())
          onStateQueue { pendingBundleRequest = request }
          try await send(.bundleRequest(request))
          // The bundle wait starts once the request is out, like the heads and ack waits: armed
          // before the send, a request that a busy device sent late timed out before it ran.
          onStateQueue {
            emitBundleProgress("sent_bundle_request_waiting_for_peer_bundle")
            scheduleBundleTimeout(waitId: waitId)
          }
        } catch {
          onStateQueue {
            if pendingBundleWaitId == waitId, pendingBundleContinuation != nil {
              pendingBundleContinuation = nil
              pendingBundleWaitId = nil
              pendingBundlePlan = nil
              clearActivePeerIfIdle()
              continuation.resume(throwing: error)
            }
          }
        }
      }
    }
  }

  private func send(_ envelope: BluetoothSyncEnvelope) async throws {
    if let outboundEnvelopeOverride {
      try await outboundEnvelopeOverride(envelope)
      return
    }
    let data = try codec.encode(envelope)
    let frames = try Self.makeTransportFrames(
      messageId: UUID().uuidString,
      envelopeData: data,
      maxFrameBytes: frameByteLimit()
    )
    for frame in frames {
      try await sendFrame(frame)
    }
  }

  private func sendAndWaitForAck(_ envelope: BluetoothSyncEnvelope, bundleId: String, chunkIndex: Int) async throws {
    let key = BluetoothTransportAck.key(bundleId: bundleId, chunkIndex: chunkIndex)
    try await withCheckedThrowingContinuation { continuation in
      onStateQueue {
        emitBundleProgress("sending_\(bundleProgressName(chunkIndex: chunkIndex))")
        pendingAckContinuations[key] = continuation
        pendingAckExpectations[key] = BluetoothAckExpectation(
          bundleId: bundleId,
          chunkIndex: chunkIndex,
          manifestDigest: manifestDigest(for: envelope, bundleId: bundleId),
          fromDeviceId: localDeviceId,
          toDeviceId: activePeer?.id ?? ""
        )
      }
      Task {
        do {
          try await send(envelope)
          onStateQueue {
            emitBundleProgress("sent_\(bundleProgressName(chunkIndex: chunkIndex))_waiting_for_ack")
            scheduleAckTimeout(key: key)
          }
        } catch {
          onStateQueue {
            guard let pendingContinuation = pendingAckContinuations.removeValue(forKey: key) else { return }
            pendingAckExpectations.removeValue(forKey: key)
            clearActivePeerIfIdle()
            pendingContinuation.resume(throwing: error)
          }
        }
      }
    }
  }

  private func sendAck(bundleId: String, chunkIndex: Int, repeatCount: Int = 1) {
    let ack: BluetoothBundleAck
    do {
      ack = try onStateQueue({ try makeAck(bundleId: bundleId, chunkIndex: chunkIndex) })
    } catch {
      failPendingReceives(error)
      return
    }
    sendAck(ack, chunkIndex: chunkIndex, repeatCount: repeatCount)
  }

  private func sendAck(_ ack: BluetoothBundleAck, chunkIndex: Int, repeatCount: Int = 1) {
    Task {
      for attempt in 0..<max(1, repeatCount) {
        if attempt > 0 {
          try? await Task.sleep(nanoseconds: 250_000_000) // best-effort: a cancelled wait ends the pause
        }
        do {
          try await send(.bundleAck(ack))
          onStateQueue {
            emitBundleProgress("sent_ack_for_\(bundleProgressName(chunkIndex: chunkIndex))")
          }
        } catch {
          failPendingReceives(error)
          return
        }
      }
    }
  }

  private func sendFrame(_ data: Data) async throws {
    try await waitForConnectionReadyIfNeeded()
    let route = Self.chooseOutboundRoute(
      preferred: onStateQueue { preferredOutboundRoute },
      canWrite: onStateQueue { connectedPeripheral.flatMap { _ in writableCharacteristic } != nil && writableNotificationsReady },
      canNotify: onStateQueue { connectedCentral.flatMap { _ in envelopeCharacteristic } != nil }
    )
    if route == .write,
       let (peripheral, characteristic) = onStateQueue({ connectedPeripheral.flatMap { peripheral in writableCharacteristic.map { (peripheral, $0) } } }) {
      try await withCheckedThrowingContinuation { continuation in
        onStateQueue {
          pendingWriteContinuation = continuation
          peripheral.writeValue(data, for: characteristic, type: .withResponse)
        }
      }
      return
    }
    if route == .notify,
       let (central, characteristic) = onStateQueue({ connectedCentral.flatMap { central in envelopeCharacteristic.map { (central, $0) } } }) {
      while onStateQueue({ peripheralManager?.updateValue(data, for: characteristic, onSubscribedCentrals: [central]) == false }) {
        try await waitForNotifyReady(timeoutSeconds: configuration.requestTimeoutSeconds)
      }
      return
    }
    throw SyncProtocolError.notConnected
  }

  static func chooseOutboundRoute(
    preferred: BluetoothSyncOutboundRoute?,
    canWrite: Bool,
    canNotify: Bool
  ) -> BluetoothSyncOutboundRoute? {
    switch preferred {
    case .write where canWrite:
      return .write
    case .notify where canNotify:
      return .notify
    default:
      if canWrite { return .write }
      if canNotify { return .notify }
      return nil
    }
  }

  private func hasWritableConnection() -> Bool {
    connectedPeripheral.flatMap { _ in writableCharacteristic } != nil && writableNotificationsReady
      || connectedCentral.flatMap { _ in envelopeCharacteristic } != nil
  }

  private func notifyConnectionReady() {
    guard hasWritableConnection() else { return }
    let continuations = connectionReadyContinuations
    connectionReadyContinuations.removeAll()
    for continuation in continuations {
      continuation.value.resume(returning: ())
    }
  }

  private func failConnectionReady(_ error: Error) {
    let continuations = connectionReadyContinuations
    connectionReadyContinuations.removeAll()
    for continuation in continuations {
      continuation.value.resume(throwing: error)
    }
    failPendingReceives(error)
  }

  private func waitForConnectionReadyIfNeeded() async throws {
    if onStateQueue({ hasWritableConnection() }) { return }
    try start()
    let waitId = UUID()
    try await withCheckedThrowingContinuation { continuation in
      onStateQueue {
        if hasWritableConnection() {
          continuation.resume(returning: ())
        } else {
          connectionReadyContinuations[waitId] = continuation
          afterTimeout(Self.connectionReadyTimeout) { [weak self] in
            guard let self,
                  let pending = self.connectionReadyContinuations.removeValue(forKey: waitId) else { return }
            let error = SyncProtocolError.notConnected
            self.clearCentralConnectionState(for: self.connectedPeripheral)
            self.eventSink?(.error, self.targetPeerDeviceId, error.localizedDescription)
            self.failPendingReceives(error)
            pending.resume(throwing: error)
          }
        }
      }
    }
    guard onStateQueue({ hasWritableConnection() }) else { throw SyncProtocolError.notConnected }
  }

  private func bundleFileSize(_ url: URL) throws -> Int {
    let values = try url.resourceValues(forKeys: [.fileSizeKey])
    if let fileSize = values.fileSize {
      return fileSize
    }
    let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
    if let number = attributes[.size] as? NSNumber {
      return number.intValue
    }
    return 0
  }

  private func handleIncoming(_ data: Data, route: BluetoothSyncOutboundRoute) {
    preferredOutboundRoute = route
    do {
      if let envelopeData = try Self.reassembleTransportFrame(data, pendingFrames: &pendingFrames) {
        handleIncomingEnvelopeData(envelopeData)
      }
    } catch {
      refuseIncoming(error, claimedSender: nil, fromActivePeer: false)
    }
  }

  func handleIncomingEnvelopeData(_ data: Data) {
    guard DispatchQueue.getSpecific(key: Self.stateQueueKey) != nil else {
      stateQueue.async { [weak self] in self?.handleIncomingEnvelopeData(data) }
      return
    }
    // Set once the envelope is verified as the active peer's (its id, signature and fresh nonce):
    // only a refusal after that may end the sync in progress (refuseIncoming).
    var fromActivePeer = false
    var claimedSender: String?
    do {
      let envelope = try codec.decode(data)
      switch envelope {
      case .heads(let summary), .hello(let summary):
        claimedSender = summary.deviceId
        if let continuation = pendingHeadsContinuation {
          guard let activePeer else { throw SyncProtocolError.invalidEnvelope }
          try authenticateIncomingHeads(summary, from: activePeer)
          fromActivePeer = true
          try validateIncomingHeadsShape(summary)
          continuation.resume(returning: summary)
          pendingHeadsContinuation = nil
          pendingHeadsWaitId = nil
          clearActivePeerIfIdle()
        } else {
          replyWithLocalHeadsIfPossible(to: summary)
        }
      case .bundleManifest(let manifest):
        claimedSender = manifest.fromDeviceId
        try authenticateIncomingManifest(manifest, from: activeOrRecentPassivePeer(claiming: manifest.fromDeviceId))
        fromActivePeer = true
        passivePeerContextWaitId = nil
        emitBundleProgress("received_bundle_manifest")
        try activateRecentPassiveContextIfNeeded(for: manifest)
        try checkIncomingManifest(manifest)
        if let pendingBundlePlan {
          try validate(manifest, matches: pendingBundlePlan)
        } else {
          // 32h, 32j, S39: the push of a history this device's user declined, including a head
          // that moved on past it and a manifest that names no roots, is refused here, before the
          // manifest is acked and so before any chunk is sent (the one push rule, shared with
          // LAN). The signed reason goes out first and only then does the receive end, since
          // ending it clears the route the reason goes back on.
          do {
            try SyncBundleRequests.checkPush(manifest, provider: bundleProvider)
          } catch let refusal as SyncBundleRequestRefusal {
            let signed = try SyncBundleRequests.refusal(refusal, answering: manifest, from: localDeviceId, with: signingPrivateKeyProvider())
            let sender = manifest.fromDeviceId
            emitBundleProgress("bundle_push_refused")
            Task<Void, Never> {
              _ = await SurfacedMobileFailure.optional("mobile.core_bluetooth_sync_transport.send", { try await send(.bundleRefusal(signed)) })
              refuseIncoming(refusal, claimedSender: sender, fromActivePeer: true)
            }
            return
          }
        }
        pendingManifest = manifest
        pendingChunks = [:]
        sendAck(bundleId: manifest.bundleId, chunkIndex: BluetoothTransportAck.manifestIndex)
      case .bundleChunk(let chunk):
        // Only the chunk the signed manifest names for its index is kept and acked; any other
        // (a forged one with this bundle's id included) is dropped and the transfer goes on.
        guard let manifest = pendingManifest else { throw SyncProtocolError.invalidEnvelope }
        try manifest.check(chunk)
        try faultInjector?.check(.receivedBundleChunk)
        pendingChunks[chunk.chunkIndex] = chunk
        emitBundleProgress("received_bundle_chunk_\(chunk.chunkIndex + 1)_of_\(chunk.totalChunks)")
        sendAck(bundleId: chunk.bundleId, chunkIndex: chunk.chunkIndex)
      case .bundleAck(let ack):
        claimedSender = ack.fromDeviceId
        if activePeer == nil {
          guard shouldIgnoreRedundantCompletedDoneAck(ack) else {
            throw SyncProtocolError.invalidEnvelope
          }
          return
        }
        do {
          try validateIncomingAck(ack)
          fromActivePeer = true
        } catch {
          guard shouldIgnoreRedundantCompletedDoneAck(ack) else {
            throw error
          }
          return
        }
        let key = BluetoothTransportAck.key(bundleId: ack.bundleId, chunkIndex: ack.chunkIndex)
        guard let expectation = pendingAckExpectations[key],
              expectation.matches(ack) else {
          guard shouldIgnoreRedundantCompletedDoneAck(ack) else {
            throw SyncProtocolError.invalidEnvelope
          }
          return
        }
        if let continuation = pendingAckContinuations.removeValue(forKey: key) {
          emitBundleProgress("acknowledged_\(bundleProgressName(chunkIndex: ack.chunkIndex))")
          pendingAckExpectations.removeValue(forKey: key)
          clearActivePeerIfIdle()
          continuation.resume(returning: ())
        }
      case .bundleRequest(let request):
        claimedSender = request.fromDeviceId
        // Verified as the peer's own before anything is served or the passive context changes.
        let context = try bundleRequestContext()
        let plan = try request.verifiedBody(from: context.peer, to: localDeviceId, nonceStore: nonceStore)
        passivePeerContextWaitId = nil
        replyWithBundleIfPossible(plan: plan, request: request, context: context)
      case .bundleRefusal(let refusal):
        claimedSender = refusal.fromDeviceId
        // The active peer's signed answer to the request in progress, or to the manifest this
        // device pushed (32h): the receive or the send ends with its reason (SyncCoordinator may
        // ask again, SY6).
        guard let peer = activePeer else { throw SyncProtocolError.invalidEnvelope }
        if let request = pendingBundleRequest, pendingBundleContinuation != nil, pendingManifest == nil {
          let refused = try SyncBundleRequests.refused(refusal, answering: request, from: peer, to: localDeviceId, nonceStore: nonceStore)
          fromActivePeer = true
          pendingBundleRequest = nil
          emitBundleProgress("bundle_request_refused")
          failPendingReceives(refused)
        } else if let pushed = outboundManifests.values.first(where: { $0.nonce == refusal.body.requestNonce }) {
          let refused = try SyncBundleRequests.refused(refusal, answering: pushed, from: peer, to: localDeviceId, nonceStore: nonceStore)
          fromActivePeer = true
          emitBundleProgress("bundle_push_refused_by_peer")
          failPendingReceives(refused)
        } else {
          throw SyncProtocolError.invalidEnvelope
        }
      case .syncResult(let result):
        claimedSender = result.fromDeviceId
        try authenticateIncomingSyncResult(result)
        fromActivePeer = true
        try checkIncomingSyncResult(result)
        if result.status == .error || result.status == .conflict {
          failPendingDoneAck(for: result)
          failPendingReceives(SyncProtocolError.remoteFailure(result, fallback: "Remote sync ended with status \(result.status.rawValue)."))
        } else if result.status == .complete {
          completePendingDoneAck(for: result)
        }
      case .syncEnded(let ended):
        handleIncomingSyncEnded(ended)
      case .unpairNotice(let notice):
        handleIncomingUnpairNotice(notice)
      case .bundleDone(let done):
        claimedSender = done.fromDeviceId
        let bundleId = done.body.bundleId
        guard let manifest = pendingManifest, manifest.bundleId == bundleId else {
          // A repeat of a done marker this device already took gets the same ack, and nothing else.
          if let completed = completedInboundDone(for: bundleId), done.body.manifestDigest == completed.ack.manifestDigest {
            try done.validateSignature(
              publicKey: P256.Signing.PublicKey(rawRepresentation: completed.peer.publicKey),
              from: completed.peer.id,
              to: localDeviceId
            )
            sendAck(completed.ack, chunkIndex: BluetoothTransportAck.doneIndex)
            return
          }
          throw SyncProtocolError.invalidEnvelope
        }
        // Signed by the active peer for this manifest: a forged or replayed one is dropped and the
        // transfer goes on.
        guard let peer = activePeer,
              try done.verifiedBody(from: peer, to: localDeviceId, nonceStore: nonceStore).ends(manifest) else {
          throw SyncProtocolError.invalidEnvelope
        }
        fromActivePeer = true
        // The peer's own done marker before every chunk it signed is in (each chunk is acked
        // before the next is sent): a bug on its side, and it never resends. No other chunk is taken
        // from now on, and the peer is told why (signed) instead of both waiting for the timeout:
        // the error goes out first and only then does the receive end, as a failed bundle write
        // does below, since ending it clears the route the error goes back on.
        guard pendingChunks.count == manifest.chunkCount else {
          let early = SyncProtocolError.insecureManifest("the other device ended its changes after \(pendingChunks.count) of their \(manifest.chunkCount) parts")
          pendingManifest = nil
          pendingChunks = [:]
          let sender = done.fromDeviceId
          Task<Void, Never> {
            _ = await SurfacedMobileFailure.optional("mobile.core_bluetooth_sync_transport.send_remote_error", { try await sendRemoteError(early, manifest: manifest) })
            refuseIncoming(early, claimedSender: sender, fromActivePeer: true)
          }
          return
        }
        emitBundleProgress("received_bundle_done")
        let pairedPublicKey = peer.publicKey
        guard let peerAgreementPublicKeyData = peer.keyAgreementPublicKey else {
          throw SyncProtocolError.invalidEnvelope
        }
        Task<Void, Never> {
          do {
            let url = try await bundleStore.write(
              manifest: manifest,
              chunks: Array(pendingChunks.values),
              pairedPublicKey: pairedPublicKey
            )
            let plaintextURL = try decryptReceivedBundle(at: url, manifest: manifest, peerAgreementPublicKeyData: peerAgreementPublicKeyData)
            if let continuation = onStateQueue({ pendingBundleContinuation }) {
              let doneAck = try onStateQueue { try makeAck(bundleId: bundleId, chunkIndex: BluetoothTransportAck.doneIndex) }
              rememberCompletedInboundDone(doneAck, peer: peer)
              sendAck(doneAck, chunkIndex: BluetoothTransportAck.doneIndex)
              onStateQueue {
                pendingBundleContinuation = nil
                pendingBundleWaitId = nil
                pendingBundlePlan = nil
                pendingManifest = nil
                pendingChunks = [:]
                activePeerHeads = nil
                clearActivePeerIfIdle()
                continuation.resume(returning: plaintextURL)
              }
              return
            }
            if let passiveBundleHandler {
              onStateQueue {
                emitBundleProgress("applying_received_bundle")
              }
              state.withLockUnchecked { $0.peerActivity.beginPassiveApply() }
              let result: SyncResult
              do {
                result = try await passiveBundleHandler(plaintextURL, manifest, peer)
              } catch {
                state.withLockUnchecked { $0.peerActivity.endPassiveApply() }
                sendDueSyncEndedNotices()
                throw error
              }
              state.withLockUnchecked { $0.peerActivity.endPassiveApply() }
              if result.errorClass == .transient, result.peerDrivesSync != true { refused(peer) } else { sendDueSyncEndedNotices() }
              onStateQueue {
                emitBundleProgress("sending_sync_result_\(result.status.rawValue)")
              }
              try await sendSyncResultWithRetry(
                onStateQueue { try signSyncResult(result.withBundleContext(manifest: manifest)) },
                timeoutSeconds: configuration.requestTimeoutSeconds * 6
              )
              let doneAck = try onStateQueue { try makeAck(bundleId: bundleId, chunkIndex: BluetoothTransportAck.doneIndex) }
              rememberCompletedInboundDone(doneAck, peer: peer)
              guard result.status == .complete else {
                sendAck(doneAck, chunkIndex: BluetoothTransportAck.doneIndex)
                onStateQueue {
                  pendingManifest = nil
                  pendingChunks = [:]
                  activePeerHeads = nil
                  clearActivePeerIfIdle()
                }
                return
              }
              sendAck(doneAck, chunkIndex: BluetoothTransportAck.doneIndex, repeatCount: 3)
              onStateQueue {
                pendingManifest = nil
                pendingChunks = [:]
                activePeerHeads = nil
                clearActivePeerIfIdle()
              }
              return
            }
            let doneAck = try onStateQueue { try makeAck(bundleId: bundleId, chunkIndex: BluetoothTransportAck.doneIndex) }
            rememberCompletedInboundDone(doneAck, peer: peer)
            sendAck(doneAck, chunkIndex: BluetoothTransportAck.doneIndex)
            onStateQueue {
              completedBundleURL = plaintextURL
              completedBundleManifest = manifest
              pendingManifest = nil
              pendingChunks = [:]
              activePeerHeads = nil
              clearActivePeerIfIdle()
            }
          } catch {
            let failedManifest = onStateQueue { pendingManifest }
            _ = await SurfacedMobileFailure.optional("mobile.core_bluetooth_sync_transport.send_remote_error_2", { try await sendRemoteError(error, manifest: failedManifest) })
            failPendingReceives(error)
          }
        }
      default:
        break
      }
    } catch {
      refuseIncoming(error, claimedSender: claimedSender, fromActivePeer: fromActivePeer)
    }
  }

  /// A refused envelope ends the sync in progress only when the active peer verifiably sent it.
  /// Anything else (undecodable, unsigned, badly signed, replayed, another device's, or one no
  /// session has a place for) is dropped and reported, with no reply and no state change, so a
  /// nearby sender cannot end or alter a sync with a verified peer.
  private func refuseIncoming(_ error: Error, claimedSender: String?, fromActivePeer: Bool) {
    guard DispatchQueue.getSpecific(key: Self.stateQueueKey) != nil else {
      stateQueue.async { [weak self] in self?.refuseIncoming(error, claimedSender: claimedSender, fromActivePeer: fromActivePeer) }
      return
    }
    let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
    guard fromActivePeer else {
      Self.logger.exception("native.sync.envelope.refused", error)
      eventSink?(.envelopeRefused, claimedSender, message)
      return
    }
    Self.logger.exception("native.sync.envelope.ended_sync", error)
    eventSink?(.error, targetPeerDeviceId, message)
    failPendingReceives(error)
  }

  private func failPendingReceives(_ error: Error) {
    guard DispatchQueue.getSpecific(key: Self.stateQueueKey) != nil else {
      stateQueue.async { [weak self] in self?.failPendingReceives(error) }
      return
    }
    pendingHeadsContinuation?.resume(throwing: error)
    pendingHeadsContinuation = nil
    pendingHeadsWaitId = nil
    pendingBundleContinuation?.resume(throwing: error)
    pendingBundleContinuation = nil
    pendingBundleWaitId = nil
    pendingBundlePlan = nil
    pendingManifest = nil
    pendingChunks = [:]
    pendingFrames = [:]
    outboundManifests = [:]
    outboundManifestDigests = [:]
    completedInboundDones = [:]
    completedInboundDoneDates = [:]
    preferredOutboundRoute = nil
    notifyReadyContinuation?.resume(throwing: error)
    notifyReadyContinuation = nil
    notifyReadyWaitId = nil
    pendingWriteContinuation?.resume(throwing: error)
    pendingWriteContinuation = nil
    let continuations = pendingAckContinuations
    pendingAckContinuations.removeAll()
    pendingAckExpectations.removeAll()
    activePeer = nil
    activePeerHeads = nil
    recentPassivePeerContext = nil
    passivePeerContextWaitId = nil
    targetPeerDeviceId = nil
    activePeerReservedForLocalOperation = false
    for continuation in continuations.values {
      continuation.resume(throwing: error)
    }
  }

  private var hasActivePeerSession: Bool {
    hasInFlightPeerOperation
      || activePeerHeads != nil
  }

  private var hasInFlightPeerOperation: Bool {
    pendingHeadsContinuation != nil
      || pendingBundleContinuation != nil
      || !pendingAckContinuations.isEmpty
      || !outboundManifestDigests.isEmpty
      || pendingManifest != nil
      || pendingBundlePlan != nil
  }

  private func activatePeer(_ device: PairedDevice) throws {
    if activePeerReservedForLocalOperation || hasInFlightPeerOperation {
      throw SyncProtocolError.invalidEnvelope
    }
    if let current = activePeer, current.id != device.id {
      throw SyncProtocolError.invalidEnvelope
    }
    if let peripheral = connectedPeripheral,
       !peripheralMatchesDevice(peripheral, deviceId: device.id) {
      centralManager?.cancelPeripheralConnection(peripheral)
      connectedPeripheral = nil
      writableCharacteristic = nil
      writableNotificationsReady = false
      preferredOutboundRoute = nil
    }
    activePeer = device
    activePeerHeads = nil
    targetPeerDeviceId = device.id
    activePeerReservedForLocalOperation = true
    restartCentralScanIfPossible()
  }

  private func peripheralMatchesDevice(_ peripheral: CBPeripheral, deviceId: String) -> Bool {
    let tokens = syncDiscoveryTokensByPeripheral[peripheral.identifier] ?? []
    return tokens.contains(deviceId)
      || tokens.contains(Self.syncAdvertisementName(for: deviceId))
      || tokens.contains(Self.syncAdvertisementFingerprintToken(for: deviceId))
  }

  private func replyWithLocalHeadsIfPossible(to summary: SyncHeadSummary) {
    guard let headProvider else { return }
    Task<Void, Never> {
      var fromActivePeer = false
      do {
        let pairedPeer = try await pairedPeerProvider?(summary.deviceId)
        // Verified as the sender's own before they may touch the transport's peer state.
        try onStateQueue {
          let sender = activePeer?.id == summary.deviceId ? activePeer : pairedPeer
          guard let sender else { throw SyncProtocolError.invalidEnvelope }
          try authenticateIncomingHeads(summary, from: sender)
        }
        let peer = try onStateQueue { () throws -> PairedDevice in
          // A sync with another peer in flight, or one a local sync reserved, is not this one's.
          if let current = activePeer, hasInFlightPeerOperation || activePeerReservedForLocalOperation {
            guard current.id == summary.deviceId else { throw SyncProtocolError.invalidEnvelope }
            return current
          }
          if let current = activePeer, activePeerHeads != nil {
            guard current.id != summary.deviceId else { return current }
            activePeer = nil
            activePeerHeads = nil
            targetPeerDeviceId = nil
            passivePeerContextWaitId = nil
          }
          guard !hasInFlightPeerOperation, let pairedPeer else {
            throw SyncProtocolError.invalidEnvelope
          }
          activePeer = pairedPeer
          targetPeerDeviceId = pairedPeer.id
          activePeerHeads = summary
          schedulePassivePeerContextTimeout()
          return pairedPeer
        }
        fromActivePeer = true
        try onStateQueue {
          try validateIncomingHeadsShape(summary)
          rememberPassivePeerContext(peer: peer, heads: summary)
        }
        eventSink?(.peerConnected, peer.id, nil)
        try await passiveLocalChangePreflight?()
        let heads = try await SyncBundleRequests.servedHeads(from: headProvider, under: writeLock)
        try await send(.heads(signHeads(heads, to: peer)))
      } catch {
        guard fromActivePeer else {
          refuseIncoming(error, claimedSender: summary.deviceId, fromActivePeer: false)
          return
        }
        Self.logger.exception("native.sync.reply_heads.failed", error, .safe([
          "peerDeviceId": .string(summary.deviceId),
          "branchCount": .int(summary.heads.count),
        ]))
        _ = await SurfacedMobileFailure.optional("mobile.core_bluetooth_sync_transport.send_remote_error_3", { try await sendRemoteError(error) })
        failPendingReceives(error)
      }
    }
  }

  /// Serves `request`, which `requester`'s peer signed (verified by the caller). One this device
  /// does not serve by `SyncBundleRequests.check` gets its signed refusal and the context stays,
  /// so the peer may ask again; one it cannot serve at all is dropped (refuseIncoming). Only a
  /// failure while serving an accepted one ends the sync.
  private func replyWithBundleIfPossible(plan: SyncBundlePlan, request: SyncBundleRequest, context requester: RecentPassivePeerContext) {
    guard let bundleProvider else {
      refuseIncoming(SyncProtocolError.invalidEnvelope, claimedSender: requester.peer.id, fromActivePeer: false)
      return
    }
    Task<Void, Never> {
      let acceptedFlag = AsyncTurnLock.Flag()
      var accepted: Bool { acceptedFlag.isSet }
      do {
        try await passiveLocalChangePreflight?()
        // Read again after the preflight: still the context of the peer that signed the request.
        let context = try onStateQueue { try bundleRequestContext() }
        guard context.peer.id == requester.peer.id else { throw SyncProtocolError.invalidEnvelope }
        // This device's plan for the peer's heads is read under the write lock, as its heads are.
        try await SyncBundleRequests.check(plan, peerHeads: context.heads, provider: bundleProvider, under: writeLock)
        // The peer's SYNC_ENDED notice may be in flight: serve after it, never beside it.
        try await passiveSendTurn.run { [self] in
          try onStateQueue { try activateBundleRequestContext(context) }
          acceptedFlag.set()
          // Over the size cap, the first commit range that fits; the peer asks again for the rest (SY5).
          let served = try await SyncBundleRanges.servedBundle(plan, from: bundleProvider, maxBundleBytes: configuration.maxBundleBytes, peerHeads: context.heads)
          // The staged bundle is ours (SyncBundleProvider): drop it once served.
          defer { _ = SurfacedMobileFailure.optional("mobile.core_bluetooth_sync_transport.remove_item", absentIfMissing: true, { try FileManager.default.removeItem(at: served.url) })}
          try await sendBundle(served.url, plan: served.plan, to: context.peer)
          SyncBundleRequests.served(to: context.peer, branch: plan.branch, peerHeads: context.heads, by: bundleProvider)
          onStateQueue {
            activePeerHeads = nil
            clearActivePeerIfIdle()
          }
        }
      } catch let refusal as SyncBundleRequestRefusal {
        Self.logger.exception("native.sync.reply_bundle.refused", refusal, .safe(["reason": .string(refusal.reason.rawValue)]))
        do {
          try await send(.bundleRefusal(SyncBundleRequests.refusal(refusal, answering: request, from: localDeviceId, with: signingPrivateKeyProvider())))
          if refusal.reason == .staleHead { refused(requester.peer) }
        } catch {
          refuseIncoming(error, claimedSender: requester.peer.id, fromActivePeer: false)
        }
      } catch {
        guard accepted else {
          refuseIncoming(error, claimedSender: requester.peer.id, fromActivePeer: false)
          return
        }
        Self.logger.exception("native.sync.reply_bundle.failed", error, .safe([
          "branch": .string(plan.branch),
          "hasBaseCommit": .bool(plan.baseCommit != nil),
          "hasCommits": .bool(plan.hasCommits),
        ]))
        _ = await SurfacedMobileFailure.optional("mobile.core_bluetooth_sync_transport.send_remote_error_4", { try await sendRemoteError(error) })
        failPendingReceives(error)
      }
    }
  }

  /// A paired peer says its sync ended (`SyncPeerActivity`). Counted for it alone; it never takes
  /// the transport, and a notice that does not verify is dropped.
  private func handleIncomingSyncEnded(_ ended: SyncEnded) {
    Task {
      do {
        guard let peer = try await pairedPeerProvider?(ended.fromDeviceId) else { throw SyncProtocolError.invalidEnvelope }
        _ = try ended.verifiedBody(from: peer, to: localDeviceId, nonceStore: nonceStore)
        state.withLockUnchecked { $0.peerActivity.recordEnded(peer.id) }
      } catch {
        Self.logger.exception("native.sync.sync_ended.refused", error)
      }
    }
  }

  /// This device refused a request of `peer`: it owes `peer` a `SYNC_ENDED`.
  private func refused(_ peer: PairedDevice) {
    state.withLockUnchecked { $0.peerActivity.owe(peer) }
    sendDueSyncEndedNotices()
  }

  private func sendDueSyncEndedNotices() {
    let due = state.withLockUnchecked { $0.peerActivity.takeDue() }
    guard !due.isEmpty else { return }
    Task<Void, Never> {
      for owed in due {
        _ = await SurfacedMobileFailure.optional("mobile.core_bluetooth_sync_transport.send_sync_ended", { try await sendSyncEnded(owed) })
      }
    }
  }

  func sendSyncEnded(_ owed: SyncPeerActivity.OwedNotice) async throws {
    try start()
    try await passiveSendTurn.run { [self] in
      try onStateQueue { try activatePeer(owed.peer) }
      do {
        let ended = try SyncEnded.signed(SyncEndedBody(refusals: owed.refusals), from: localDeviceId, to: owed.peer.id, with: signingPrivateKeyProvider())
        try await send(.syncEnded(ended))
        onStateQueue { clearActivePeerIfIdle() }
      } catch {
        onStateQueue { clearActivePeerIfIdle() }
        throw error
      }
    }
  }

  public func waitForPeerSyncToEnd(_ device: PairedDevice) async throws {
    try await SyncPeerActivity.waitForEnd { state.withLockUnchecked { $0.peerActivity.hasEnded(device.id) } }
  }

  public func ownSyncStarted(with device: PairedDevice) {
    state.withLockUnchecked { $0.peerActivity.beginOwnSync(device.id) }
  }

  public func ownSyncEnded(with device: PairedDevice) {
    state.withLockUnchecked { _ = $0.peerActivity.endOwnSync(device.id) }
    sendDueSyncEndedNotices()
  }

  private func handleIncomingUnpairNotice(_ notice: BluetoothUnpairNotice) {
    Task {
      var fromActivePeer = false
      do {
        let pairedPeer = try await pairedPeerProvider?(notice.fromDeviceId)
        // Verified as the sender's own before it may take the transport, so a notice claiming
        // another device's id never touches the sync in progress (refuseIncoming).
        let sender = try onStateQueue { () throws -> PairedDevice in
          guard let sender = activePeer?.id == notice.fromDeviceId ? activePeer : pairedPeer else {
            throw SyncProtocolError.invalidEnvelope
          }
          return sender
        }
        try validateIncomingUnpairNotice(notice, from: sender)
        let peer = try onStateQueue { () throws -> PairedDevice in
          if let current = activePeer {
            guard current.id == notice.fromDeviceId else { throw SyncProtocolError.invalidEnvelope }
            return current
          }
          guard !hasActivePeerSession else { throw SyncProtocolError.invalidEnvelope }
          activePeer = sender
          return sender
        }
        fromActivePeer = true
        try await unpairNoticeHandler?(notice, peer)
        onStateQueue { clearActivePeerIfIdle() }
      } catch {
        Self.logger.exception("native.sync.unpair_notice.refused", error)
        eventSink?(.unpairNoticeRefused, notice.fromDeviceId, (error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
        refuseIncoming(error, claimedSender: notice.fromDeviceId, fromActivePeer: fromActivePeer)
      }
    }
  }

  private func sendRemoteError(_ error: Error, manifest: BundleManifest? = nil) async throws {
    let result = try onStateQueue {
      var result = SyncResult(
        status: .error,
        message: (error as? LocalizedError)?.errorDescription ?? String(describing: error)
      )
      if let manifest {
        result = result.withBundleContext(manifest: manifest)
      }
      return try signSyncResult(result)
    }
    try await send(.syncResult(result))
  }

  private func sendSyncResultWithRetry(_ result: SyncResult, timeoutSeconds: TimeInterval? = nil) async throws {
    let deadline = Date().addingTimeInterval(max(0.2, timeoutSeconds ?? 0.6))
    var lastError: Error?
    repeat {
      do {
        try await send(.syncResult(result))
        return
      } catch {
        lastError = error
        try? await Task.sleep(nanoseconds: 250_000_000) // best-effort: a cancelled wait ends the pause
      }
    } while Date() < deadline
    throw lastError ?? SyncProtocolError.notConnected
  }

  private func frameByteLimit() -> Int {
    onStateQueue {
      let transportLimit: Int
      if let peripheral = connectedPeripheral {
        transportLimit = peripheral.maximumWriteValueLength(for: .withResponse)
      } else if let central = connectedCentral {
        transportLimit = central.maximumUpdateValueLength
      } else {
        transportLimit = 180
      }
      return max(64, min(180, transportLimit))
    }
  }

  private func waitForNotifyReady(timeoutSeconds: TimeInterval) async throws {
    let waitId = UUID()
    try await withCheckedThrowingContinuation { continuation in
      onStateQueue {
        notifyReadyContinuation?.resume(throwing: SyncProtocolError.timedOut)
        notifyReadyContinuation = continuation
        notifyReadyWaitId = waitId
        afterTimeout(max(0.2, timeoutSeconds)) { [weak self] in
          guard let self,
                self.notifyReadyWaitId == waitId,
                let continuation = self.notifyReadyContinuation else { return }
          self.notifyReadyContinuation = nil
          self.notifyReadyWaitId = nil
          continuation.resume(throwing: SyncProtocolError.timedOut)
        }
      }
    }
  }

  /// Runs `work` on the state queue `seconds` from now, by the injected scheduler when there is one.
  private func afterTimeout(_ seconds: TimeInterval, _ work: @escaping @Sendable () -> Void) {
    guard let timeoutScheduler else {
      stateQueue.asyncAfter(deadline: .now() + seconds, execute: work)
      return
    }
    let queue = stateQueue
    timeoutScheduler(seconds) { queue.async(execute: work) }
  }

  private func scheduleAckTimeout(key: String) {
    let seconds = pendingAckExpectations[key]?.chunkIndex == BluetoothTransportAck.doneIndex
      ? configuration.requestTimeoutSeconds * 6
      : configuration.requestTimeoutSeconds
    afterTimeout(seconds) { [weak self] in
      guard let self, let continuation = self.pendingAckContinuations.removeValue(forKey: key) else { return }
      if let expectation = self.pendingAckExpectations[key] {
        self.emitBundleProgress("timed_out_waiting_for_\(self.bundleProgressName(chunkIndex: expectation.chunkIndex))_ack")
      }
      self.pendingAckExpectations.removeValue(forKey: key)
      self.clearActivePeerIfIdle()
      continuation.resume(throwing: SyncProtocolError.timedOut)
    }
  }

  private func scheduleHeadsTimeout(waitId: UUID) {
    let seconds = configuration.requestTimeoutSeconds
    afterTimeout(seconds) { [weak self] in
      guard let self,
            self.pendingHeadsWaitId == waitId,
            let continuation = self.pendingHeadsContinuation else { return }
      self.pendingHeadsContinuation = nil
      self.pendingHeadsWaitId = nil
      self.clearActivePeerIfIdle()
      continuation.resume(throwing: SyncProtocolError.timedOut)
    }
  }

  private func scheduleBundleTimeout(waitId: UUID) {
    let seconds = configuration.requestTimeoutSeconds
    afterTimeout(seconds) { [weak self] in
      guard let self,
            self.pendingBundleWaitId == waitId,
            let continuation = self.pendingBundleContinuation else { return }
      self.emitBundleProgress("timed_out_waiting_for_peer_bundle")
      self.pendingBundleContinuation = nil
      self.pendingBundleWaitId = nil
      self.pendingBundlePlan = nil
      self.pendingManifest = nil
      self.pendingChunks = [:]
      self.clearActivePeerIfIdle()
      continuation.resume(throwing: SyncProtocolError.bundleTimedOut)
    }
  }

  private func schedulePassivePeerContextTimeout() {
    let waitId = UUID()
    passivePeerContextWaitId = waitId
    afterTimeout(configuration.requestTimeoutSeconds) { [weak self] in
      guard let self,
            self.passivePeerContextWaitId == waitId,
            self.pendingManifest == nil,
            self.pendingBundlePlan == nil,
            self.pendingBundleContinuation == nil,
            self.pendingAckContinuations.isEmpty else { return }
      self.activePeerHeads = nil
      self.passivePeerContextWaitId = nil
      self.clearActivePeerIfIdle()
    }
  }

  private func rememberPassivePeerContext(peer: PairedDevice, heads: SyncHeadSummary) {
    recentPassivePeerContext = RecentPassivePeerContext(peer: peer, heads: heads, createdAt: Date())
  }

  private func pruneRecentPassivePeerContext(now: Date = Date()) {
    guard let recentPassivePeerContext else { return }
    let lifetime = min(
      BluetoothSyncSecurityPolicy.messageLifetimeSeconds,
      max(configuration.requestTimeoutSeconds * 3, 30)
    )
    if now.timeIntervalSince(recentPassivePeerContext.createdAt) > lifetime {
      self.recentPassivePeerContext = nil
    }
  }

  private func bundleRequestContext() throws -> RecentPassivePeerContext {
    pruneRecentPassivePeerContext()
    if let activePeer, let activePeerHeads {
      return RecentPassivePeerContext(peer: activePeer, heads: activePeerHeads, createdAt: Date())
    }
    guard !hasInFlightPeerOperation,
          let recentPassivePeerContext else {
      throw SyncProtocolError.invalidEnvelope
    }
    return recentPassivePeerContext
  }

  private func activateBundleRequestContext(_ context: RecentPassivePeerContext) throws {
    if let activePeer {
      guard activePeer.id == context.peer.id else { throw SyncProtocolError.invalidEnvelope }
    } else {
      activePeer = context.peer
      targetPeerDeviceId = context.peer.id
    }
    activePeerHeads = context.heads
    passivePeerContextWaitId = nil
  }

  private func activateRecentPassiveContextIfNeeded(for manifest: BundleManifest) throws {
    pruneRecentPassivePeerContext()
    if let activePeer {
      guard activePeer.id == manifest.fromDeviceId else { throw SyncProtocolError.invalidEnvelope }
      return
    }
    guard !hasInFlightPeerOperation,
          let recentPassivePeerContext,
          recentPassivePeerContext.peer.id == manifest.fromDeviceId else {
      return
    }
    activePeer = recentPassivePeerContext.peer
    activePeerHeads = recentPassivePeerContext.heads
    targetPeerDeviceId = recentPassivePeerContext.peer.id
  }

  /// The peer a manifest may come from: the active peer, or with none, the peer of the recent
  /// passive heads exchange it names. Nothing changes until the manifest is verified as its own.
  private func activeOrRecentPassivePeer(claiming deviceId: String) throws -> PairedDevice {
    pruneRecentPassivePeerContext()
    if let activePeer {
      guard activePeer.id == deviceId else { throw SyncProtocolError.invalidEnvelope }
      return activePeer
    }
    guard !hasInFlightPeerOperation,
          let recentPassivePeerContext,
          recentPassivePeerContext.peer.id == deviceId else {
      throw SyncProtocolError.invalidEnvelope
    }
    return recentPassivePeerContext.peer
  }

  private func authenticateIncomingManifest(_ manifest: BundleManifest, from peer: PairedDevice) throws {
    guard manifest.fromDeviceId == peer.id else { throw SyncProtocolError.invalidEnvelope }
    guard manifest.recipientKeyId == nil || manifest.recipientKeyId == localDeviceId else {
      throw SyncProtocolError.invalidEnvelope
    }
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: peer.publicKey)
    try manifest.validateSecurity(publicKey: publicKey)
    try recordFreshSyncNonce(manifest.nonce)
  }

  private func checkIncomingManifest(_ manifest: BundleManifest) throws {
    guard manifest.repoId == localRepoId else { throw SyncProtocolError.repositoryMismatch }
    guard manifest.byteLength <= configuration.maxBundleBytes else {
      throw SyncProtocolError.insecureManifest("bundle exceeds configured size limit")
    }
    guard manifest.chunkCount <= max(1, Int(ceil(Double(configuration.maxBundleBytes) / Double(configuration.chunkSize)))) else {
      throw SyncProtocolError.insecureManifest("bundle chunk count exceeds configured size limit")
    }
  }

  private func authenticateIncomingHeads(_ summary: SyncHeadSummary, from peer: PairedDevice) throws {
    guard summary.deviceId == peer.id else {
      throw SyncProtocolError.insecureManifest("selected peer identity mismatch; expected \(peer.id), received \(summary.deviceId)")
    }
    guard summary.recipientKeyId == nil || summary.recipientKeyId == localDeviceId else {
      throw SyncProtocolError.invalidEnvelope
    }
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: peer.publicKey)
    try summary.validateSignature(publicKey: publicKey)
    try recordFreshSyncNonce(summary.nonce)
  }

  private func validateIncomingAck(_ ack: BluetoothBundleAck) throws {
    guard let activePeer else { throw SyncProtocolError.invalidEnvelope }
    guard ack.fromDeviceId == activePeer.id, ack.toDeviceId == localDeviceId else {
      throw SyncProtocolError.invalidEnvelope
    }
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: activePeer.publicKey)
    try ack.validateSignature(publicKey: publicKey)
    try recordFreshSyncNonce(ack.nonce)
  }

  private func authenticateIncomingSyncResult(_ result: SyncResult) throws {
    guard let activePeer else { throw SyncProtocolError.invalidEnvelope }
    guard result.fromDeviceId == activePeer.id, result.toDeviceId == localDeviceId else {
      throw SyncProtocolError.invalidEnvelope
    }
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: activePeer.publicKey)
    try result.validateSignature(publicKey: publicKey)
    try recordFreshSyncNonce(result.nonce)
  }

  private func checkIncomingSyncResult(_ result: SyncResult) throws {
    guard let bundleId = result.bundleId else { return }
    guard let manifest = outboundManifests[bundleId] else {
      throw SyncProtocolError.invalidEnvelope
    }
    try result.validateBundleContext(manifest: manifest)
  }

  private func completePendingDoneAck(for result: SyncResult) {
    guard let bundleId = result.bundleId else { return }
    let key = BluetoothTransportAck.key(bundleId: bundleId, chunkIndex: BluetoothTransportAck.doneIndex)
    guard let continuation = pendingAckContinuations.removeValue(forKey: key) else { return }
    emitBundleProgress("received_sync_result_\(result.status.rawValue)")
    pendingAckExpectations.removeValue(forKey: key)
    if let manifestDigest = result.manifestDigest {
      completedOutboundBundleDigests[bundleId] = manifestDigest
      completedOutboundBundleDates[bundleId] = Date()
      pruneCompletedOutboundBundles()
    }
    clearActivePeerIfIdle()
    continuation.resume(returning: ())
  }

  private func shouldIgnoreRedundantCompletedDoneAck(_ ack: BluetoothBundleAck) -> Bool {
    pruneCompletedOutboundBundles()
    guard ack.chunkIndex == BluetoothTransportAck.doneIndex,
          completedOutboundBundleDigests[ack.bundleId] == ack.manifestDigest else {
      return false
    }
    return true
  }

  private func pruneCompletedOutboundBundles(now: Date = Date()) {
    let minimumDate = now.addingTimeInterval(-(BluetoothSyncSecurityPolicy.messageLifetimeSeconds * 2))
    completedOutboundBundleDates = completedOutboundBundleDates.filter { $0.value >= minimumDate }
    completedOutboundBundleDigests = completedOutboundBundleDigests.filter { completedOutboundBundleDates[$0.key] != nil }
  }

  private func completedInboundDone(for bundleId: String) -> CompletedInboundDone? {
    pruneCompletedInboundDones()
    return completedInboundDones[bundleId]
  }

  private func rememberCompletedInboundDone(_ ack: BluetoothBundleAck, peer: PairedDevice) {
    onStateQueue {
      completedInboundDones[ack.bundleId] = CompletedInboundDone(ack: ack, peer: peer)
      completedInboundDoneDates[ack.bundleId] = Date()
      pruneCompletedInboundDones()
    }
  }

  private func pruneCompletedInboundDones(now: Date = Date()) {
    let minimumDate = now.addingTimeInterval(-(BluetoothSyncSecurityPolicy.messageLifetimeSeconds * 2))
    completedInboundDoneDates = completedInboundDoneDates.filter { $0.value >= minimumDate }
    completedInboundDones = completedInboundDones.filter { completedInboundDoneDates[$0.key] != nil }
  }

  private func failPendingDoneAck(for result: SyncResult) {
    guard let bundleId = result.bundleId else { return }
    let key = BluetoothTransportAck.key(bundleId: bundleId, chunkIndex: BluetoothTransportAck.doneIndex)
    guard let continuation = pendingAckContinuations.removeValue(forKey: key) else { return }
    emitBundleProgress("received_sync_result_\(result.status.rawValue)")
    pendingAckExpectations.removeValue(forKey: key)
    clearActivePeerIfIdle()
    continuation.resume(throwing: SyncProtocolError.remoteFailure(result, fallback: "Remote sync ended with status \(result.status.rawValue)."))
  }

  private func validateIncomingHeadsShape(_ summary: SyncHeadSummary) throws {
    guard summary.repoId == localRepoId else { throw SyncProtocolError.repositoryMismatch }
  }

  private func recordFreshSyncNonce(_ nonce: Data) throws {
    try nonceStore.record(nonce)
  }

  private func validateIncomingUnpairNotice(_ notice: BluetoothUnpairNotice, from peer: PairedDevice) throws {
    guard notice.fromDeviceId == peer.id,
          notice.toDeviceId == localDeviceId else {
      throw SyncProtocolError.invalidEnvelope
    }
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: peer.publicKey)
    try notice.validateSignature(publicKey: publicKey)
    try onStateQueue { try recordFreshSyncNonce(notice.nonce) }
  }

  private func signHeads(_ heads: SyncHeadSummary, to device: PairedDevice) throws -> SyncHeadSummary {
    guard heads.repoId == localRepoId, heads.deviceId == localDeviceId else {
      throw SyncProtocolError.invalidEnvelope
    }
    return try heads.signed(with: signingPrivateKeyProvider(), recipientKeyId: device.id)
  }

  private func validate(_ manifest: BundleManifest, matches plan: SyncBundlePlan) throws {
    // The requested head, or one range of a split from the same base (SY5).
    guard plan.isAnswered(byBranch: manifest.branch, baseCommit: manifest.baseCommit, headCommit: manifest.headCommit) else {
      throw SyncProtocolError.invalidEnvelope
    }
  }

  private func validate(_ manifest: BundleManifest, matches plan: SyncBundlePlan, from device: PairedDevice) throws {
    try validate(manifest, matches: plan)
    guard manifest.repoId == localRepoId else { throw SyncProtocolError.repositoryMismatch }
    guard manifest.fromDeviceId == device.id,
          manifest.recipientKeyId == nil || manifest.recipientKeyId == localDeviceId else {
      throw SyncProtocolError.invalidEnvelope
    }
  }

  private func onStateQueue<T>(_ work: () throws -> T) rethrows -> T {
    if DispatchQueue.getSpecific(key: Self.stateQueueKey) != nil {
      return try work()
    }
    return try stateQueue.sync(execute: work)
  }

  private func bundleProgressName(chunkIndex: Int) -> String {
    if chunkIndex == BluetoothTransportAck.manifestIndex {
      return "bundle_manifest"
    }
    if chunkIndex == BluetoothTransportAck.doneIndex {
      return "bundle_done"
    }
    return "bundle_chunk_\(chunkIndex + 1)"
  }

  private func emitBundleProgress(_ status: String) {
    eventSink?(.progress, targetPeerDeviceId ?? activePeer?.id, status)
  }

  private func clearActivePeerIfIdle() {
    if !hasActivePeerSession {
      activePeer = nil
      activePeerHeads = nil
      preferredOutboundRoute = nil
      targetPeerDeviceId = nil
      activePeerReservedForLocalOperation = false
    }
  }

  public static func syncAdvertisementName(for deviceId: String) -> String {
    let digest = SHA256.hash(data: Data(deviceId.utf8)).map { String(format: "%02x", $0) }.joined()
    return "Ptn:\(digest.prefix(16))"
  }

  public static func syncAdvertisementFingerprint(for deviceId: String) -> Data {
    Data(SHA256.hash(data: Data(deviceId.utf8)).prefix(16))
  }

  public static func syncAdvertisementFingerprintToken(for deviceId: String) -> String {
    hexToken(syncAdvertisementFingerprint(for: deviceId))
  }

  public static func syncDiscoveryTokens(targetPeerDeviceId: String?, advertisedName: String?, advertisedServiceData: Data?) -> [String] {
    let serviceDataToken = advertisedServiceData.map { hexToken($0) }
    var tokens: [String] = []
    func append(_ token: String?) {
      guard let token, !token.isEmpty, !tokens.contains(token) else { return }
      tokens.append(token)
    }
    if let targetPeerDeviceId {
      let targetFingerprint = syncAdvertisementFingerprint(for: targetPeerDeviceId)
      if advertisedServiceData == targetFingerprint {
        append(serviceDataToken)
      }
      if advertisedName == syncAdvertisementName(for: targetPeerDeviceId) {
        append(advertisedName)
      }
    } else {
      append(serviceDataToken)
    }
    append(advertisedName)
    append(serviceDataToken)
    return tokens
  }

  public static func shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: String?, advertisedName: String?, advertisedServiceData: Data?) -> Bool {
    guard let targetPeerDeviceId else { return true }
    if advertisedServiceData == syncAdvertisementFingerprint(for: targetPeerDeviceId) {
      return true
    }
    if advertisedName == syncAdvertisementName(for: targetPeerDeviceId) {
      return true
    }
    return advertisedName == nil && advertisedServiceData == nil
  }

  private static func hexToken(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }

  private func manifestDigest(for envelope: BluetoothSyncEnvelope, bundleId: String) -> String {
    switch envelope {
    case .bundleManifest(let manifest):
      return manifest.ackDigest
    case .bundleChunk, .bundleDone:
      return outboundManifestDigests[bundleId] ?? pendingAckExpectations
        .values
        .first { $0.bundleId == bundleId && !$0.manifestDigest.isEmpty }?
        .manifestDigest ?? pendingManifest?.ackDigest ?? ""
    default:
      return ""
    }
  }

  private func makeAck(bundleId: String, chunkIndex: Int) throws -> BluetoothBundleAck {
    guard let manifest = pendingManifest, manifest.bundleId == bundleId, let activePeer else {
      throw SyncProtocolError.invalidEnvelope
    }
    return try BluetoothBundleAck(
      bundleId: bundleId,
      chunkIndex: chunkIndex,
      manifestDigest: manifest.ackDigest,
      fromDeviceId: localDeviceId,
      toDeviceId: activePeer.id
    ).signed(with: signingPrivateKeyProvider())
  }

  private func signSyncResult(_ result: SyncResult) throws -> SyncResult {
    guard let activePeer else { throw SyncProtocolError.invalidEnvelope }
    return try result.signed(with: signingPrivateKeyProvider(), fromDeviceId: localDeviceId, toDeviceId: activePeer.id)
  }

  private func encryptBundleBytes(
    _ plaintext: Data,
    agreementPrivateKey: P256.KeyAgreement.PrivateKey,
    peerAgreementPublicKeyData: Data,
    fromDeviceId: String,
    toDeviceId: String,
    plan: SyncBundlePlan
  ) throws -> EncryptedBundlePayload {
    let key = try bundleSymmetricKey(
      agreementPrivateKey: agreementPrivateKey,
      peerAgreementPublicKeyData: peerAgreementPublicKeyData,
      fromDeviceId: fromDeviceId,
      toDeviceId: toDeviceId,
      plan: plan
    )
    return try BluetoothBundleCryptor.seal(plaintext, using: key)
  }

  private func decryptReceivedBundle(at url: URL, manifest: BundleManifest, peerAgreementPublicKeyData: Data) throws -> URL {
    let plan = SyncBundlePlan(branch: manifest.branch, baseCommit: manifest.baseCommit, headCommit: manifest.headCommit, commits: [manifest.headCommit])
    let key = try bundleSymmetricKey(
      agreementPrivateKey: keyAgreementPrivateKeyProvider(),
      peerAgreementPublicKeyData: peerAgreementPublicKeyData,
      fromDeviceId: manifest.fromDeviceId,
      toDeviceId: localDeviceId,
      plan: plan
    )
    let ciphertext = try Data(contentsOf: url, options: [.mappedIfSafe])
    let plaintext = try BluetoothBundleCryptor.open(
      EncryptedBundlePayload(algorithm: manifest.encryptionAlgorithm, nonce: manifest.nonce, ciphertext: ciphertext),
      using: key
    )
    try VaultFileAccess.replace(plaintext, at: url)
    return url
  }

  private func bundleSymmetricKey(
    agreementPrivateKey: P256.KeyAgreement.PrivateKey,
    peerAgreementPublicKeyData: Data,
    fromDeviceId: String,
    toDeviceId: String,
    plan: SyncBundlePlan
  ) throws -> SymmetricKey {
    let peerPublicKey = try P256.KeyAgreement.PublicKey(rawRepresentation: peerAgreementPublicKeyData)
    let secret = try agreementPrivateKey.sharedSecretFromKeyAgreement(with: peerPublicKey)
    let sharedInfo = [
      "poutine.bluetooth.bundle.v1",
      localRepoId,
      fromDeviceId,
      toDeviceId,
      plan.branch,
      plan.baseCommit ?? "",
      plan.headCommit,
    ].joined(separator: "\n")
    return secret.hkdfDerivedSymmetricKey(
      using: SHA256.self,
      salt: Data("poutine.bluetooth.bundle".utf8),
      sharedInfo: Data(sharedInfo.utf8),
      outputByteCount: 32
    )
  }

  static func makeTransportFrames(messageId: String, envelopeData: Data, maxFrameBytes: Int) throws -> [Data] {
    let encoder = JSONEncoder()
    if envelopeData.count <= maxFrameBytes {
      return [envelopeData]
    }
    var payloadLimit = max(16, min(128, maxFrameBytes - 180))
    while payloadLimit >= 16 {
      let totalFrames = max(1, Int(ceil(Double(envelopeData.count) / Double(payloadLimit))))
      let frames = try (0..<totalFrames).map { index in
        let start = index * payloadLimit
        let end = min(envelopeData.count, start + payloadLimit)
        let payload = Data(envelopeData.dropFirst(start).prefix(end - start))
        return try encoder.encode(BluetoothTransportFrame(
          messageId: messageId,
          frameIndex: index,
          totalFrames: totalFrames,
          payload: payload
        ))
      }
      if frames.allSatisfy({ $0.count <= maxFrameBytes }) {
        return frames
      }
      payloadLimit -= 8
    }
    throw SyncProtocolError.insecureManifest("Bluetooth sync frame exceeds the writable BLE frame size.")
  }

  static func reassembleTransportFrame(_ data: Data, pendingFrames: inout [String: BluetoothTransportFrameBuffer]) throws -> Data? {
    let decoder = JSONDecoder()
    if let frame = try? decoder.decode(BluetoothTransportFrame.self, from: data), frame.protocolName == BluetoothTransportFrame.protocolName { // best-effort: a packet that is not a transport frame is ignored
      guard frame.totalFrames > 0,
            frame.frameIndex >= 0,
            frame.frameIndex < frame.totalFrames,
            !frame.messageId.isEmpty else {
        throw SyncProtocolError.invalidEnvelope
      }
      pendingFrames.removeExpiredBuffers()
      guard pendingFrames.count < maxPendingFrameMessages || pendingFrames[frame.messageId] != nil else {
        throw SyncProtocolError.invalidEnvelope
      }
      var buffer = pendingFrames[frame.messageId] ?? BluetoothTransportFrameBuffer(totalFrames: frame.totalFrames)
      guard buffer.totalFrames == frame.totalFrames else { throw SyncProtocolError.invalidEnvelope }
      buffer.frames[frame.frameIndex] = frame.payload
      guard pendingFrames.pendingByteCount(excluding: frame.messageId) + buffer.byteCount <= maxPendingFrameBytes else {
        pendingFrames.removeValue(forKey: frame.messageId)
        throw SyncProtocolError.invalidEnvelope
      }
      if let reassembled = buffer.reassembledData() {
        pendingFrames.removeValue(forKey: frame.messageId)
        return reassembled
      }
      pendingFrames[frame.messageId] = buffer
      return nil
    }
    return data
  }
}

/// Runs async bodies one after another, in the order they ask.
final class AsyncTurnLock: Sendable {
  /// Set once from inside a turn, read after it.
  final class Flag: Sendable {
    private let value = OSAllocatedUnfairLock(initialState: false)
    func set() { value.withLock { $0 = true } }
    var isSet: Bool { value.withLock { $0 } }
  }

  private let tail = OSAllocatedUnfairLock<Task<Void, Never>?>(uncheckedState: nil)
  private let waitingCount = OSAllocatedUnfairLock(initialState: 0)

  /// Turns asked for and not yet started; a test waits on it to know a turn is queued.
  var waiting: Int { waitingCount.withLock { $0 } }

  func run<T: Sendable>(_ body: @escaping @Sendable () async throws -> T) async throws -> T {
    waitingCount.withLock { $0 += 1 }
    let turn: Task<T, Error> = tail.withLock { tail in
      let previous = tail
      let turn = Task<T, Error> {
        await previous?.value
        waitingCount.withLock { $0 -= 1 }
        return try await body()
      }
      tail = Task { _ = await turn.result }
      return turn
    }
    return try await turn.value
  }
}

struct BluetoothTransportFrame: Codable, Equatable {
  static let protocolName = "poutine.bluetooth.sync.frame.v1"
  var protocolName: String = Self.protocolName
  var messageId: String
  var frameIndex: Int
  var totalFrames: Int
  var payload: Data

  enum CodingKeys: String, CodingKey {
    case protocolName = "protocol"
    case messageId
    case frameIndex
    case totalFrames
    case payload
  }
}

enum BluetoothSyncOutboundRoute {
  case write
  case notify
}

/// A done marker this device took: the ack it sent and the peer that signed the marker.
private struct CompletedInboundDone {
  var ack: BluetoothBundleAck
  var peer: PairedDevice
}

private struct RecentPassivePeerContext {
  var peer: PairedDevice
  var heads: SyncHeadSummary
  var createdAt: Date
}

struct BluetoothTransportFrameBuffer {
  var totalFrames: Int
  var frames: [Int: Data] = [:]
  var createdAt: Date = Date()

  var byteCount: Int {
    frames.values.reduce(0) { $0 + $1.count }
  }

  func reassembledData() -> Data? {
    guard frames.count == totalFrames else { return nil }
    var data = Data()
    for index in 0..<totalFrames {
      guard let frame = frames[index] else { return nil }
      data.append(frame)
    }
    return data
  }
}

private struct BluetoothAckExpectation {
  var bundleId: String
  var chunkIndex: Int
  var manifestDigest: String
  var fromDeviceId: String
  var toDeviceId: String

  func matches(_ ack: BluetoothBundleAck) -> Bool {
    ack.bundleId == bundleId
      && ack.chunkIndex == chunkIndex
      && ack.manifestDigest == manifestDigest
      && ack.fromDeviceId == toDeviceId
      && ack.toDeviceId == fromDeviceId
  }
}

private extension Dictionary where Key == String, Value == BluetoothTransportFrameBuffer {
  mutating func removeExpiredBuffers(now: Date = Date()) {
    self = filter { now.timeIntervalSince($0.value.createdAt) <= CoreBluetoothSyncTransport.frameBufferTTL }
  }

  func pendingByteCount(excluding messageId: String) -> Int {
    reduce(0) { partial, element in
      element.key == messageId ? partial : partial + element.value.byteCount
    }
  }
}

private extension CoreBluetoothSyncTransport {
  func restartCentralScanIfPossible() {
    guard let centralManager, centralManager.state == .poweredOn else { return }
    guard connectedPeripheral == nil, !hasActivePeerSession else { return }
    centralManager.scanForPeripherals(withServices: [CBUUID(string: configuration.serviceUUID)])
  }

  func clearCentralConnectionState(for peripheral: CBPeripheral?) {
    if let peripheral {
      syncDiscoveryTokensByPeripheral.removeValue(forKey: peripheral.identifier)
      if connectedPeripheral?.identifier == peripheral.identifier {
        centralManager?.cancelPeripheralConnection(peripheral)
        connectedPeripheral = nil
      }
    } else if let connectedPeripheral {
      centralManager?.cancelPeripheralConnection(connectedPeripheral)
      syncDiscoveryTokensByPeripheral.removeValue(forKey: connectedPeripheral.identifier)
      self.connectedPeripheral = nil
    }
    writableCharacteristic = nil
    writableNotificationsReady = false
    preferredOutboundRoute = nil
  }

  func failCentralConnectionSetup(_ error: Error, peripheral: CBPeripheral?) {
    clearCentralConnectionState(for: peripheral)
    eventSink?(.error, targetPeerDeviceId, (error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
    failConnectionReady(error)
    restartCentralScanIfPossible()
  }

  func failConnectionIfNoWritableRoute(_ error: Error) {
    guard !hasWritableConnection() else {
      notifyConnectionReady()
      return
    }
    if activePeerHeads != nil { return }
    failConnectionReady(error)
  }

}

enum BluetoothTransportAck {
  static let manifestIndex = -1
  static let doneIndex = -2

  static func key(bundleId: String, chunkIndex: Int) -> String {
    "\(bundleId):\(chunkIndex)"
  }
}

extension CoreBluetoothSyncTransport: CBCentralManagerDelegate, CBPeripheralDelegate {
  public func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard central.state == .poweredOn else { return }
    restartCentralScanIfPossible()
  }

  public func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    let advertisedName = advertisementData[CBAdvertisementDataLocalNameKey] as? String
    let advertisedServiceData: Data?
    if let serviceData = advertisementData[CBAdvertisementDataServiceDataKey] as? [String: Data] {
      advertisedServiceData = serviceData[configuration.serviceUUID]
    } else if let serviceData = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data] {
      advertisedServiceData = serviceData[CBUUID(string: configuration.serviceUUID)]
    } else {
      advertisedServiceData = nil
    }
    if !Self.shouldConnectToDiscoveredSyncPeer(targetPeerDeviceId: targetPeerDeviceId, advertisedName: advertisedName, advertisedServiceData: advertisedServiceData) {
      return
    }
    let tokens = Self.syncDiscoveryTokens(targetPeerDeviceId: targetPeerDeviceId, advertisedName: advertisedName, advertisedServiceData: advertisedServiceData)
    syncDiscoveryTokensByPeripheral[peripheral.identifier] = tokens
    eventSink?(.peerFound, tokens.first, nil)
    guard targetPeerDeviceId != nil else {
      return
    }
    connectedPeripheral = peripheral
    writableNotificationsReady = false
    peripheral.delegate = self
    central.stopScan()
    central.connect(peripheral)
  }

  public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    peripheral.discoverServices([CBUUID(string: configuration.serviceUUID)])
  }

  public func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
    failCentralConnectionSetup(error ?? SyncProtocolError.notConnected, peripheral: peripheral)
  }

  public func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
    if connectedPeripheral?.identifier == peripheral.identifier {
      let peerId = targetPeerDeviceId
      connectedPeripheral = nil
      writableCharacteristic = nil
      writableNotificationsReady = false
      if !hasWritableConnection(), !hasActivePeerSession {
        eventSink?(.peerDisconnected, peerId, error?.localizedDescription)
      }
      failConnectionIfNoWritableRoute(error ?? SyncProtocolError.notConnected)
    }
    syncDiscoveryTokensByPeripheral.removeValue(forKey: peripheral.identifier)
    restartCentralScanIfPossible()
  }

  public func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    if let error {
      failCentralConnectionSetup(error, peripheral: peripheral)
      return
    }
    let services = peripheral.services ?? []
    guard !services.isEmpty else {
      failCentralConnectionSetup(SyncProtocolError.insecureManifest("selected peer did not expose the Bluetooth sync service"), peripheral: peripheral)
      return
    }
    services.forEach { service in
      peripheral.discoverCharacteristics([CBUUID(string: configuration.envelopeCharacteristicUUID)], for: service)
    }
  }

  public func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    if let error {
      failCentralConnectionSetup(error, peripheral: peripheral)
      return
    }
    writableCharacteristic = service.characteristics?.first { $0.uuid == CBUUID(string: configuration.envelopeCharacteristicUUID) }
    if let writableCharacteristic {
      peripheral.setNotifyValue(true, for: writableCharacteristic)
    } else {
      failCentralConnectionSetup(SyncProtocolError.insecureManifest("selected peer did not expose the Bluetooth sync envelope characteristic"), peripheral: peripheral)
    }
  }

  public func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
    guard characteristic.uuid == CBUUID(string: configuration.envelopeCharacteristicUUID) else { return }
    if let error {
      failCentralConnectionSetup(error, peripheral: peripheral)
      return
    }
    writableNotificationsReady = characteristic.isNotifying
    if characteristic.isNotifying {
      notifyConnectionReady()
      eventSink?(.peerConnected, syncDiscoveryTokensByPeripheral[peripheral.identifier]?.first ?? targetPeerDeviceId, nil)
    } else {
      failCentralConnectionSetup(SyncProtocolError.insecureManifest("selected peer did not enable Bluetooth sync notifications"), peripheral: peripheral)
    }
  }

  public func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard error == nil, let data = characteristic.value else { return }
    handleIncoming(data, route: .write)
  }

  public func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
    guard let continuation = pendingWriteContinuation else { return }
    pendingWriteContinuation = nil
    if let error {
      continuation.resume(throwing: error)
    } else {
      continuation.resume(returning: ())
    }
  }
}

extension CoreBluetoothSyncTransport: CBPeripheralManagerDelegate {
  public func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
    guard peripheral.state == .poweredOn else { return }
    let characteristic = CBMutableCharacteristic(
      type: CBUUID(string: configuration.envelopeCharacteristicUUID),
      properties: [.read, .write, .notify],
      value: nil,
      permissions: [.readable, .writeable]
    )
    envelopeCharacteristic = characteristic
    let service = CBMutableService(type: CBUUID(string: configuration.serviceUUID), primary: true)
    service.characteristics = [characteristic]
    peripheral.add(service)
    peripheral.startAdvertising([
      CBAdvertisementDataServiceUUIDsKey: [service.uuid],
      CBAdvertisementDataLocalNameKey: Self.syncAdvertisementName(for: localDeviceId),
      CBAdvertisementDataServiceDataKey: [service.uuid.uuidString: Self.syncAdvertisementFingerprint(for: localDeviceId)],
    ])
  }

  public func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic) {
    connectedCentral = central
    eventSink?(.peerConnected, activePeer?.id ?? targetPeerDeviceId, nil)
    notifyConnectionReady()
  }

  public func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic) {
    if connectedCentral?.identifier == central.identifier {
      let peerId = activePeer?.id ?? targetPeerDeviceId
      connectedCentral = nil
      if !hasWritableConnection(), !hasActivePeerSession {
        eventSink?(.peerDisconnected, peerId, nil)
      }
      failConnectionIfNoWritableRoute(SyncProtocolError.notConnected)
    }
  }

  public func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
    for request in requests {
      if let data = request.value {
        handleIncoming(data, route: .notify)
      }
      peripheral.respond(to: request, withResult: .success)
    }
  }

  public func peripheralManagerIsReady(toUpdateSubscribers peripheral: CBPeripheralManager) {
    let continuation = notifyReadyContinuation
    notifyReadyContinuation = nil
    notifyReadyWaitId = nil
    continuation?.resume(returning: ())
  }
}
#else
public struct CoreBluetoothSyncTransport: AlwaysUnavailableSyncTransport {
  public init(
    configuration: BluetoothSyncConfiguration = BluetoothSyncConfiguration(),
    bundleDirectory: URL,
    nonceStore: SyncNonceStore,
    localRepoId: String = "",
    localDeviceId: String = "",
    headProvider: SyncHeadProvider? = nil,
    bundleProvider: SyncBundleProvider? = nil,
    pairedPeerProvider: SyncPairedPeerProvider? = nil,
    passiveLocalChangePreflight: SyncPassiveLocalChangePreflight? = nil,
    writeLock: RepoWriteLocking,
    passiveBundleHandler: SyncPassiveBundleHandler? = nil,
    outboundEnvelopeOverride: (@Sendable (BluetoothSyncEnvelope) async throws -> Void)? = nil,
    signingPrivateKeyProvider: @escaping @Sendable () throws -> P256.Signing.PrivateKey = {
      throw SyncProtocolError.unavailable
    },
    keyAgreementPrivateKeyProvider: @escaping @Sendable () throws -> P256.KeyAgreement.PrivateKey = {
      throw SyncProtocolError.unavailable
    }
  ) {}
}
#endif
