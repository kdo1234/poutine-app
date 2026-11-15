import Foundation
import PoutineLogging

public enum CAFRecoveryError: Error, Equatable {
  case notCAF
  case missingDataChunk
  case unsupportedFormat
}

/// Makes a CAF left behind by a recorder that was killed mid-write readable:
/// the recorder only finalizes the `data` chunk size when it closes the file,
/// so after a kill it is -1 or stale. The repair sets it to what is actually
/// on disk and trims a trailing partial frame, keeping every whole frame that
/// was recorded before the kill.
public enum CAFRecovery {
  private static let logger = PoutineNativeLogger(category: "watch-caf")
  private static let knownChunkTypes: Set<String> = [
    "desc", "data", "pakt", "kuki", "chan", "free", "info", "strg", "mark",
    "regn", "inst", "midi", "ovvw", "peak", "edct", "uuid", "umid", "lyrc",
  ]

  public struct Recovered: Equatable, Sendable {
    public var frames: Int64
    public var sampleRate: Double
    public var channels: Int = 1
    public var bitsPerChannel: Int = 16
    public var isFloat = false
    public var isLittleEndian = true
    /// Where the audio bytes start and how many there are (whole frames only).
    public var audioOffset: Int64 = 0
    public var audioByteCount: Int64 = 0
    public var durationSeconds: Double { sampleRate > 0 ? Double(frames) / sampleRate : 0 }
  }

  public struct PCM16: Equatable, Sendable {
    /// Interleaved 16-bit little-endian samples.
    public var data: Data
    public var sampleRate: Double
    public var channels: Int
  }

  /// Repairs the file if needed and returns its 16-bit PCM samples (little-endian).
  public static func readPCM16(_ url: URL) throws -> PCM16 {
    let info = try recover(url)
    guard !info.isFloat, info.bitsPerChannel == 16 else { throw CAFRecoveryError.unsupportedFormat }
    let handle = try FileHandle(forReadingFrom: url)
    defer { close(handle) }
    try handle.seek(toOffset: UInt64(info.audioOffset))
    var data = try handle.read(upToCount: Int(info.audioByteCount)) ?? Data()
    if !info.isLittleEndian {
      data.withUnsafeMutableBytes { bytes in
        for index in stride(from: 0, to: bytes.count - 1, by: 2) {
          bytes.swapAt(index, index + 1)
        }
      }
    }
    return PCM16(data: data, sampleRate: info.sampleRate, channels: info.channels)
  }

  /// Repairs the file in place and returns the number of whole frames it holds.
  @discardableResult
  public static func repair(_ url: URL) throws -> Int64 {
    try recover(url).frames
  }

  /// Repairs the file in place and describes the audio it holds.
  public static func recover(_ url: URL) throws -> Recovered {
    let handle = try FileHandle(forUpdating: url)
    defer { close(handle) }
    let fileLength = Int64(try handle.seekToEnd())
    try handle.seek(toOffset: 0)
    let header = try handle.read(upToCount: 8) ?? Data()
    guard header.count == 8, String(decoding: header.prefix(4), as: UTF8.self) == "caff" else {
      throw CAFRecoveryError.notCAF
    }

    var offset: Int64 = 8
    var bytesPerPacket: Int64 = 0
    var framesPerPacket: Int64 = 1
    var described = Recovered(frames: 0, sampleRate: 0)
    while offset + 12 <= fileLength {
      try handle.seek(toOffset: UInt64(offset))
      let chunkHeader = try handle.read(upToCount: 12) ?? Data()
      guard chunkHeader.count == 12 else { break }
      let type = String(decoding: chunkHeader.prefix(4), as: UTF8.self)
      let size = Int64(bitPattern: bigEndianUInt64(chunkHeader, at: 4))
      let contentStart = offset + 12

      if type == "desc" {
        let desc = try handle.read(upToCount: 32) ?? Data()
        guard desc.count == 32 else { throw CAFRecoveryError.unsupportedFormat }
        described.sampleRate = Double(bitPattern: bigEndianUInt64(desc, at: 0))
        let flags = bigEndianUInt32(desc, at: 12)
        described.isFloat = flags & 1 != 0
        described.isLittleEndian = flags & 2 != 0
        described.channels = Int(max(1, bigEndianUInt32(desc, at: 24)))
        described.bitsPerChannel = Int(bigEndianUInt32(desc, at: 28))
        bytesPerPacket = Int64(bigEndianUInt32(desc, at: 16))
        framesPerPacket = Int64(max(1, bigEndianUInt32(desc, at: 20)))
      }

      if type == "data" {
        // Constant-size packets only (the Watch records linear PCM).
        guard bytesPerPacket > 0 else { throw CAFRecoveryError.unsupportedFormat }
        let editCountBytes: Int64 = 4
        let onDisk = fileLength - contentStart
        let needsRepair: Bool
        if size < 0 || contentStart + size > fileLength {
          needsRepair = true
        } else if contentStart + size < fileLength {
          let known = try startsKnownChunk(handle: handle, at: contentStart + size, fileLength: fileLength)
          needsRepair = !known
        } else {
          needsRepair = false
        }
        described.audioOffset = contentStart + editCountBytes
        if !needsRepair {
          described.audioByteCount = max(0, size - editCountBytes)
          described.frames = described.audioByteCount / bytesPerPacket * framesPerPacket
          return described
        }
        let audioBytes = max(0, onDisk - editCountBytes)
        let wholeBytes = audioBytes - audioBytes % bytesPerPacket
        try handle.truncate(atOffset: UInt64(contentStart + editCountBytes + wholeBytes))
        try handle.seek(toOffset: UInt64(offset + 4))
        var newSize = UInt64(editCountBytes + wholeBytes).bigEndian
        try handle.write(contentsOf: Data(bytes: &newSize, count: 8))
        try handle.synchronize()
        described.audioByteCount = wholeBytes
        described.frames = wholeBytes / bytesPerPacket * framesPerPacket
        return described
      }

      guard size >= 0 else { break }
      offset = contentStart + size
    }
    throw CAFRecoveryError.missingDataChunk
  }

  private static func close(_ handle: FileHandle) {
    do { try handle.close() } catch { logger.exception("watch.caf.close", error) }
  }

  private static func startsKnownChunk(handle: FileHandle, at offset: Int64, fileLength: Int64) throws -> Bool {
    guard offset + 12 <= fileLength else { return false }
    try handle.seek(toOffset: UInt64(offset))
    let bytes = try handle.read(upToCount: 4) ?? Data()
    guard bytes.count == 4 else { return false }
    return knownChunkTypes.contains(String(decoding: bytes, as: UTF8.self))
  }

  private static func bigEndianUInt64(_ data: Data, at index: Int) -> UInt64 {
    data.dropFirst(index).prefix(8).reduce(0) { ($0 << 8) | UInt64($1) }
  }

  private static func bigEndianUInt32(_ data: Data, at index: Int) -> UInt32 {
    data.dropFirst(index).prefix(4).reduce(0) { ($0 << 8) | UInt32($1) }
  }
}
