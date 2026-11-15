import Foundation
import PoutineFileProtection
import PoutineJSHost
import PoutineSyncCore
import Synchronization

public enum GitBackupTarError: Error, Equatable {
  case unsafePath(String)
  case invalidArchive
  /// R13: a path component Windows reserves (a device-name stem in any case, a trailing dot or space).
  case reservedName(String)
  /// R13: two entry paths that differ only by case; a case-insensitive volume unpacks one over the other.
  case caseCollision(String, String)
  /// A file's size changed while the archive was written (the archive is not kept).
  case changedWhileArchived(String)
  /// A symbolic link entry: a restorable `.git` holds none, so the reader never creates one.
  case symbolicLink(String)
  /// An entry that is neither a file, a folder nor a symbolic link (a device, a FIFO, a hard link).
  case unsupportedEntryType(String)
}

/// The one tar reader and writer for a vault `.git` backup (SY7).
///
/// - The writer emits plain ustar: a file or directory header per entry (it refuses a symlink), then two zero
///   blocks, streamed to a sink in chunks (SY11: the whole tar is never in memory). The Mac
///   writes the same shape in-process (node-tar portable ustar, electron/gitRepoTar.ts).
/// - The reader streams: bytes go in as they are gunzipped and each entry is written as soon as
///   its data arrives. POSIX pax `x` (next entry) and `g` (every later entry) records are applied
///   for `path` and `size`; every other keyword is skipped, so an archive whose tool added an
///   extended header for an xattr still restores.
/// - Every entry stays inside `.git` and differs from no other entry only by case. Those two
///   decisions are the TypeScript rules (`gitBackupPaths.ts`), called through the one runtime
///   `installRuntime` installs (RULE-1, SYNC-5). A reserved-name component is the generated list
///   `GitBackupReservedNames` (R13). Both readers run shared/contracts/hostile-backups/cases.json.
///   The reader creates no symlink: a symlink entry is refused whatever it points at, and no entry
///   is written through a link already in the extract (the Mac reader refuses the same list).
public enum GitBackupTar {
  public enum EntryType: UInt8, Sendable {
    case file = 48
    case symlink = 50
    case directory = 53
  }

  static let blockSize = 512
  /// ustar typeflag byte. One header reader (SY7).
  static let typeflagOffset = 156
  /// How much of a file the writer reads at a time.
  static let chunkSize = 256 * 1024
  /// A pax record set larger than this is not a `.git` backup header.
  static let maxExtendedHeaderBytes = 1 << 20

  /// One path-rule runtime for the process. The first `installRuntime` builds it; checks reuse it.
  /// Not the vault-identity runtime (SYNC-5). A check before this runs fails.
  private static let installedRuntime = Mutex<(any JSBundleRuntime)?>(nil)
  private static let bundleSpec = JSBundleSpec(
    name: "Poutine git backup paths",
    source: PoutineGitBackupPathsBundle.source,
    globalName: "PoutineGitBackupPaths"
  )

  /// Installs the path rules. The platform edge calls this once. The first install wins.
  /// A path check does not build a context.
  public static func installRuntime(_ factory: @escaping JSBundleRuntimeFactory) {
    installedRuntime.withLock { installed in
      if installed == nil { installed = factory(bundleSpec) }
    }
  }

  /// Extracts the whole archive in `tar` (the streaming reader fed once). Returns the entry count.
  @discardableResult
  public static func extract(_ tar: Data, to destination: URL, fileManager: FileManager = .default) throws -> Int {
    let extractor = Extractor(destination: destination, fileManager: fileManager)
    try extractor.append(tar)
    return try extractor.finish()
  }

  // MARK: Writer

