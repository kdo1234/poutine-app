import Crypto
import Foundation
import Synchronization

/// App-layer session encryption for the LAN transport (S6 — replaces the TLS
/// 1.3 external-PSK layer, which Network.framework never completes: NWError
/// -9816 on the server, and TLS 1.2 PSK only works with every peer's PSK
/// registered statically at listener creation).
///
/// Every sync frame is sealed with ChaChaPoly under a per-pair, PER-DIRECTION
/// key derived from the two devices' pairing key-agreement keys (P256 ECDH →
/// HKDF-SHA256, info `from>to`). Only the paired peer can derive it, so an
/// unpaired dialer cannot open a session, and an on-path observer sees neither
/// heads, manifests nor results (bundles were already sealed separately).
///
/// Sealed frame (inside the usual length prefix):
/// `magic "PSF2" | 12-byte random nonce | ciphertext+tag`
/// AAD = `magic | senderId | ">" | recipientId | u64 BE sequence`. No device id travels
/// in the clear (a stable id in every frame would let anyone sniffing connections track the
/// device): the dialer knows whom it dialed, and the listener finds the sender by which
/// paired peer's key opens the first frame. The per-connection, per-direction sequence must
/// advance by exactly one, so frames cannot be dropped, reordered or replayed within a
/// connection; replay across connections is rejected by the signed-envelope nonce store
/// above this layer.
///
/// Pairing frames stay cleartext: they precede any shared key and are already
/// sealed under the pairing-code-derived key (`BluetoothPairingEnvelope`).
public enum LanFrameSecurity {
  static let magic = Data("PSF2".utf8)
  static let salt = Data("poutine.lan.frame.v1".utf8)

  static func directionKey(
    localAgreementPrivateKey: P256.KeyAgreement.PrivateKey,
    peerAgreementPublicKey: Data,
    from: String,
    to: String
  ) throws -> SymmetricKey {
    let peer = try P256.KeyAgreement.PublicKey(rawRepresentation: peerAgreementPublicKey)
    let secret = try localAgreementPrivateKey.sharedSecretFromKeyAgreement(with: peer)
    return secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: salt, sharedInfo: Data("\(from)>\(to)".utf8), outputByteCount: 32)
  }

  /// Both direction keys for one pair (`local` sends with `send`, receives with `receive`).
  static func directionKeys(
    localAgreementPrivateKey: P256.KeyAgreement.PrivateKey, peerAgreementPublicKey: Data, local: String, peer: String
  ) throws -> (send: SymmetricKey, receive: SymmetricKey) {
    (try directionKey(localAgreementPrivateKey: localAgreementPrivateKey, peerAgreementPublicKey: peerAgreementPublicKey, from: local, to: peer),
     try directionKey(localAgreementPrivateKey: localAgreementPrivateKey, peerAgreementPublicKey: peerAgreementPublicKey, from: peer, to: local))
  }

  static func isSealed(_ payload: Data) -> Bool {
    payload.count > magic.count && payload.prefix(magic.count) == magic
  }

  /// Frames exchanged before a pairing key exists.
  static func isPairingFrame(_ envelope: SyncEnvelope) -> Bool {
    switch envelope {
    case .pairingOfferRequest, .pairingOffer, .pairingResponse, .pairingAcceptance, .pairingCompletion, .pairingRejection: return true
    default: return false
    }
  }
}

/// Ingredients for session encryption. When provided, every non-pairing frame is sealed
/// with ChaChaPoly under a per-pair, per-direction key from the pairing key-agreement keys,
/// so the whole LAN sync conversation is encrypted and an unpaired device cannot open a
/// session (the listener has no key for it and drops the connection).
public struct LanFrameSessionSecurity: Sendable {
  /// This device's key-agreement private key (the same one used for bundle ECDH).
  public let localAgreementPrivateKey: @Sendable () throws -> P256.KeyAgreement.PrivateKey
  /// Every active (paired, non-revoked) peer with its key-agreement public key: the dialer
  /// looks its peer up here, the listener tries each against an inbound session's first
  /// frame. Must be sync — the frame cipher binds on the connection queue — so back it with
  /// a synchronous keychain read.
  public let pairedPeers: @Sendable () -> [PairedDevice]
  public init(
    localAgreementPrivateKey: @escaping @Sendable () throws -> P256.KeyAgreement.PrivateKey,
    pairedPeers: @escaping @Sendable () -> [PairedDevice]
  ) {
    self.localAgreementPrivateKey = localAgreementPrivateKey
    self.pairedPeers = pairedPeers
  }
}

