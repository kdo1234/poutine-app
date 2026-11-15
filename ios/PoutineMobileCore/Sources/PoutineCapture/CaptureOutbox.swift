import Darwin
import Foundation
import os
import Synchronization
import PoutineFileProtection
import PoutinePermissionWords
import PoutineSyncCore

public enum CaptureOutboxError: Error, Equatable, LocalizedError {
  case writeFailed(String)
  case unknownCapture(String)
  case recordingClosed
  case microphoneDenied
  case outOfSpace
  /// A file over the per-file cap (`CaptureOutbox.maxSourceBytes`), refused before a byte is copied.
  case tooLarge(name: String, byteSize: Int)
  /// Apple's speech model is not installed. `message` is `speechSystemDownloadMessage`.
  case speechModelMissing(String)

  public var errorDescription: String? {
    switch self {
    case .tooLarge(let name, let byteSize):
      // A shared file is a source. The words are intakeSizeRejection for purpose `source`.
      "“\(name.isEmpty ? "The file" : name)” is \(Self.sizeText(byteSize)); files over \(Self.sizeText(CaptureOutbox.maxSourceBytes)) can't be saved as a source."
    case .writeFailed(let name): "Unable to save \(name) to the capture outbox."
    case .unknownCapture(let id): "Capture \(id) is not in the outbox."
    case .recordingClosed: "The recording has already stopped."
    case .microphoneDenied: PermissionWords.captureMicrophoneDenied
    case .outOfSpace: PermissionWords.captureOutOfSpace
    case .speechModelMissing(let message): message
    }
  }

  private static func sizeText(_ byteSize: Int) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(byteSize), countStyle: .file)
  }

  /// A clear message for any capture failure; offers typing when voice can't work.
  public static func userMessage(for error: Error) -> String {
    if let outboxError = error as? CaptureOutboxError {
      return outboxError.errorDescription ?? "The capture could not be saved."
    }
    if isOutOfSpace(error) {
      return CaptureOutboxError.outOfSpace.errorDescription ?? "Out of storage."
    }
    return (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
  }

  /// The code every stored failure carries, so the renderer words the ones it owns (`permission-microphone`,
  /// `out-of-space`) and shows the stored text for the rest.
  public static func errorCode(for error: Error) -> String {
    if isOutOfSpace(error) { return "out-of-space" }
    switch error as? CaptureOutboxError {
    case .microphoneDenied: return PermissionWords.Kind.microphone.code
    case .outOfSpace: return "out-of-space"
    case .writeFailed: return "write-failed"
    case .unknownCapture: return "unknown-capture"
    case .recordingClosed: return "recording-closed"
    case .tooLarge: return "too-large"
    case .speechModelMissing: return "asset-missing"
    case nil: return "capture-failed"
    }
  }

  public static func isOutOfSpace(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == NSCocoaErrorDomain, nsError.code == CocoaError.fileWriteOutOfSpace.rawValue { return true }
    if nsError.domain == NSPOSIXErrorDomain, nsError.code == Int(ENOSPC) { return true }
    if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? Error { return isOutOfSpace(underlying) }
    return false
  }
}

/// The zero-loss capture outbox (Q1/Q2). Every capture is written here —
/// durably, in the shared app-group container, readable/writable while the
/// phone is locked (after first unlock) — before transcription, the vault
/// write or sync touch it. One directory per capture:
///
///     <outbox>/<captureId>/capture.json      metadata + text (written last)
///     <outbox>/<captureId>/audio.wav         until its transcript is saved
///     <outbox>/<captureId>/attachments/…     shared files
///
/// A directory without `capture.json` is an unfinished add and is ignored.
/// Nothing here depends on the network, the vault or the Mac.
public final class CaptureOutbox: Sendable {
  public static let directoryName = "CaptureOutbox"
  public static let metadataFileName = "capture.json"
  public static let audioFileName = "audio.wav"
  public static let attachmentsDirectoryName = "attachments"
  /// The one per-file cap (D2, 50 MB): SharedLimits.maxSourceBytes from shared/contracts/limits.json.
  /// CaptureObjectFilesContractTests fails when the two differ.
  public static let maxSourceBytes = SharedLimits.maxSourceBytes
  /// How long a saved capture stays listed (for "Make note") before it is pruned.
  public static let savedRetention: TimeInterval = 3 * 24 * 60 * 60

  public let directory: URL
  private let fileManagerLock: OSAllocatedUnfairLock<FileManager>
  private var fileManager: FileManager { fileManagerLock.withLockUnchecked { $0 } }
  private let lock = Mutex(0)

  private func locked<T>(_ body: () throws -> T) rethrows -> T {
    try lock.withLock { _ in try body() }
  }