  /// Streams the ustar archive of `gitDirectory` (entries named `.git/…`, then two zero blocks)
  /// to `write` in chunks. Answers the tar's byte count.
  @discardableResult
  public static func archive(gitDirectory: URL, fileManager: FileManager = .default, write: (Data) throws -> Void) throws -> Int {
    var count = 0
    try withoutActuallyEscaping(write) { write in
      let sink: (Data) throws -> Void = { data in
        count += data.count
        try write(data)
      }
      try appendEntry(url: gitDirectory, archivePath: ".git", to: sink, fileManager: fileManager)
      let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey, .fileSizeKey]
      // The enumerator returns /private/var/… on iOS even when the parent URL is /var/…, so both
      // sides are resolved before the prefix is stripped (the entry itself is not followed).
      let resolvedGitPath = gitDirectory.resolvingSymlinksInPath().path
      let prefix = resolvedGitPath.hasSuffix("/") ? resolvedGitPath : resolvedGitPath + "/"
      if let enumerator = fileManager.enumerator(at: gitDirectory, includingPropertiesForKeys: keys, options: []) {
        for case let url as URL in enumerator {
          let resolvedPath = url.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent(url.lastPathComponent).path
          guard resolvedPath.hasPrefix(prefix) else { continue }
          let relative = String(resolvedPath.dropFirst(prefix.count))
          guard !relative.isEmpty else { continue }
          try appendEntry(url: url, archivePath: ".git/\(relative)", to: sink, fileManager: fileManager)
        }
      }
      try sink(Data(count: blockSize * 2))
    }
    return count
  }

  /// One ustar header block. Names longer than 100 bytes are split into prefix and name.
  public static func header(path: String, type: EntryType, size: Int = 0, mode: Int, mtime: Date, linkName: String = "") throws -> Data {
    try header(path: type == .directory && !path.hasSuffix("/") ? "\(path)/" : path, typeflag: type.rawValue, size: size, mode: mode, mtime: mtime, linkName: linkName)
  }

  /// A header of any typeflag (tests build pax `x`/`g` headers with it).
  static func header(path: String, typeflag: UInt8, size: Int, mode: Int, mtime: Date, linkName: String) throws -> Data {
    guard let split = splitName(path), linkName.utf8.count <= 100 else { throw GitBackupTarError.unsafePath(path) }
    var header = [UInt8](repeating: 0, count: blockSize)
    writeField(split.name, to: &header, offset: 0, length: 100)
    writeOctal(mode, to: &header, offset: 100, length: 8)
    writeOctal(0, to: &header, offset: 108, length: 8)
    writeOctal(0, to: &header, offset: 116, length: 8)
    writeOctal(size, to: &header, offset: 124, length: 12)
    writeOctal(max(0, Int(mtime.timeIntervalSince1970)), to: &header, offset: 136, length: 12)
    writeField("        ", to: &header, offset: 148, length: 8)
    writeField(String(UnicodeScalar(typeflag)), to: &header, offset: 156, length: 1)
    writeField(linkName, to: &header, offset: 157, length: 100)
    writeField("ustar", to: &header, offset: 257, length: 6)
    writeField("00", to: &header, offset: 263, length: 2)
    writeField(split.prefix, to: &header, offset: 345, length: 155)
    let checksum = header.reduce(0) { $0 + Int($1) }
    writeField(String(format: "%06o", checksum), to: &header, offset: 148, length: 6)
    writeField("\0 ", to: &header, offset: 154, length: 2)
    return Data(header)
  }

  private static func appendEntry(url: URL, archivePath: String, to write: (Data) throws -> Void, fileManager: FileManager) throws {
    let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey, .fileSizeKey])
    let mtime = values.contentModificationDate ?? Date()
    if values.isSymbolicLink == true {
      // The reader refuses every symlink, so a backup holding one could never be restored.
      throw GitBackupTarError.symbolicLink(archivePath)
    } else if values.isDirectory == true {
      try write(try header(path: archivePath, type: .directory, mode: 0o755, mtime: mtime))
    } else if values.isRegularFile == true {
      let size = values.fileSize ?? 0
      try write(try header(path: archivePath, type: .file, size: size, mode: 0o644, mtime: mtime))
      let input = try FileHandle(forReadingFrom: url)
      defer { _ = SurfacedSyncFailure.optional("git.backup_tar.close_input", { try input.close() }) }
      var remaining = size
      while remaining > 0 {
        let chunk = try input.read(upToCount: min(remaining, chunkSize)) ?? Data()
        guard !chunk.isEmpty else { throw GitBackupTarError.changedWhileArchived(archivePath) }
        try write(chunk)
        remaining -= chunk.count
      }
      try write(Data(count: padding(size)))
    }
  }

  private static func splitName(_ path: String) -> (name: String, prefix: String)? {
    guard path.utf8.count <= 256, !path.hasPrefix("/"), !path.split(separator: "/").contains("..") else { return nil }
    if path.utf8.count <= 100 { return (path, "") }
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    for index in stride(from: parts.count - 1, through: 1, by: -1) {
      let prefix = parts[..<index].joined(separator: "/")
      let name = parts[index...].joined(separator: "/")
      if prefix.utf8.count <= 155, !name.isEmpty, name.utf8.count <= 100 { return (name, prefix) }
    }
    return nil
  }

  private static func writeField(_ value: String, to header: inout [UInt8], offset: Int, length: Int) {
    for (index, byte) in value.utf8.prefix(length).enumerated() {
      header[offset + index] = byte
    }
  }

  private static func writeOctal(_ value: Int, to header: inout [UInt8], offset: Int, length: Int) {
    let text = String(value, radix: 8)
    writeField(String(repeating: "0", count: max(0, length - 1 - text.count)) + text, to: &header, offset: offset, length: length - 1)
  }

  static func padding(_ size: Int) -> Int {
    (blockSize - (size % blockSize)) % blockSize
  }

  // MARK: Reader

  /// The streaming reader: `append` gunzipped bytes as they arrive, then `finish`.
  public final class Extractor {
    private enum Phase {
      case header
      case extended(global: Bool, remaining: Int, padding: Int, record: Data)
      case file(handle: FileHandle, path: String, remaining: Int, padding: Int)
      case skip(Int)
      case end
    }

    /// The pax keywords this reader applies; every other keyword is skipped.
    private struct Extended {
      var path: String?
      var size: Int?
    }

    private let destination: URL
    private let fileManager: FileManager
    private let progress: ((Int, String) -> Void)?
    private var buffer = Data()
    private var cursor = 0
    private var phase = Phase.header
    private var global = Extended()
    private var local = Extended()
    private var entryCount = 0
    /// This extract's case fold in the path-rule runtime. One runtime, not one per entry.
    private let caseSession = UUID().uuidString

    public init(destination: URL, fileManager: FileManager = .default, progress: ((Int, String) -> Void)? = nil) {
      self.destination = destination
      self.fileManager = fileManager
      self.progress = progress
    }

    deinit {
      GitBackupTar.forgetCaseSession(caseSession)
    }

    public func append(_ data: Data) throws {
      if case .end = phase { return }
      if cursor > 0 {
        buffer.removeSubrange(buffer.startIndex..<(buffer.startIndex + cursor))
        cursor = 0
      }
      buffer.append(data)
      try drain()
    }

    /// Fails unless the archive ended with its zero block after at least one entry.
    @discardableResult
    public func finish() throws -> Int {
      try drain()
      switch phase {
      case .end:
        return entryCount
      case .file(let handle, _, _, _):
        _ = SurfacedSyncFailure.optional("git.backup_tar.close_partial", { try handle.close() })
        throw GitBackupTarError.invalidArchive
      default:
        throw GitBackupTarError.invalidArchive
      }
    }

    private var available: Int { buffer.count - cursor }

    private func take(_ count: Int) -> Data {
      let taken = min(count, available)
      let start = buffer.startIndex + cursor
      cursor += taken
      return buffer.subdata(in: start..<(start + taken))
    }

    private func drain() throws {
      while true {
        switch phase {
        case .end:
          return
        case .skip(let remaining):
          let skipped = take(remaining).count
          if skipped < remaining {
            phase = .skip(remaining - skipped)
            return
          }
          phase = .header
        case .header:
          guard available >= blockSize else { return }
          let header = take(blockSize)
          if header.allSatisfy({ $0 == 0 }) {
            guard entryCount > 0 else { throw GitBackupTarError.invalidArchive }
            phase = .end
            continue
          }
          try startEntry(header)
        case .extended(let isGlobal, let remaining, let padding, var record):
          let chunk = take(remaining)
          record.append(chunk)
          if chunk.count < remaining {
            phase = .extended(global: isGlobal, remaining: remaining - chunk.count, padding: padding, record: record)
            return
          }
          try applyExtended(record, global: isGlobal)
          phase = .skip(padding)
        case .file(let handle, let path, let remaining, let padding):
          if remaining > 0 {
            let chunk = take(remaining)
            guard !chunk.isEmpty else { return }
            try handle.write(contentsOf: chunk)
            if chunk.count < remaining {
              phase = .file(handle: handle, path: path, remaining: remaining - chunk.count, padding: padding)
              return
            }
          }
          try handle.close()
          finishEntry(path)
          phase = .skip(padding)
        }
      }
    }

    private func startEntry(_ header: Data) throws {
      let typeflag = header[GitBackupTar.typeflagOffset]
      guard let headerSize = GitBackupTar.octal(header, start: 124, length: 12) else { throw GitBackupTarError.invalidArchive }
      // pax `x` (120) applies to the next entry, `g` (103) to every later one.
      if typeflag == 120 || typeflag == 103 {
        guard headerSize <= maxExtendedHeaderBytes else { throw GitBackupTarError.invalidArchive }
        phase = .extended(global: typeflag == 103, remaining: headerSize, padding: padding(headerSize), record: Data())
        return
      }
      let size = local.size ?? global.size ?? headerSize
      let rawPath = local.path ?? global.path ?? GitBackupTar.ustarPath(header)
      local = Extended()
      let path = try GitBackupTar.gitEntryPath(rawPath)
      try GitBackupTar.assertPortableName(path)
      try GitBackupTar.claimCase(session: caseSession, path: path)
      guard let type = EntryType(rawValue: typeflag == 0 ? EntryType.file.rawValue : typeflag) else {
        throw GitBackupTarError.unsupportedEntryType(path)
      }
      switch type {
      case .directory:
        try GitBackupTar.assertNoSymlinkAncestor(path: path, destination: destination, fileManager: fileManager)
        let url = destination.appendingPathComponent(path)
        try fileManager.createDirectory(at: url, withIntermediateDirectories: true)
        try VaultFileProtection.apply(.readable, to: url, fileManager: fileManager)
        finishEntry(path)
        phase = .skip(size + padding(size))
      case .symlink:
        throw GitBackupTarError.symbolicLink(path)
      case .file:
        try GitBackupTar.assertNoSymlinkAncestor(path: path, destination: destination, fileManager: fileManager)
        let output = destination.appendingPathComponent(path)
        try fileManager.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
        if try pathExists(output.path, fileManager: fileManager) {
          try fileManager.removeItem(at: output)
        }
        guard VaultFileAccess.createFile(atPath: output.path, contents: nil, attributes: VaultFileProtection.creationAttributes(.readable, isDirectory: false), fileManager: fileManager) else {
          throw GitBackupTarError.invalidArchive
        }
        phase = .file(handle: try FileHandle(forWritingTo: output), path: path, remaining: size, padding: padding(size))
      }
    }

    private func finishEntry(_ path: String) {
      entryCount += 1
      progress?(entryCount, path)
    }

    /// pax records are `<length> <keyword>=<value>\n`, the length counting the whole record.
    private func applyExtended(_ record: Data, global isGlobal: Bool) throws {
      var values = isGlobal ? global : local
      var index = record.startIndex
      while index < record.endIndex {
        guard let space = record[index...].firstIndex(of: 0x20),
              let length = Int(String(decoding: record[index..<space], as: UTF8.self)),
              length > space - index + 1,
              index + length <= record.endIndex,
              record[index + length - 1] == 0x0A else { throw GitBackupTarError.invalidArchive }
        let body = record[(space + 1)..<(index + length - 1)]
        guard let equals = body.firstIndex(of: 0x3D) else { throw GitBackupTarError.invalidArchive }
        let keyword = String(decoding: body[body.startIndex..<equals], as: UTF8.self)
        let value = String(decoding: body[(equals + 1)...], as: UTF8.self)
        switch keyword {
        case "path":
          values.path = value.isEmpty ? nil : value
        case "size":
          guard value.isEmpty || Int(value).map({ $0 >= 0 }) == true else { throw GitBackupTarError.invalidArchive }
          values.size = Int(value)
        default:
          break
        }
        index += length
      }
      if isGlobal { global = values } else { local = values }
    }
  }

  // MARK: Shared checks

  /// A symlink at any ancestor (`.git/objects` → `../../outside`, or one that stays inside) must not receive the entry.
  private static func assertNoSymlinkAncestor(path: String, destination: URL, fileManager: FileManager) throws {
    let parts = path.split(separator: "/").map(String.init)
    guard !parts.isEmpty else { throw GitBackupTarError.unsafePath(path) }
    var relative: [String] = []
    for part in parts.dropLast() {
      relative.append(part)
      let current = relative.joined(separator: "/")
      let url = destination.appendingPathComponent(current)
      do {
        _ = try fileManager.destinationOfSymbolicLink(atPath: url.path)
      } catch {
        // readlink on a normal file is EINVAL. A missing ancestor is absence (READ-2).
        if VaultMissingFile.matches(error) || notASymlink(error) { continue }
        throw error
      }
      throw GitBackupTarError.symbolicLink(current)
    }
  }

  /// `destinationOfSymbolicLink` on a file or directory: Cocoa file-read-unknown over POSIX EINVAL.
  private static func notASymlink(_ error: Error) -> Bool {
    let ns = error as NSError
    guard ns.domain == NSCocoaErrorDomain, ns.code == CocoaError.fileReadUnknown.rawValue,
          let underlying = ns.userInfo[NSUnderlyingErrorKey] as? NSError else { return false }
    return underlying.domain == NSPOSIXErrorDomain && underlying.code == Int(EINVAL)
  }

  /// True when `path` exists. A missing path is absence (READ-2); any other stat error is thrown.
  private static func pathExists(_ path: String, fileManager: FileManager) throws -> Bool {
    do {
      _ = try fileManager.attributesOfItem(atPath: path)
      return true
    } catch {
      if VaultMissingFile.matches(error) { return false }
      throw error
    }
  }

  /// Refuses a component Windows reserves: a device-name stem (`CON`, `aux.md`) in any case, or a
  /// trailing dot or space. The names are the generated list `GitBackupReservedNames`.
  static func assertPortableName(_ path: String) throws {
    for part in path.split(separator: "/") {
      let stem = part.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
      let trailing = part.last.map { GitBackupReservedNames.trailing.contains($0) } ?? false
      if GitBackupReservedNames.stems.contains(stem.lowercased()) || trailing {
        throw GitBackupTarError.reservedName(path)
      }
    }
  }

  /// The entry path without a leading `./` or trailing `/`, refused unless it is `.git` or inside it.
  /// The decision is the TypeScript bundle. A call before `installRuntime` fails.
  private static func gitEntryPath(_ raw: String) throws -> String {
    let record = stringRecord(callString("entryPath", [raw]))
    if let outside = record["outside"] { throw GitBackupTarError.unsafePath(outside) }
    guard let path = record["path"] else { preconditionFailure("git backup paths entryPath returned \(record)") }
    return path
  }

  /// Records `path` in this extract's case fold. A case collision throws.
  private static func claimCase(session: String, path: String) throws {
    let text = callString("claimCase", [session, path])
    if text.isEmpty { return }
    let record = stringRecord(text)
    guard let seen = record["seen"], let other = record["other"] else {
      preconditionFailure("git backup paths claimCase returned \(text)")
    }
    throw GitBackupTarError.caseCollision(seen, other)
  }

  /// Drops an extract's case fold. A missing runtime has nothing recorded.
  private static func forgetCaseSession(_ session: String) {
    installedRuntime.withLock { installed in
      guard let installed else { return }
      _ = installed.call("forget", [JSBundleArgument.string(session)])
    }
  }

  private static func callString(_ method: String, _ arguments: [String]) -> String {
    let result = installedRuntime.withLock { installed -> Result<JSBundleValue, JSBundleFailure> in
      guard let installed else { preconditionFailure("no JavaScript runtime is installed for git backup paths") }
      return installed.call(method, arguments.map(JSBundleArgument.string))
    }
    switch result {
    case let .success(value):
      guard let text = value.stringValue else { preconditionFailure("git backup paths \(method) returned \(value)") }
      return text
    case let .failure(failure):
      preconditionFailure("git backup paths \(method) failed: \(failure)")
    }
  }

  private static func stringRecord(_ text: String) -> [String: String] {
    guard let data = text.data(using: .utf8) else { preconditionFailure("git backup paths returned non-utf8") }
    let value: Any
    do {
      value = try JSONSerialization.jsonObject(with: data)
    } catch {
      preconditionFailure("git backup paths returned \(text): \(error)")
    }
    guard let object = value as? [String: Any] else { preconditionFailure("git backup paths returned \(text)") }
    var record: [String: String] = [:]
    for (key, item) in object {
      guard let item = item as? String else { preconditionFailure("git backup paths returned \(text)") }
      record[key] = item
    }
    return record
  }

  private static func ustarPath(_ header: Data) -> String {
    let name = field(header, start: 0, length: 100)
    let prefix = field(header, start: 345, length: 155)
    return prefix.isEmpty ? name : "\(prefix)/\(name)"
  }

  private static func field(_ data: Data, start: Int, length: Int) -> String {
    let lower = data.startIndex + start
    guard start >= 0, length > 0, lower + length <= data.endIndex else { return "" }
    let bytes = data[lower..<(lower + length)].prefix { $0 != 0 }
    return String(bytes: bytes, encoding: .utf8) ?? ""
  }

  /// The octal number in a header field; nil when the field holds anything else.
  private static func octal(_ data: Data, start: Int, length: Int) -> Int? {
    let text = field(data, start: start, length: length).trimmingCharacters(in: .whitespaces)
    if text.isEmpty { return 0 }
    return Int(text, radix: 8).flatMap { $0 >= 0 ? $0 : nil }
  }
}
