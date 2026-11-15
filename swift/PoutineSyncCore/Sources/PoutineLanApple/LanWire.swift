import Foundation
import PoutineSyncCore

extension LanPeerConnection: SyncWireConnection {}

/// A `SyncWireConnection` that runs a sync over the connection manager's
/// persistent socket: `send` writes to the real socket, `next` drains the
/// dispatcher-fed frame channel. The dispatcher (not this) owns the real socket's
/// read loop, so the sync and the keepalive never read concurrently.
final class LeasedConnection: SyncWireConnection {
  private let underlying: LanPeerConnection
  private let channel: SyncFrameChannel

  init(underlying: LanPeerConnection, channel: SyncFrameChannel) {
    self.underlying = underlying
    self.channel = channel
  }

  func send(_ envelope: SyncEnvelope) async throws { try await underlying.send(envelope) }
  func next(timeout: TimeInterval) async throws -> SyncEnvelope { try await channel.next(timeout: timeout) }
}
