import Foundation

/// STORE-10: a timestamp written to a vault file or synced store is an ISO 8601
/// UTC string with milliseconds, as JavaScript's `toISOString()` writes it
/// ("2026-10-13T05:55:29.123Z"). Readers refuse any other form, a whole-second one too (B7).
/// The formatter truncates to a millisecond before formatting, so a fraction in
/// the last half-millisecond of a second is not rounded up to the next second.
public enum UtcTimestamp {
  /// `date` with its sub-millisecond fraction dropped (toward zero), the way
  /// JavaScript stores a Date.
  public static func millisecondDate(_ date: Date) -> Date {
    let milliseconds = (date.timeIntervalSince1970 * 1000).rounded(.towardZero)
    return Date(timeIntervalSince1970: milliseconds / 1000)
  }

  public static func string(from date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    return formatter.string(from: millisecondDate(date))
  }

  /// Whole-second ISO 8601 UTC. Git commit times and OS file times use this
  /// through `GitTime` and `OsTime`, not the vault millisecond form.
  public static func wholeSecondString(from date: Date) -> String {
    let whole = Date(timeIntervalSince1970: date.timeIntervalSince1970.rounded(.towardZero))
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    return formatter.string(from: whole)
  }

  /// Parses a timestamp with fractional seconds; nil for a whole-second or any other form.
  public static func date(from string: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    fractional.timeZone = TimeZone(secondsFromGMT: 0)
    return fractional.date(from: string)
  }

  /// JSON date encoding that writes milliseconds.
  public static let encodingStrategy: JSONEncoder.DateEncodingStrategy = .custom { date, encoder in
    var container = encoder.singleValueContainer()
    try container.encode(UtcTimestamp.string(from: date))
  }

  /// JSON date decoding that reads milliseconds only.
  public static let decodingStrategy: JSONDecoder.DateDecodingStrategy = .custom { decoder in
    let container = try decoder.singleValueContainer()
    let text = try container.decode(String.self)
    guard let date = UtcTimestamp.date(from: text) else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Expected an ISO 8601 timestamp, got \(text).")
    }
    return date
  }
}

/// A git commit timestamp: whole Unix seconds. Not a vault `UtcTimestamp`
/// (STORE-10 excludes git times by this type, not by an allowlist).
public struct GitTime: Equatable, Sendable, Hashable {
  public let secondsSince1970: Int64

  public init(secondsSince1970: Int64) {
    self.secondsSince1970 = secondsSince1970
  }

  public var date: Date { Date(timeIntervalSince1970: TimeInterval(secondsSince1970)) }

  /// Whole-second ISO 8601 UTC, the precision git records.
  public var iso8601: String { UtcTimestamp.wholeSecondString(from: date) }
}

/// An OS-sourced time (a file modification time, a keychain last-seen). Not a
/// vault `UtcTimestamp` (STORE-10 excludes it by this type).
public struct OsTime: Equatable, Sendable, Hashable {
  public let date: Date

  public init(_ date: Date) {
    self.date = date
  }

  /// Whole-second ISO 8601 UTC.
  public var iso8601: String { UtcTimestamp.wholeSecondString(from: date) }
}
