import Crypto
import Foundation

/// Session security for the LAN transport, pinned to the pairing.
///
/// History: this used a TLS 1.3 external PSK derived from the pairing ECDH, but
/// Network.framework never completes that handshake (server aborts with NWError
/// -9816), and its TLS 1.2 PSK suites only work when every peer's PSK is
/// registered statically at listener creation. S6 replaced it with app-layer
/// AEAD on every frame (`LanFrameSecurity`), keyed from the same pairing
/// key-agreement keys.
public enum LanSessionSecurity {
  /// Frame encryption for LAN sync sessions (listener, sync dials and the
  /// connection manager's persistent sockets). Shared so iOS and the Mac helper
  /// wire it identically.
  public static let frameEncryptionEnabled = true
  // Cleartext sync frames are refused on both ends (F2, PROD-2): a
  // listener drops a peer that opens with one, and dialers never downgrade.
}