  public init(directory: URL, fileManager: FileManager = .default) {
    self.directory = directory
    self.fileManagerLock = OSAllocatedUnfairLock(uncheckedState: fileManager)
  }

  /// The shared outbox in the app-group container (app, extensions, widgets).
  public static func shared(appGroupId: String, fileManager: FileManager = .default) -> CaptureOutbox {
    CaptureOutbox(directory: defaultDirectory(appGroupId: appGroupId, fileManager: fileManager), fileManager: fileManager)
  }

  public static func defaultDirectory(appGroupId: String, fileManager: FileManager = .default) -> URL {
    if let group = fileManager.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) {
      return group.appendingPathComponent(directoryName, isDirectory: true)
    }
    let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? fileManager.temporaryDirectory
    return base.appendingPathComponent(directoryName, isDirectory: true)
  }

  // MARK: Adding

  /// Adds a capture durably. Attachments are copied in first; the metadata
  /// is written last, so a capture is visible only once it is complete.
  /// Adding an id that already exists returns the stored capture (dedupe).
  /// A file over `maxSourceBytes` is refused (`CaptureOutboxError.tooLarge`) before anything
  /// is written, and a failed add leaves no part of the capture behind.
  @discardableResult
  public func add(_ capture: CaptureItem, attachments: [CaptureAttachmentInput] = []) throws -> CaptureItem {
    try locked {
      if let existing = readItem(id: capture.id) { return existing }
      for input in attachments {
        if let byteSize = byteSize(of: input), byteSize > Self.maxSourceBytes {
          throw CaptureOutboxError.tooLarge(name: input.originalName, byteSize: byteSize)
        }
      }
      let captureDirectory = try ensureCaptureDirectory(capture.id)
      do {
        let stored = try store(capture, attachments: attachments, in: captureDirectory)
        try writeMetadata(stored)
        return stored
      } catch {
        _ = SurfacedMobileFailure.optional("mobile.capture_outbox.remove_item", absentIfMissing: true, { try fileManager.removeItem(at: captureDirectory) })
        throw error
      }
    }
  }

  /// The size an attachment declares: its file's from metadata (nothing is read), or its bytes'.
  private func byteSize(of input: CaptureAttachmentInput) -> Int? {
    switch input.content {
    case .file(let url): ((SurfacedMobileFailure.optional("mobile.capture_outbox.attributes_of_item", absentIfMissing: true, { try fileManager.attributesOfItem(atPath: url.path) }))?[.size] as? NSNumber)?.intValue
    case .data(let bytes): bytes.count
    }
  }

  private func store(_ capture: CaptureItem, attachments: [CaptureAttachmentInput], in captureDirectory: URL) throws -> CaptureItem {
    var stored = capture
    stored.format = CaptureItem.currentFormat
    if !attachments.isEmpty {
      let attachmentsDirectory = captureDirectory.appendingPathComponent(Self.attachmentsDirectoryName, isDirectory: true)
      try fileManager.createDirectory(at: attachmentsDirectory, withIntermediateDirectories: true, attributes: VaultFileProtection.creationAttributes)
      for (index, input) in attachments.enumerated() {
        let fileName = Self.storedAttachmentName(index: index, originalName: input.originalName)
        let destination = attachmentsDirectory.appendingPathComponent(fileName)
        let byteSize: Int
        switch input.content {
        case .file(let url):
          // Streamed in chunks, never read whole into memory (a share extension's budget is small).
          byteSize = try Self.durableCopy(url, to: destination, fileManager: fileManager, name: input.originalName)
        case .data(let bytes):
          try Self.durableWrite(bytes, to: destination, fileManager: fileManager)
          byteSize = bytes.count
        }
        stored.attachments.append(CaptureAttachment(fileName: fileName, originalName: input.originalName, mimeType: input.mimeType, byteSize: byteSize))
      }
    }
    return stored
  }

  // MARK: Recording

  /// Creates a `.recording` capture and returns the spool its audio streams into.
  public func startRecording(
    id: String = UUID().uuidString,
    source: String,
    target: CaptureTarget = .captureDefault,
    projectId: String? = nil,
    sampleRate: Double,
    channels: Int,
    createdAt: Date = Date()
  ) throws -> CaptureAudioSpool {
    try locked {
      let captureDirectory = try ensureCaptureDirectory(id)
      let audio = CaptureAudio(fileName: Self.audioFileName, sampleRate: sampleRate, channels: channels)
      let spool = try CaptureAudioSpool(
        url: captureDirectory.appendingPathComponent(Self.audioFileName),
        sampleRate: sampleRate,
        channels: channels,
        fileAttributes: VaultFileProtection.creationAttributes
      )
      let item = CaptureItem(id: id, createdAt: createdAt, source: source, target: target, projectId: projectId, audio: audio, state: .recording)
      try writeMetadata(item)
      return spool
    }
  }

  /// Marks a recording complete (Stop, auto-stop): it is now a pending capture.
  @discardableResult
  public func finishRecording(id: String) throws -> CaptureItem {
    try locked { try finishRecordingUnlocked(id: id) }
  }

  private func finishRecordingUnlocked(id: String) throws -> CaptureItem {
    try updateUnlocked(id: id) { item in
      if let audio = item.audio {
        let url = self.captureDirectory(id).appendingPathComponent(audio.fileName)
        _ = SurfacedMobileFailure.optional("mobile.capture_outbox.repair_header", { try CaptureAudioSpool.repairHeader(at: url, channels: audio.channels) })
      }
      item.state = .pending
    }
  }

  /// Recordings the app died in the middle of: their audio up to the kill is
  /// kept (header repaired) and they become pending captures. `activeIds` are
  /// recordings this process is still writing.
  @discardableResult
  public func recoverInterruptedRecordings(activeIds: Set<String>) -> [CaptureItem] {
    locked {
      readAllItems()
        .filter { $0.state == .recording && !activeIds.contains($0.id) }
        .compactMap { item in SurfacedMobileFailure.optional("mobile.capture_outbox.finish_recording", { try finishRecordingUnlocked(id: item.id) })}
    }
  }

  // MARK: Reading

  public func item(id: String) -> CaptureItem? {
    locked { readItem(id: id) }
  }

  private func readItem(id: String) -> CaptureItem? {
    let url = captureDirectory(id).appendingPathComponent(Self.metadataFileName)
    guard let data = SurfacedMobileFailure.optional("mobile.capture_outbox.data", absentIfMissing: true, { try Data(contentsOf: url) }) else { return nil }
    return SurfacedMobileFailure.optional("mobile.capture_outbox.decode", { try Self.decoder.decode(CaptureItem.self, from: data) })
  }

  /// Every capture, oldest first.
  public func allItems() -> [CaptureItem] {
    locked { readAllItems() }
  }

  private func readAllItems() -> [CaptureItem] {
    let directories = (SurfacedMobileFailure.optional("mobile.capture_outbox.contents_of_directory", absentIfMissing: true, { try fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) })) ?? []
    return directories
      .compactMap { url -> CaptureItem? in
        guard let data = SurfacedMobileFailure.optional("mobile.capture_outbox.data_2", absentIfMissing: true, { try Data(contentsOf: url.appendingPathComponent(Self.metadataFileName)) }) else { return nil }
        return SurfacedMobileFailure.optional("mobile.capture_outbox.decode_2", { try Self.decoder.decode(CaptureItem.self, from: data) })
      }
      .sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
  }

  /// Captures not in the vault yet, oldest first.
  public func outstandingItems() -> [CaptureItem] {
    allItems().filter(\.isOutstanding)
  }

  public func audioURL(for item: CaptureItem) -> URL? {
    guard let audio = item.audio else { return nil }
    let url = captureDirectory(item.id).appendingPathComponent(audio.fileName)
    return fileManager.fileExists(atPath: url.path) ? url : nil
  }

  public func attachmentURL(captureId: String, attachment: CaptureAttachment) -> URL {
    captureDirectory(captureId)
      .appendingPathComponent(Self.attachmentsDirectoryName, isDirectory: true)
      .appendingPathComponent(attachment.fileName)
  }

  // MARK: Updating

  /// Reads, mutates and durably rewrites one capture's metadata.
  @discardableResult
  public func update(id: String, _ mutate: (inout CaptureItem) throws -> Void) throws -> CaptureItem {
    try locked { try updateUnlocked(id: id, mutate) }
  }

  private func updateUnlocked(id: String, _ mutate: (inout CaptureItem) throws -> Void) throws -> CaptureItem {
    guard var item = readItem(id: id) else { throw CaptureOutboxError.unknownCapture(id) }
    try mutate(&item)
    try writeMetadata(item)
    return item
  }

  /// Deletes a capture's audio (after its transcript is durably saved — owner
  /// rule: never keep audio for any transcript).
  @discardableResult
  public func deleteAudio(id: String) throws -> CaptureItem {
    try locked {
      guard let current = readItem(id: id) else { throw CaptureOutboxError.unknownCapture(id) }
      if let audio = current.audio {
        _ = SurfacedMobileFailure.optional("mobile.capture_outbox.remove_item_2", absentIfMissing: true, { try fileManager.removeItem(at: captureDirectory(id).appendingPathComponent(audio.fileName)) })
      }
      return try updateUnlocked(id: id) { $0.audio = nil }
    }
  }

  public func remove(id: String) throws {
    try locked { try removeUnlocked(id: id) }
  }

  private func removeUnlocked(id: String) throws {
    let url = captureDirectory(id)
    if fileManager.fileExists(atPath: url.path) {
      try fileManager.removeItem(at: url)
    }
  }

  /// Drops saved captures older than `olderThan` (they live in the vault now),
  /// and leftovers of adds that never completed.
  public func pruneSaved(olderThan retention: TimeInterval = CaptureOutbox.savedRetention, now: Date = Date()) {
    locked {
      for item in readAllItems() where item.state == .saved {
        let savedAt = item.saved?.savedAt ?? item.createdAt
        if now.timeIntervalSince(savedAt) > retention { _ = SurfacedMobileFailure.optional("mobile.capture_outbox.remove", absentIfMissing: true, { try removeUnlocked(id: item.id) })}
      }
      let directories = (SurfacedMobileFailure.optional("mobile.capture_outbox.contents_of_directory_2", absentIfMissing: true, { try fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.creationDateKey]) })) ?? []
      for url in directories where !fileManager.fileExists(atPath: url.appendingPathComponent(Self.metadataFileName).path) {
        let created = (SurfacedMobileFailure.optional("mobile.capture_outbox.resource_values", absentIfMissing: true, { try url.resourceValues(forKeys: [.creationDateKey]) }))?.creationDate ?? now
        if now.timeIntervalSince(created) > 24 * 60 * 60 { _ = SurfacedMobileFailure.optional("mobile.capture_outbox.remove_item_3", absentIfMissing: true, { try fileManager.removeItem(at: url) })}
      }
    }
  }

  // MARK: Storage

  func captureDirectory(_ id: String) -> URL {
    directory.appendingPathComponent(Self.safeName(id), isDirectory: true)
  }

  private func ensureCaptureDirectory(_ id: String) throws -> URL {
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: VaultFileProtection.creationAttributes)
    let url = captureDirectory(id)
    try fileManager.createDirectory(at: url, withIntermediateDirectories: true, attributes: VaultFileProtection.creationAttributes)
    return url
  }

  private func writeMetadata(_ item: CaptureItem) throws {
    let data = try Self.encoder.encode(item)
    try Self.durableWrite(data, to: captureDirectory(item.id).appendingPathComponent(Self.metadataFileName), fileManager: fileManager)
  }

  /// Write to a temp file, fsync it, then rename over the target: a kill
  /// leaves either the old or the new file, never a torn one.
  static func durableWrite(_ data: Data, to url: URL, fileManager: FileManager) throws {
    do {
      try VaultPathContainment.writeAtomically(data, to: url)
    } catch {
      throw CaptureOutboxError.writeFailed(url.lastPathComponent)
    }
    // Writable while the phone is locked after its first unlock (Lock Screen capture).
    try VaultFileProtection.apply(to: url, fileManager: fileManager)
  }

  /// `durableWrite` for a file: copied in 1 MiB chunks into a temporary file, synced, renamed.
  /// A file that grows past `maxBytes` while it is copied throws `tooLarge` and the temporary
  /// file is removed, so no cut-off copy is ever published. Returns the bytes copied.
  static func durableCopy(
    _ source: URL,
    to url: URL,
    fileManager: FileManager,
    name: String,
    chunkSize: Int = 1 << 20,
    maxBytes: Int = maxSourceBytes
  ) throws -> Int {
    var copied = 0
    do {
      let reader = try FileHandle(forReadingFrom: source)
      defer { try? reader.close() } // best-effort: closing a finished handle never fails the caller
      try VaultPathContainment.writeAtomically(to: url) { fd in
        while let chunk = try reader.read(upToCount: chunkSize), !chunk.isEmpty {
          if copied + chunk.count > maxBytes { throw CaptureOutboxError.tooLarge(name: name, byteSize: copied + chunk.count) }
          try chunk.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            var written = 0
            while written < raw.count {
              let count = Darwin.write(fd, base.advanced(by: written), raw.count - written)
              if count < 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
              written += count
            }
          }
          copied += chunk.count
        }
      }
    } catch let refusal as CaptureOutboxError {
      throw refusal
    } catch {
      throw CaptureOutboxError.writeFailed(url.lastPathComponent)
    }
    // Writable while the phone is locked after its first unlock (Lock Screen capture).
    try VaultFileProtection.apply(to: url, fileManager: fileManager)
    return copied
  }

  static func safeName(_ id: String) -> String {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
    let safe = String(id.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" })
    return safe.isEmpty ? "capture" : safe
  }

  static func storedAttachmentName(index: Int, originalName: String) -> String {
    "\(index)-\(SourceFileName.sanitized(originalName))"
  }

  private static var encoder: JSONEncoder {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    encoder.dateEncodingStrategy = .millisecondsSince1970
    return encoder
  }

  private static var decoder: JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .millisecondsSince1970
    return decoder
  }
}
