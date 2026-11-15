import Foundation
import os
import PoutineFileProtection

/// Streams a recording straight into the outbox as 16-bit PCM WAV. The data
/// is synced to disk about once a second and the header's sizes are patched
/// on flush/close, so a kill mid-recording leaves a file whose header
/// `repairHeader(at:)` fixes from the file size: nothing written before the
/// kill is lost.
public final class CaptureAudioSpool: Sendable {
  public static let headerSize: UInt64 = 44

  public let url: URL
  public let sampleRate: Double
  public let channels: Int
  /// Bytes of audio between disk syncs (~1 s).
  public let syncInterval: Int

  private struct State {
    var handle: FileHandle?
    var dataBytes: UInt64 = 0
    var unsyncedBytes = 0
  }

  private let state: OSAllocatedUnfairLock<State>

  public init(url: URL, sampleRate: Double, channels: Int, fileAttributes: [FileAttributeKey: Any]? = nil) throws {
    self.url = url
    self.sampleRate = sampleRate
    self.channels = max(1, channels)
    self.syncInterval = Int(sampleRate) * max(1, channels) * 2
    let header = Self.header(sampleRate: sampleRate, channels: self.channels, dataBytes: 0)
    guard VaultFileAccess.createFile(atPath: url.path, contents: header, attributes: fileAttributes) else {
      throw CaptureOutboxError.writeFailed(url.lastPathComponent)
    }
    let opened = try FileHandle(forUpdating: url)
    state = OSAllocatedUnfairLock(uncheckedState: State(handle: opened))
    _ = try opened.seekToEnd()
  }

  deinit {
    let handle = state.withLockUnchecked { s -> FileHandle? in
      defer { s.handle = nil }
      return s.handle
    }
    try? handle?.close() // best-effort: closing a finished handle never fails the caller
  }

  public var frameCount: Int {
    state.withLockUnchecked { Int($0.dataBytes) / (2 * channels) }
  }

  public var duration: TimeInterval {
    Double(frameCount) / sampleRate
  }

  public func append(samples: [Int16]) throws {
    var data = Data(capacity: samples.count * 2)
    for sample in samples {
      withUnsafeBytes(of: sample.littleEndian) { data.append(contentsOf: $0) }
    }
    try append(pcm16LE: data)
  }

  public func append(pcm16LE data: Data) throws {
    try state.withLockUnchecked { s in
      guard let handle = s.handle else { throw CaptureOutboxError.recordingClosed }
      try handle.write(contentsOf: data)
      s.dataBytes += UInt64(data.count)
      s.unsyncedBytes += data.count
      if s.unsyncedBytes >= syncInterval {
        try flushLocked(&s)
      }
    }
  }

  /// Patches the header and syncs everything written so far to disk.
  public func flush() throws {
    try state.withLockUnchecked { try flushLocked(&$0) }
  }

  public func close() throws {
    try state.withLockUnchecked { s in
      guard s.handle != nil else { return }
      try flushLocked(&s)
      try s.handle?.close()
      s.handle = nil
    }
  }

  /// Test hook: drop the file handle without patching the header, as a kill would.
  // periphery:ignore - read only by tests
  func abandonForTesting() {
    let handle = state.withLockUnchecked { s -> FileHandle? in
      defer { s.handle = nil }
      return s.handle
    }
    try? handle?.synchronize() // best-effort: closing a finished handle never fails the caller
    try? handle?.close() // best-effort: closing a finished handle never fails the caller
  }

  private func flushLocked(_ state: inout State) throws {
    guard let handle = state.handle else { return }
    try handle.seek(toOffset: 4)
    try handle.write(contentsOf: Self.le32(UInt32(clamping: state.dataBytes + Self.headerSize - 8)))
    try handle.seek(toOffset: 40)
    try handle.write(contentsOf: Self.le32(UInt32(clamping: state.dataBytes)))
    _ = try handle.seekToEnd()
    try handle.synchronize()
    state.unsyncedBytes = 0
  }

  /// Rewrites a WAV header's sizes from the file's length (after a kill).
  /// Returns the number of whole frames the file holds.
  @discardableResult
  public static func repairHeader(at url: URL, channels: Int) throws -> Int {
    let handle = try FileHandle(forUpdating: url)
    defer { try? handle.close() } // best-effort: closing a finished handle never fails the caller
    let size = try handle.seekToEnd()
    guard size >= headerSize else { throw CaptureOutboxError.writeFailed(url.lastPathComponent) }
    let blockAlign = UInt64(2 * max(1, channels))
    let dataBytes = ((size - headerSize) / blockAlign) * blockAlign
    if size > headerSize + dataBytes {
      try handle.truncate(atOffset: headerSize + dataBytes)
    }
    try handle.seek(toOffset: 4)
    try handle.write(contentsOf: le32(UInt32(clamping: dataBytes + headerSize - 8)))
    try handle.seek(toOffset: 40)
    try handle.write(contentsOf: le32(UInt32(clamping: dataBytes)))
    try handle.synchronize()
    return Int(dataBytes / blockAlign)
  }

  static func header(sampleRate: Double, channels: Int, dataBytes: UInt32) -> Data {
    let rate = UInt32(sampleRate)
    let blockAlign = UInt16(2 * channels)
    var data = Data()
    data.append(contentsOf: Array("RIFF".utf8))
    data.append(le32(dataBytes &+ 36))
    data.append(contentsOf: Array("WAVE".utf8))
    data.append(contentsOf: Array("fmt ".utf8))
    data.append(le32(16))
    data.append(le16(1))
    data.append(le16(UInt16(channels)))
    data.append(le32(rate))
    data.append(le32(rate * UInt32(blockAlign)))
    data.append(le16(blockAlign))
    data.append(le16(16))
    data.append(contentsOf: Array("data".utf8))
    data.append(le32(dataBytes))
    return data
  }

  private static func le32(_ value: UInt32) -> Data {
    withUnsafeBytes(of: value.littleEndian) { Data($0) }
  }

  private static func le16(_ value: UInt16) -> Data {
    withUnsafeBytes(of: value.littleEndian) { Data($0) }
  }
}
