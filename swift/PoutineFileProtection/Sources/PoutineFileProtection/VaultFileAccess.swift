#if canImport(Darwin)
import Darwin
#endif
import Foundation
#if os(Windows)
import WinSDK
#endif

/// The one Swift publisher of file bytes (STORE-4, STORE-9, R29b). Every
/// `Data.write(to:)` and `FileManager.createFile(atPath:)` lives here. On Darwin
/// the publish runs inside `NSFileCoordinator`, so a vault file shared with
/// another process or iCloud is not torn. A nested publish on the same thread
/// does not coordinate again (the coordinator deadlocks if it does).
///
/// Byte-complete vault publishes (full write, fsync, exclusive rename, symlink
/// refusal) stay in `VaultPathContainment.writeAtomically`, which calls
/// `coordinateWriting` around that POSIX path.
public enum VaultFileAccess {
  private static let depthKey = "poutine.vaultFileAccess.coordinationDepth"

  /// Runs `body` with the URL the coordinator hands out for a replacing write.
  public static func coordinateWriting<T>(at url: URL, _ body: (URL) throws -> T) throws -> T {
    #if canImport(Darwin)
    let depth = (Thread.current.threadDictionary[depthKey] as? Int) ?? 0
    if depth > 0 { return try body(url) }
    Thread.current.threadDictionary[depthKey] = depth + 1
    defer { Thread.current.threadDictionary[depthKey] = depth }
    var coordinationError: NSError?
    var outcome: Result<T, Error>?
    NSFileCoordinator(filePresenter: nil).coordinate(
      writingItemAt: url,
      options: .forReplacing,
      error: &coordinationError
    ) { coordinated in
      outcome = Result { try body(coordinated) }
    }
    if let coordinationError { throw coordinationError }
    guard let outcome else {
      throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: url.path])
    }
    return try outcome.get()
    #else
    return try body(url)
    #endif
  }

  /// Told how many times Windows has refused the running publish or removal, before it waits to try
  /// again. A test that holds a file open lets go on this event, not after a time.
  @TaskLocal public static var onInUseRefusal: (@Sendable (Int) -> Void)?

  /// Runs a publish or a removal. Windows refuses either while another program (a virus scanner, a
  /// backup, the search indexer) holds the file open, which on a busy hard disk lasts seconds, so
  /// there it is tried again for up to ten seconds.
  public static func retryingWhileInUse<T>(_ body: () throws -> T) throws -> T {
    #if os(Windows)
    let deadline = ContinuousClock.now.advanced(by: .seconds(10))
    var pause = 0.015
    var refusals = 0
    while ContinuousClock.now < deadline {
      // A refusal for any other reason repeats and is thrown by the last try below.
      do { return try body() } catch let error as CocoaError where error.code == .fileWriteNoPermission {
        refusals += 1
        onInUseRefusal?(refusals)
        Thread.sleep(forTimeInterval: pause)
        pause = min(pause + 0.015, 0.2)
      }
    }
    #endif
    return try body()
  }

  /// Removes a file or folder. Windows refuses to delete a read-only file, and git writes its packs
  /// read-only, so there a single file is made writable first.
  public static func remove(_ url: URL) throws {
    #if os(Windows)
    clearReadOnly(url)
    #endif
    try retryingWhileInUse { try FileManager.default.removeItem(at: url) }
  }

  #if os(Windows)
  /// Takes the read-only attribute off a file. A folder or a missing file is left alone: the removal reports it.
  private static func clearReadOnly(_ url: URL) {
    url.path.withCString(encodedAs: UTF16.self) { path in
      let attributes = GetFileAttributesW(path)
      guard attributes != INVALID_FILE_ATTRIBUTES, attributes & DWORD(FILE_ATTRIBUTE_READONLY) != 0 else { return }
      _ = SetFileAttributesW(path, attributes & ~DWORD(FILE_ATTRIBUTE_READONLY))
    }
  }
  #endif

  /// Replaces `url` with `data`. A crash leaves the previous file or the whole
  /// new file when `options` contains `.atomic`. The file and its parent
  /// directory are synced after the write.
  public static func replace(_ data: Data, at url: URL, options: Data.WritingOptions = .atomic) throws {
    try coordinateWriting(at: url) { target in
      try retryingWhileInUse { try data.write(to: target, options: options) }
      try fsyncFile(target)
      fsyncParent(target)
    }
  }

  /// UTF-8 (or `encoding`) text, published like `replace(_:at:options:)`.
  public static func replace(_ text: String, at url: URL, encoding: String.Encoding = .utf8) throws {
    guard let data = text.data(using: encoding) else {
      throw CocoaError(.fileWriteInapplicableStringEncoding, userInfo: [NSFilePathErrorKey: url.path])
    }
    try replace(data, at: url)
  }

  /// Creates a file, coordinated. `false` when the create fails, matching
  /// `FileManager.createFile`.
  @discardableResult
  public static func createFile(
    atPath path: String,
    contents: Data? = nil,
    attributes: [FileAttributeKey: Any]? = nil,
    fileManager: FileManager = .default
  ) -> Bool {
    do {
      try coordinateWriting(at: URL(fileURLWithPath: path)) { target in
        guard fileManager.createFile(atPath: target.path, contents: contents, attributes: attributes) else {
          throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: target.path])
        }
      }
      return true
    } catch {
      return false
    }
  }

  private static func fsyncFile(_ url: URL) throws {
    #if canImport(Darwin)
    let fd = Darwin.open(url.path, O_WRONLY)
    guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    defer { _ = Darwin.close(fd) }
    if fsync(fd) != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    #else
    let handle = try FileHandle(forWritingTo: url)
    defer { try? handle.close() } // best-effort: the bytes are already synced or the close is the leftover
    try handle.synchronize()
    #endif
  }

  private static func fsyncParent(_ url: URL) {
    // best-effort: the bytes are already written; a parent fsync only makes the directory entry durable
    guard let handle = try? FileHandle(forReadingFrom: url.deletingLastPathComponent()) else { return }
    defer { try? handle.close() } // best-effort: the parent handle is only for the fsync above
    try? handle.synchronize() // best-effort: a failed parent fsync still leaves the written file
  }
}
