import Foundation

/// The device locale settings the web view's Intl cannot see (D4, L10N-4/5/6): WKWebView takes the
/// hour cycle and week start from the language only, so a 24-hour-time or Monday-first user would
/// get the language default. src/domain/appLocale.ts turns these into `-u-hc-` and `-u-fw-`.
enum PoutineLocalePreferences {
  static func payload(locale: Locale = .current, calendar: Calendar = .current) -> [String: Any] {
    var payload: [String: Any] = [
      "tag": locale.identifier,
      "firstWeekday": calendar.firstWeekday,
    ]
    if let hourCycle = hourCycle(locale: locale) { payload["hourCycle"] = hourCycle }
    return payload
  }

  /// `h23` or `h12` from the locale's preferred hour pattern (the "j" skeleton), which follows the
  /// Settings > General > Date & Time "24-Hour Time" toggle.
  static func hourCycle(locale: Locale) -> String? {
    guard let pattern = DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: locale) else { return nil }
    let symbols = pattern.filter { "HhKk".contains($0) }
    if symbols.contains("H") || symbols.contains("k") { return "h23" }
    if symbols.contains("h") || symbols.contains("K") { return "h12" }
    return nil
  }
}
