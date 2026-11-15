import Foundation

/// The one native rule for a local calendar day as a date key (`YYYY-MM-DD`, what TS `dateKeys.ts` writes): the Gregorian
/// calendar in the device's time zone, whatever calendar the device is set to. `Calendar.current` follows the device
/// calendar, so on a Buddhist-calendar device it counts the year 2569 and on a Japanese one the year 0008; a task's due
/// date or a paper's date written that way is a valid date key that syncs wrong.
public enum LocalDateKey {
  private static func gregorian(_ timeZone: TimeZone) -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    calendar.locale = Locale(identifier: "en_US_POSIX")
    return calendar
  }

  /// The day `date` falls on in `timeZone`.
  public static func string(from date: Date, timeZone: TimeZone = .current) -> String {
    let parts = gregorian(timeZone).dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  /// The start of the day `key` names in `timeZone`; nil unless `key` is a real date written `YYYY-MM-DD`.
  public static func date(from key: String, timeZone: TimeZone = .current) -> Date? {
    let parts = key.split(separator: "-", omittingEmptySubsequences: false)
    guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
          let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]) else { return nil }
    let calendar = gregorian(timeZone)
    guard let date = calendar.date(from: DateComponents(year: year, month: month, day: day)) else { return nil }
    let back = calendar.dateComponents([.year, .month, .day], from: date)
    return back.year == year && back.month == month && back.day == day ? date : nil
  }
}