/// W1: every case is a refused frame or session, so its class is `security`.
public enum LanFrameSecurityError: Error, Equatable, LocalizedError, SyncErrorClassifying {
  case unknownPeer
  case malformedFrame
  case outOfSequence
  case cleartextRejected

  public var errorDescription: String? {
    switch self {
    case .unknownPeer: "Refused an encrypted LAN session: no paired device's key opens it."
    case .malformedFrame: "Refused a malformed or unauthentic encrypted LAN frame."
    case .outOfSequence: "Refused an out-of-sequence encrypted LAN frame."
    case .cleartextRejected: "Refused a cleartext LAN frame on an encrypted session."
    }
  }

  public var syncErrorClass: SyncErrorClass { .security }
}

/// Per-connection sealing state. The dialer knows its peer up front; the
/// listener binds the peer whose pairing key opens the first sealed frame (none
/// does for an unpaired sender). Keys and sequence counters live in `state`.
/// Pairing-key reads run outside that lock; the connection queue still orders a frame.
public final class LanFrameCipher: Sendable {
  private enum Mode: Sendable { case undecided, sealed }

  private struct State: Sendable {
    var peerId: String?
    var sendKey: SymmetricKey?
    var receiveKey: SymmetricKey?
    var sendSequence: UInt64 = 0
    var receiveSequence: UInt64 = 0
    /// Locked once the first sealed frame is seen. A cleartext sync frame is never
    /// accepted on either side (PROD-2: no downgrade for builds without frame encryption).
    var mode: Mode = .undecided
  }

  private let localDeviceId: String
  private let security: LanFrameSessionSecurity
  private let state = Mutex(State())

  public var peerId: String? { state.withLock { $0.peerId } }

  /// - Parameters:
  ///   - peerId: the dialed peer (outbound); nil for an inbound connection.
  public init(localDeviceId: String, security: LanFrameSessionSecurity, peerId: String?) {
    self.localDeviceId = localDeviceId
    self.security = security
    if let peerId { _ = SurfacedSyncFailure.optional("sync.lan_frame_security.init_6221", { try bind(peerId) })}
  }

  private func bind(_ peer: String) throws {
    guard let device = security.pairedPeers().first(where: { $0.id == peer }) else { throw LanFrameSecurityError.unknownPeer }
    install(try keys(for: device, local: try security.localAgreementPrivateKey()), peer: peer)
  }

  private func keys(for device: PairedDevice, local: P256.KeyAgreement.PrivateKey) throws -> (send: SymmetricKey, receive: SymmetricKey) {
    guard let peerKey = device.keyAgreementPublicKey, !peerKey.isEmpty else { throw LanFrameSecurityError.unknownPeer }
    return try LanFrameSecurity.directionKeys(localAgreementPrivateKey: local, peerAgreementPublicKey: peerKey, local: localDeviceId, peer: device.id)
  }

  private func install(_ keys: (send: SymmetricKey, receive: SymmetricKey), peer: String) {
    state.withLock { s in
      s.sendKey = keys.send
      s.receiveKey = keys.receive
      s.peerId = peer
    }
  }

