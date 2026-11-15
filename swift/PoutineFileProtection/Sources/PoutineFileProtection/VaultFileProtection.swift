import Foundation

/// The one owner of the Data Protection class and the POSIX permissions Poutine gives a file or
/// folder (N6, concern `file-protection`): no other Swift file names `.protectionKey`,
/// `.posixPermissions` or a protection class. Every apply throws, so a failed protection write
/// surfaces at the caller instead of leaving a file silently unprotected.
///
/// Vault encryption at rest, v1 (docs/vault-encryption-design.md, option O1): on iOS and watchOS
/// every vault file and folder, and every app-private store (capture outboxes, transcript
/// journals, the listening log), carries `completeUntilFirstUserAuthentication`: content is
/// encrypted while the device is off or has not been unlocked since boot, and stays readable in
/// the background afterwards, which LAN sync, background fetch and Lock Screen capture require.
/// On macOS per-file Data Protection does not exist; FileVault owns at-rest protection, so the
/// `.protected` item is a no-op there. POSIX permissions apply on every platform.
public enum VaultFileProtection {
  /// What a file or folder is, which decides its protection.
  public enum Item: Sendable {
    /// A vault item or app-private store: the Data Protection class where it is enforced.
    case protected
    /// Readable and writable by the owner only: 0700 for a folder, 0600 for a file (pairing
    /// trust, device keys, a backup item made removable).
    case ownerOnly
    /// Readable by every local user: 0755 for a folder, 0644 for a file (an unpacked archive).
    case readable
  }

  /// The Data Protection class of `.protected` items.
  public static let protectionType: FileProtectionType = .completeUntilFirstUserAuthentication

  /// True when the current platform enforces per-file Data Protection.
  public static var isEnforced: Bool {
    #if os(iOS) || os(watchOS)
    return true
    #else
    return false
    #endif
  }

  /// The attributes `item` sets. Platform-independent so tests can assert the intended class even
  /// where enforcement is a no-op; `apply` and `creationAttributes` skip `.protected` off iOS.
  public static func attributes(_ item: Item, isDirectory: Bool) -> [FileAttributeKey: Any] {
    switch item {
    case .protected: [.protectionKey: protectionType]
    case .ownerOnly: [.posixPermissions: isDirectory ? 0o700 : 0o600]
    case .readable: [.posixPermissions: isDirectory ? 0o755 : 0o644]
    }
  }

  /// Attributes for `FileManager.createDirectory` / `createFile`, or nil when there is nothing
  /// to set (`.protected` where Data Protection is not enforced).
  public static func creationAttributes(_ item: Item, isDirectory: Bool) -> [FileAttributeKey: Any]? {
    if item == .protected, !isEnforced { return nil }
    return attributes(item, isDirectory: isDirectory)
  }

  /// `creationAttributes(.protected, …)`: the class does not depend on file or folder.
  public static var creationAttributes: [FileAttributeKey: Any]? {
    creationAttributes(.protected, isDirectory: false)
  }

  /// `Data.write` options for an atomic write of a `.protected` file: the class is set by the
  /// write itself where it is enforced.
  public static var atomicWriteOptions: Data.WritingOptions {
    isEnforced ? [.atomic, .completeFileProtectionUntilFirstUserAuthentication] : [.atomic]
  }

  /// Applies `item` to the file or folder at `url`. Throws when the attributes cannot be set (the
  /// item is missing, or the volume refuses them). `.protected` is a no-op where it is not enforced.
  public static func apply(_ item: Item = .protected, to url: URL, fileManager: FileManager = .default) throws {
    if item == .protected, !isEnforced { return }
    var isDirectory: ObjCBool = false
    guard fileManager.fileExists(atPath: url.path, isDirectory: &isDirectory) else {
      throw CocoaError(.fileNoSuchFile, userInfo: [NSFilePathErrorKey: url.path])
    }
    try fileManager.setAttributes(attributes(item, isDirectory: isDirectory.boolValue), ofItemAtPath: url.path)
  }

  /// The core.filemode probe `git init` makes (R13): does the volume holding `directory` keep a
  /// file's executable bit? A random-named probe file is made executable and back, then removed;
  /// FAT, exFAT and some network shares answer no. electron/gitCommand.ts makes the same probe.
  public static func volumeKeepsExecutableBit(in directory: URL, fileManager: FileManager = .default) throws -> Bool {
    let probe = directory.appendingPathComponent("config.filemode-probe-\(UUID().uuidString)")
    guard VaultFileAccess.createFile(atPath: probe.path, contents: nil, attributes: [.posixPermissions: 0o600], fileManager: fileManager) else {
      throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: probe.path])
    }
    let keeps = Result<Bool, any Error> {
      try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: probe.path)
      let executable = try ownerExecutable(probe, fileManager: fileManager)
      try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: probe.path)
      return try executable && !ownerExecutable(probe, fileManager: fileManager)
    }
    try fileManager.removeItem(at: probe)
    return try keeps.get()
  }

  private static func ownerExecutable(_ url: URL, fileManager: FileManager) throws -> Bool {
    let mode = try fileManager.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int ?? 0
    return mode & 0o100 != 0
  }

  /// Applies `.protected` to `root` and everything beneath it, including `.git` (the object store
  /// holds full vault history and needs the same class). Used after libgit2 checkouts, which
  /// materialize files without per-file attributes. Every item is attempted; the first failure
  /// is thrown after the walk.
  ///
  /// `applyToItem` is an injectable seam for unit tests; production callers leave it nil.
  public static func applyRecursively(
    toVaultAt root: URL,
    fileManager: FileManager = .default,
    applyToItem: ((URL) throws -> Void)? = nil
  ) throws {
    guard applyToItem != nil || isEnforced else { return }
    let applyItem = applyToItem ?? { try Self.apply(.protected, to: $0, fileManager: fileManager) }
    var firstError: (any Error)?
    func attempt(_ url: URL) {
      do { try applyItem(url) } catch { firstError = firstError ?? error }
    }
    attempt(root)
    let enumerator = fileManager.enumerator(at: root, includingPropertiesForKeys: nil, options: [])
    while let item = enumerator?.nextObject() as? URL {
      attempt(item)
    }
    if let firstError { throw firstError }
  }
}
