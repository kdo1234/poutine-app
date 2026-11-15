import Foundation

/// "No such file" as a platform code, not a localized message (READ-2). The WebView decides
/// absent vs unreadable from a rejected read: only absent may lead to defaults or a
/// create-if-absent write. Foundation's `localizedDescription` follows the device language,
/// so a native vault read rejects a missing file with this code (`ErrorCode.enoent` in PoutineVault;
/// Capacitor copies it onto the JS error, read by `isMissingFileError` in
/// `src/services/vaultFileRead.ts`), the POSIX name Node's fs uses on the desktop.
public enum VaultMissingFile {
  public static let code = "ENOENT"

  /// True only when `error` says the file does not exist: Cocoa's no-such-file errors or a
  /// POSIX ENOENT (also as the underlying error). Permission, I/O, encoding and containment
  /// errors are false — the file may exist, so its answer is unknown.
  public static func matches(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == NSCocoaErrorDomain,
       nsError.code == CocoaError.Code.fileReadNoSuchFile.rawValue || nsError.code == CocoaError.Code.fileNoSuchFile.rawValue {
      return true
    }
    if nsError.domain == NSPOSIXErrorDomain, nsError.code == Int(ENOENT) { return true }
    if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? Error { return matches(underlying) }
    return false
  }
}