  /// Listener: open the first sealed frame with each paired peer's receive key; the
  /// peer whose key opens it is the session's peer.
  private func bindOpeningFirstFrame(_ box: ChaChaPoly.SealedBox) throws -> Data {
    let sequence = state.withLock { $0.receiveSequence }
    let local = try security.localAgreementPrivateKey()
    for device in security.pairedPeers() where device.id != localDeviceId {
      guard let keys = SurfacedSyncFailure.optional("sync.lan_frame_security.bind_opening_first_frame_7474", { try keys(for: device, local: local) }),
            let plaintext = SurfacedSyncFailure.optional("sync.lan_frame_security.bind_opening_first_frame_7540", { try ChaChaPoly.open(box, using: keys.receive, authenticating: aad(from: device.id, to: localDeviceId, sequence: sequence)) })
      else { continue }
      install(keys, peer: device.id)
      return plaintext
    }
    throw LanFrameSecurityError.unknownPeer
  }

  private func aad(from: String, to: String, sequence: UInt64) -> Data {
    var data = LanFrameSecurity.magic
    data.append(Data("\(from)>\(to)".utf8))
    withUnsafeBytes(of: sequence.bigEndian) { data.append(contentsOf: $0) }
    return data
  }

  /// Encode an outbound payload (already JSON-encoded `envelope`).
  public func outbound(_ payload: Data, envelope: SyncEnvelope) throws -> Data {
    if LanFrameSecurity.isPairingFrame(envelope) { return payload }
    return try state.withLock { s in
      guard let sendKey = s.sendKey, let peerId = s.peerId else {
        // Listener replying before any sealed frame bound a peer: nothing to seal with.
        throw LanFrameSecurityError.cleartextRejected
      }
      s.mode = .sealed
      let sealed = try ChaChaPoly.seal(payload, using: sendKey, authenticating: aad(from: localDeviceId, to: peerId, sequence: s.sendSequence))
      s.sendSequence += 1
      return LanFrameSecurity.magic + sealed.combined
    }
  }

  /// Decode an inbound payload into the envelope's JSON bytes, enforcing the
  /// session mode. `decodeCleartext` parses a cleartext payload so pairing
  /// frames can be recognised.
  public func inbound(_ payload: Data, decodeCleartext: (Data) throws -> SyncEnvelope) throws -> SyncEnvelope {
    guard LanFrameSecurity.isSealed(payload) else {
      // Once any sealed frame has been sent or received, a cleartext pairing frame
      // is a downgrade: it can drop the sync connection or insert a pairing response
      // onto it. Pairing runs on a connection that has not sealed yet.
      if state.withLock({ $0.mode == .sealed }) { throw LanFrameSecurityError.cleartextRejected }
      let envelope = try decodeCleartext(payload)
      if LanFrameSecurity.isPairingFrame(envelope) { return envelope }
      throw LanFrameSecurityError.cleartextRejected
    }
    guard payload.count >= LanFrameSecurity.magic.count + 12 + 16,
          let box = SurfacedSyncFailure.optional("sync.lan_frame_security.inbound_9636", { try ChaChaPoly.SealedBox(combined: payload.dropFirst(LanFrameSecurity.magic.count)) }) else {
      throw LanFrameSecurityError.malformedFrame
    }
    let plaintext = try plaintextOfSealed(box)
    return try decodeCleartext(plaintext)
  }

  /// The opened frame, or the listener's first-frame bind when no peer is installed yet.
  private func plaintextOfSealed(_ box: ChaChaPoly.SealedBox) throws -> Data {
    let bound: Data? = try state.withLock { s in
      guard let peerId = s.peerId, let receiveKey = s.receiveKey else { return nil }
      let plaintext: Data
      do {
        plaintext = try ChaChaPoly.open(box, using: receiveKey, authenticating: aad(from: peerId, to: localDeviceId, sequence: s.receiveSequence))
      } catch {
        // Wrong key (another device), tampering, or a replayed/reordered frame (sequence in AAD).
        throw LanFrameSecurityError.malformedFrame
      }
      s.receiveSequence += 1
      s.mode = .sealed
      return plaintext
    }
    if let bound { return bound }
    let plaintext = try bindOpeningFirstFrame(box)
    state.withLock { s in
      s.receiveSequence += 1
      s.mode = .sealed
    }
    return plaintext
  }
}
