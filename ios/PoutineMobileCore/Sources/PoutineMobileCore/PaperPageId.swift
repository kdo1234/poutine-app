import Foundation
import PoutineSyncCore
import Security

/// A new paper id, the same shape as `createPageIdForTime` (`src/domain/references.ts`):
/// `paper_<local yymmdd_hhmmss>_<4 base36>`. The random part is `randomIdText`
/// (`src/domain/ids.ts`): crypto bytes, rejection-sampled so a byte past the last
/// whole multiple of the alphabet is redrawn. This only mints. Stored ids stay
/// on the existing path check (`VaultPathContainment.isSafeIdentifier`).
public enum PaperPageId: Sendable {
  static let alphabet = Array("0123456789abcdefghijklmnopqrstuvwxyz")
  /// 256 minus `256 % alphabet.count` (252 for base36).
  static var acceptLimit: Int { 256 - (256 % alphabet.count) }

  public static func minted(at date: Date) -> String {
    "\(VaultObjectDirectories.idStart("paper"))\(localStamp(date))_\(base36(length: 4, nextBatch: secureBatch))"
  }

  static func localGregorian(timeZone: TimeZone = .current) -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.locale = Locale(identifier: "en_US_POSIX")
    calendar.timeZone = timeZone
    return calendar
  }

  /// `localCompactDateTime(date, '_')`: local Gregorian `yymmdd_hhmmss`.
  static func localStamp(_ date: Date, calendar: Calendar = localGregorian()) -> String {
    let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
    func two(_ value: Int) -> String { String(format: "%02d", value) }
    let year = parts.year ?? 0
    return "\(two((year % 100 + 100) % 100))\(two(parts.month ?? 0))\(two(parts.day ?? 0))_\(two(parts.hour ?? 0))\(two(parts.minute ?? 0))\(two(parts.second ?? 0))"
  }

  /// `length` base36 characters. `nextBatch` is asked for `remaining + 8` bytes,
  /// matching `randomIdText`.
  static func base36(length: Int, nextBatch: (Int) -> [UInt8]) -> String {
    var text = ""
    text.reserveCapacity(length)
    while text.count < length {
      for byte in nextBatch(length - text.count + 8) {
        guard text.count < length, Int(byte) < acceptLimit else { continue }
        text.append(alphabet[Int(byte) % alphabet.count])
      }
    }
    return text
  }

  static func secureBatch(count: Int) -> [UInt8] {
    var bytes = [UInt8](repeating: 0, count: count)
    let status = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
    precondition(status == errSecSuccess, "SecRandomCopyBytes failed (\(status))")
    return bytes
  }
}
