import Crypto
import Foundation
import PoutineSyncCore

/// A test device's identity: its id and keys. Shared by the LAN tests of both packages.
public protocol LanTestKeys: Sendable {
  var signing: P256.Signing.PrivateKey { get }
  var agreement: P256.KeyAgreement.PrivateKey { get }
  var id: String { get }
}

extension LanTestKeys {
  /// The trust record its peers hold for it, as pairing pins it (secret tag key included).
  public var paired: PairedDevice {
    PairedDevice(id: id, name: id, publicKey: signing.publicKey.rawRepresentation,
                 keyAgreementPublicKey: agreement.publicKey.rawRepresentation,
                 tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: agreement, generation: 0))
  }
}

/// A replay-nonce store of its own for one test transport (LanTcpSyncTransport requires one).
public func lanTestNonceStore() -> SyncNonceStore {
  SyncNonceStore(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("lan-nonces-\(UUID().uuidString).json"))
}

/// A device identity for LAN transport tests that need no repository.
public struct LanTestIdentity: LanTestKeys {
  public let id: String
  public let signing = P256.Signing.PrivateKey()
  public let agreement = P256.KeyAgreement.PrivateKey()
  public init(id: String) { self.id = id }
}

extension LanTestIdentity {
  /// Frame encryption for this identity that holds pairing keys for exactly `peers`.
  public func sessionSecurity(trusting peers: [LanTestIdentity]) -> LanFrameSessionSecurity {
    let paired = peers.map(\.paired)
    let agreement = agreement
    return .init(localAgreementPrivateKey: { agreement }, pairedPeers: { paired })
  }
}
