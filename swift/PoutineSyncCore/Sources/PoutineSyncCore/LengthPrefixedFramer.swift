import Foundation

/// Length-prefixed framing for the LAN/TCP sync transport.
///
/// Bluetooth LE has a tiny MTU (~180 bytes), so `CoreBluetoothSyncTransport`
/// splits each envelope into many small frames and reassembles them by message
/// id. TCP is a reliable byte stream, so framing reduces to the classic
/// **4-byte big-endian length prefix + payload**: one envelope == one frame.
///
/// `encode` produces a wire frame. `Decoder` accumulates inbound bytes from the
/// stream (which may split or coalesce frames arbitrarily) and yields complete
/// payloads as they arrive. A `maxFrameBytes` guard rejects a peer that
/// declares an implausibly large frame before we buffer it.
public enum LengthPrefixedFramer {
  public static let headerSize = 4

  /// Prefix `payload` with its 4-byte big-endian length.
  public static func encode(_ payload: Data) -> Data {
    let length = UInt32(payload.count)
    var frame = Data(capacity: headerSize + payload.count)
    frame.append(UInt8((length >> 24) & 0xFF))
    frame.append(UInt8((length >> 16) & 0xFF))
    frame.append(UInt8((length >> 8) & 0xFF))
    frame.append(UInt8(length & 0xFF))
    frame.append(payload)
    return frame
  }

  /// Stateful stream decoder. Hold one per connection; feed it the bytes from
  /// each `NWConnection` receive and drain the returned complete payloads.
  public struct Decoder {
    public let maxFrameBytes: Int
    private var buffer = Data()

    public init(maxFrameBytes: Int) {
      self.maxFrameBytes = max(1, maxFrameBytes)
    }

    /// Append inbound bytes; return every complete payload now available.
    /// Throws `SyncProtocolError.invalidEnvelope` if a peer declares a frame
    /// larger than `maxFrameBytes`.
    public mutating func append(_ data: Data) throws -> [Data] {
      if !data.isEmpty { buffer.append(data) }
      var payloads: [Data] = []
      while buffer.count >= Self.peekLength {
        let declared = readDeclaredLength()
        guard declared <= maxFrameBytes else {
          throw SyncProtocolError.invalidEnvelope
        }
        let total = Self.peekLength + declared
        guard buffer.count >= total else { break }
        let payload = buffer.subdata(in: Self.peekLength ..< total)
        payloads.append(payload)
        buffer.removeSubrange(0 ..< total)
      }
      return payloads
    }

    /// Pending buffered bytes not yet forming a complete frame (diagnostics).
    public var pendingByteCount: Int { buffer.count }

    private static let peekLength = LengthPrefixedFramer.headerSize

    private func readDeclaredLength() -> Int {
      let b0 = UInt32(buffer[buffer.startIndex])
      let b1 = UInt32(buffer[buffer.startIndex + 1])
      let b2 = UInt32(buffer[buffer.startIndex + 2])
      let b3 = UInt32(buffer[buffer.startIndex + 3])
      return Int((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)
    }
  }
}
