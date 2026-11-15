import Foundation
import PoutineCapture
import PoutineSyncCore

public enum DigitalPaperRowType: String, Codable, CaseIterable, Sendable {
  case task
  case note
}

/// Paper page layout subtype. `grid` is the classic column/row table; `freeform`
/// is a single unconstrained canvas whose structure comes from user-created
/// regions (`DigitalInkRegion`). Absent in persisted data means `grid`, so all
/// pre-freeform pages parse unchanged.
public enum DigitalPaperLayout: String, Codable, CaseIterable, Sendable {
  case grid
  case freeform
}

/// The semantic attribute a freeform region contributes to its group's object.
/// Mirrors the grid table's cell semantics so region groups can project onto
/// the existing `PaperRow` pipeline unchanged. `.sketch` keeps ink as ink and
/// never projects.
public enum DigitalRegionAttribute: String, Codable, CaseIterable, Sendable {
  case title
  case body
  case assignee
  case dueDate
  case urgent
  case sketch

  /// The grid cell key this attribute projects to (nil for `.sketch`).
  public var projectedCellKey: DigitalPaperCellKey? {
    switch self {
    case .title: return .title
    case .body: return .body
    case .assignee: return .assignee
    case .dueDate: return .dueDate
    case .urgent: return .urgent
    case .sketch: return nil
    }
  }
}

public enum DigitalPaperTitleBodySource: String, Codable, Sendable {
  case ocr
  case model
}

public func digitalPageGeneratedTitleBodyPrompt(rawText: String, rowType _: DigitalPaperRowType) -> String {
  return """
  Improve the grammar and punctuation of the input if useful.
  Output only the improved input text.
  Do not add commentary, explanation, labels, quotes, bullets, prefixes, suffixes, or feedback.
  If no improvement is needed, output the input exactly.

  Input:
  \(rawText)
  """
}

public let digitalPageNoExtractedTextPlaceholder = "—"

public func digitalPageExtractedTextOrPlaceholder(_ rawText: String) -> String {
  let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
  return text.isEmpty ? digitalPageNoExtractedTextPlaceholder : text
}

public func digitalPageUrgentFallbackExtractedText(hasInk: Bool) -> String? {
  hasInk ? "Y" : nil
}

public func digitalPageAssigneeFallbackExtractedText(hasInk: Bool) -> String? {
  hasInk ? "X" : nil
}

/// Mirror of `currentUserReferencePersonId` in `src/domain/references.ts`
/// (shared/contracts/person/self-alias-cases.json).
///
/// Returns `currentUserId` when the assignee text is the self-reference "me" or "i"
/// after trimming and a locale-invariant lowercase (`lowercased(with: nil)`, the same
/// mapping as JavaScript `toLowerCase()`). `lowercased()` would follow `Locale.current`,
/// so Turkish "I" would become "ı" and miss. Returns nil when the input is not a
/// self-reference or no current user is configured.
public func digitalPageCurrentUserAliasPersonId(_ value: String, currentUserId: String) -> String? {
  guard !currentUserId.isEmpty else { return nil }
  let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(with: nil)
  return (normalized == "me" || normalized == "i") ? currentUserId : nil
}

public func digitalPageSemanticText(_ value: String) -> String {
  let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
  return text == digitalPageNoExtractedTextPlaceholder ? "" : text
}

public func digitalPageTaskSingleLineText(_ value: String) -> String {
  value
    .components(separatedBy: .newlines)
    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }
    .joined(separator: " ")
}

public struct DigitalPaperDueDateNormalization: Equatable, Sendable {
  public var dueDate: String?
  public var reason: String

  public init(dueDate: String? = nil, reason: String) {
    self.dueDate = dueDate
    self.reason = reason
  }
}

/// Weeks are Monday-based and weekdays are read by their Gregorian number, so the
/// result does not depend on the calendar's `firstWeekday` or locale. The caller
/// passes the calendar (and so the time zone) explicitly; there is no default.
public func digitalPageNormalizeDueDatePhrase(_ phrase: String, currentDate: Date, calendar inputCalendar: Calendar) -> DigitalPaperDueDateNormalization {
  let raw = phrase.trimmingCharacters(in: dateWhitespace)
  guard !raw.isEmpty else { return DigitalPaperDueDateNormalization(reason: "missing evidence") }
  // Per-word expansion: "fri" → "friday", "tod" → "today", and Levenshtein
  // fuzzy-correct typos like "frday" → "friday" so the downstream regexes
  // (which match only canonical full names) work for abbreviations too.
  let text = expandDateAbbreviations(raw.lowercased())
  var calendar = inputCalendar
  calendar.timeZone = inputCalendar.timeZone
  let anchor = startOfLocalDay(currentDate, calendar: calendar)

  if let value = firstMatch(text, #"\b(\d{4}-\d{2}-\d{2})\b"#) {
    return DigitalPaperDueDateNormalization(dueDate: value, reason: "explicit iso date")
  }

  let monthNames = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
  if let match = firstMatchGroups(text, #"\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s*(\d{4}))?\b"#),
     let month = monthNames.firstIndex(of: match[0]),
     let day = Int(match[1]) {
    let year = match.count > 2 ? (Int(match[2]) ?? calendar.component(.year, from: anchor)) : calendar.component(.year, from: anchor)
    if let parsed = date(year: year, month: month + 1, day: day, calendar: calendar) {
      return DigitalPaperDueDateNormalization(dueDate: localDateKey(parsed, calendar: calendar), reason: "explicit month date")
    }
  }

  if let match = firstMatchGroups(text, #"\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+of\s+(january|february|march|april|may|june|july|august|september|october|november|december)(?:,\s*(\d{4}))?\b"#),
     let day = Int(match[0]),
     let month = monthNames.firstIndex(of: match[1]) {
    let year = match.count > 2 ? (Int(match[2]) ?? calendar.component(.year, from: anchor)) : calendar.component(.year, from: anchor)
    if let parsed = date(year: year, month: month + 1, day: day, calendar: calendar) {
      return DigitalPaperDueDateNormalization(dueDate: localDateKey(parsed, calendar: calendar), reason: "explicit day-of-month date")
    }
  }

  if text.range(of: #"\b(today|end of today|eod|cob)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(anchor, calendar: calendar), reason: "today")
  }
  if text.range(of: #"\btomorrow\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(addDays(anchor, 1, calendar: calendar), calendar: calendar), reason: "tomorrow")
  }
  if let daysText = firstMatch(text, #"\bin\s+(\d{1,2})\s+days?\b"#), let days = Int(daysText), (0...31).contains(days) {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(addDays(anchor, days, calendar: calendar), calendar: calendar), reason: "\(days) calendar days")
  }
  if text.range(of: #"\b(in a week|within a week)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(addDays(anchor, 7, calendar: calendar), calendar: calendar), reason: "seven calendar days")
  }
  if text.range(of: #"\b(early next week)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(weekdayInNextWeek(anchor, weekday: 2, calendar: calendar), calendar: calendar), reason: "early next week -> next Monday")
  }
  if text.range(of: #"\b(mid next week|middle of next week)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(weekdayInNextWeek(anchor, weekday: 4, calendar: calendar), calendar: calendar), reason: "mid next week -> next Wednesday")
  }
  if text.range(of: #"\b(late next week)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(weekdayInNextWeek(anchor, weekday: 6, calendar: calendar), calendar: calendar), reason: "late next week -> next Friday")
  }

  let weekdays = ["sunday": 1, "monday": 2, "tuesday": 3, "wednesday": 4, "thursday": 5, "friday": 6, "saturday": 7]
  if let match = firstMatchGroups(text, #"\b(?:(next|this)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+(?:of\s+)?(this|next)\s+week)?\b"#),
     match.count >= 2,
     let weekday = weekdays[match[1]] {
    let qualifier = match.count > 2 && !match[2].isEmpty ? match[2] : match[0]
    let date = qualifier == "next" ? weekdayInNextWeek(anchor, weekday: weekday, calendar: calendar) : thisWeekday(anchor, weekday: weekday, calendar: calendar)
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(date, calendar: calendar), reason: "\(qualifier == "next" ? "next" : "this") \(match[1])")
  }

  if text.range(of: #"\b(this weekend|by this weekend|over the weekend)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(thisWeekday(anchor, weekday: 1, calendar: calendar), calendar: calendar), reason: "this weekend -> coming Sunday")
  }
  if text.range(of: #"\b(next weekend|by next weekend)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(addDays(thisWeekday(anchor, weekday: 1, calendar: calendar), 7, calendar: calendar), calendar: calendar), reason: "next weekend -> Sunday of next week")
  }
  if text.range(of: #"\b(this week|end of this week|by the end of the week|end of the week)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(thisWeekday(anchor, weekday: 6, calendar: calendar), calendar: calendar), reason: "this week -> coming Friday")
  }
  if text.range(of: #"\b(next week|by next week|end of next week|by the end of next week)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(addDays(thisWeekday(anchor, weekday: 6, calendar: calendar), 7, calendar: calendar), calendar: calendar), reason: "next week -> end of next week")
  }
  if text.range(of: #"\b(end of this month|by the end of the month|end of the month)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(endOfMonth(anchor, calendar: calendar), calendar: calendar), reason: "end of month")
  }
  if text.range(of: #"\b(next month|by next month|end of next month|by the end of next month)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(dueDate: localDateKey(endOfMonth(anchor, monthOffset: 1, calendar: calendar), calendar: calendar), reason: "end of next month")
  }

  if let dayText = firstMatch(text, #"\b(?:on|by)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b"#), let day = Int(dayText) {
    let components = calendar.dateComponents([.year, .month], from: anchor)
    if let year = components.year, let month = components.month, let parsed = date(year: year, month: month, day: day, calendar: calendar) {
      if calendar.component(.month, from: parsed) == month && parsed >= anchor {
        return DigitalPaperDueDateNormalization(dueDate: localDateKey(parsed, calendar: calendar), reason: "day-of-month in current month")
      }
    }
    return DigitalPaperDueDateNormalization(reason: "ambiguous day-of-month")
  }

  if text.range(of: #"\b(soon|asap|very soon|next few days|end of sprint)\b"#, options: .regularExpression) != nil {
    return DigitalPaperDueDateNormalization(reason: "vague timing")
  }
  return DigitalPaperDueDateNormalization(reason: "unresolved evidence")
}

public func digitalPageDueDateDisplayText(_ dueDate: String, calendar inputCalendar: Calendar = .current, locale: Locale = .current) -> String {
  var calendar = inputCalendar
  calendar.timeZone = inputCalendar.timeZone
  guard let parsed = parseLocalDateKey(dueDate, calendar: calendar) else { return dueDate }
  let formatter = DateFormatter()
  formatter.calendar = calendar
  formatter.timeZone = calendar.timeZone
  formatter.locale = locale
  // D3: the locale orders the parts ("Fri, May 22, 26" en_US, "Fri, 22 May 26" en_GB).
  formatter.setLocalizedDateFormatFromTemplate("EEEMMMdyy")
  return formatter.string(from: parsed)
}

public func digitalPageUrgentValue(_ value: String) -> Bool {
  let normalized = digitalPageSemanticText(value).lowercased()
  return ["t", "✓", "✔", "y", "x", "yes"].contains(normalized)
}

public func digitalPageUrgentNoValue(_ value: String) -> Bool {
  let normalized = digitalPageSemanticText(value).lowercased()
  return ["n", "no"].contains(normalized)
}

// Exact short-form → canonical mappings ("fri" → "friday"). Applied per-word.
// The shared table is shared/contracts/dates/abbreviations.json. This compiled
// copy must match it; DateAbbreviationContractTests fails when it does not.
let dateKeywordAbbreviations: [String: String] = [
  "tod": "today",
  "ton": "today",
  "tou": "today",
  "tow": "today",
  "tom": "tomorrow",
  "sun": "sunday",
  "mon": "monday",
  "tue": "tuesday",
  "tues": "tuesday",
  "wed": "wednesday",
  "thu": "thursday",
  "thur": "thursday",
  "thurs": "thursday",
  "fri": "friday",
  "sat": "saturday",
]

// Canonical keyword set for Levenshtein-based typo correction. The shared table is
// shared/contracts/dates/fuzzy-keywords.json; DateAbbreviationContractTests fails
// when this compiled copy does not match it.
let fuzzyDateKeywords: [String] = [
  "today", "tomorrow",
  "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
]

/// Expand date abbreviations and likely-typos per-word so a downstream
/// regex-based normalizer sees only canonical forms. Mirrors
/// `expandDateAbbreviations` in `src/domain/slashDates.ts`.
/// The whitespace a due phrase is split and trimmed on; the same set as `dateWhitespaceClass` in
/// src/domain/slashDates.ts (shared/contracts/dates/due-phrases.json pins both).
private let dateWhitespace = CharacterSet(charactersIn: " \t\n\u{0B}\u{0C}\r\u{A0}")

private func expandDateAbbreviations(_ text: String) -> String {
  // Split preserving whitespace blocks so the surrounding context (e.g. "by",
  // "next", "of") that downstream regexes depend on is not collapsed.
  guard let regex = SurfacedMobileFailure.optional("mobile.digital_paper_page.ns_regular_expression", { try NSRegularExpression(pattern: #"([ \t\n\x{0B}\f\r\x{A0}]+)"#) }) else { return text }
  let nsText = text as NSString
  var tokens: [String] = []
  var cursor = 0
  let range = NSRange(location: 0, length: nsText.length)
  regex.enumerateMatches(in: text, range: range) { match, _, _ in
    guard let match = match else { return }
    if match.range.location > cursor {
      tokens.append(nsText.substring(with: NSRange(location: cursor, length: match.range.location - cursor)))
    }
    tokens.append(nsText.substring(with: match.range))
    cursor = match.range.location + match.range.length
  }
  if cursor < nsText.length {
    tokens.append(nsText.substring(with: NSRange(location: cursor, length: nsText.length - cursor)))
  }
  return tokens.map { token -> String in
    if token.isEmpty || token.unicodeScalars.allSatisfy({ dateWhitespace.contains($0) }) { return token }
    let lower = token.lowercased()
    guard lower.allSatisfy({ $0.isLetter && $0.isASCII }) else { return token }
    if let abbreviation = dateKeywordAbbreviations[lower] { return abbreviation }
    if fuzzyDateKeywords.contains(lower) { return lower }
    if let fuzzy = fuzzyDateKeyword(lower) { return fuzzy }
    return token
  }.joined()
}

private func fuzzyDateKeyword(_ value: String) -> String? {
  guard !value.isEmpty, value.allSatisfy({ $0.isLetter && $0.isASCII }) else { return nil }
  var best: (keyword: String, distance: Int)?
  for keyword in fuzzyDateKeywords {
    let distance = levenshteinDistance(value, keyword)
    if best.map({ distance < $0.distance }) ?? true {
      best = (keyword: keyword, distance: distance)
    }
  }
  guard let pick = best else { return nil }
  let maxDistance = value.count <= 4 ? 1 : 2
  return pick.distance <= maxDistance ? pick.keyword : nil
}

private func levenshteinDistance(_ left: String, _ right: String) -> Int {
  let l = Array(left)
  let r = Array(right)
  var previous = Array(0...r.count)
  var current = Array(repeating: 0, count: r.count + 1)
  for i in 1...max(l.count, 1) {
    if i > l.count { break }
    current[0] = i
    for j in 1...r.count {
      let substitutionCost = l[i - 1] == r[j - 1] ? 0 : 1
      current[j] = min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + substitutionCost
      )
    }
    previous = current
  }
  return previous[r.count]
}

private func firstMatch(_ text: String, _ pattern: String) -> String? {
  firstMatchGroups(text, pattern)?.first
}

private func firstMatchGroups(_ text: String, _ pattern: String) -> [String]? {
  guard let regex = SurfacedMobileFailure.optional("mobile.digital_paper_page.ns_regular_expression_2", { try NSRegularExpression(pattern: pattern) }) else { return nil }
  let range = NSRange(text.startIndex..<text.endIndex, in: text)
  guard let match = regex.firstMatch(in: text, range: range), match.numberOfRanges > 1 else { return nil }
  return (1..<match.numberOfRanges).map { index in
    guard let range = Range(match.range(at: index), in: text) else { return "" }
    return String(text[range])
  }
}

private func date(year: Int, month: Int, day: Int, calendar: Calendar) -> Date? {
  calendar.date(from: DateComponents(year: year, month: month, day: day))
}

private func startOfLocalDay(_ date: Date, calendar: Calendar) -> Date {
  calendar.startOfDay(for: date)
}

private func addDays(_ date: Date, _ days: Int, calendar: Calendar) -> Date {
  calendar.date(byAdding: .day, value: days, to: date) ?? date
}

private func endOfMonth(_ date: Date, monthOffset: Int = 0, calendar: Calendar) -> Date {
  let components = calendar.dateComponents([.year, .month], from: date)
  guard let year = components.year, let month = components.month else { return date }
  let startOfNextMonth = calendar.date(from: DateComponents(year: year, month: month + monthOffset + 1, day: 1)) ?? date
  return addDays(startOfNextMonth, -1, calendar: calendar)
}

private func thisWeekday(_ anchor: Date, weekday: Int, calendar: Calendar) -> Date {
  let currentWeekday = calendar.component(.weekday, from: anchor)
  let days = (weekday - currentWeekday + 7) % 7
  return addDays(anchor, days, calendar: calendar)
}

private func weekdayInNextWeek(_ anchor: Date, weekday: Int, calendar: Calendar) -> Date {
  let nextMondayOffset = {
    let offset = (2 - calendar.component(.weekday, from: anchor) + 7) % 7
    return offset == 0 ? 7 : offset
  }()
  let offsetFromMonday = (weekday - 2 + 7) % 7
  return addDays(anchor, nextMondayOffset + offsetFromMonday, calendar: calendar)
}

private func localDateKey(_ date: Date, calendar: Calendar) -> String {
  let components = calendar.dateComponents([.year, .month, .day], from: date)
  return "\(components.year ?? 0)-\(String(format: "%02d", components.month ?? 0))-\(String(format: "%02d", components.day ?? 0))"
}

private func parseLocalDateKey(_ value: String, calendar: Calendar) -> Date? {
  let parts = value.split(separator: "-").compactMap { Int($0) }
  guard parts.count == 3 else { return nil }
  return date(year: parts[0], month: parts[1], day: parts[2], calendar: calendar)
}

public func digitalPageNormalizedUrgentText(recognizedText: String, generatedText: String?, urgent: Bool) -> String {
  let generated = generatedText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let recognized = recognizedText.trimmingCharacters(in: .whitespacesAndNewlines)
  if urgent || digitalPageUrgentValue(recognized) { return "Yes" }
  if digitalPageUrgentNoValue(generated) || digitalPageUrgentNoValue(recognized) { return "No" }
  if !generated.isEmpty { return generated }
  return recognized.isEmpty ? "" : "No"
}

public enum DigitalPaperCellKey: String, Codable, CaseIterable, Sendable {
  case rowType
  case date
  case title
  case name
  case project
  case task
  case participants
  case assignee
  case urgent
  case dueDate
  case body
  case extracted
  case create
}

public extension DigitalPaperCellKey {
  var isTaskOnly: Bool {
    switch self {
    case .assignee, .dueDate, .urgent:
      return true
    default:
      return false
    }
  }

  var isTitleBody: Bool {
    switch self {
    case .title, .name, .body:
      return true
    default:
      return false
    }
  }

  static func createPayloadKeys(for rowType: DigitalPaperRowType) -> [DigitalPaperCellKey] {
    rowType == .task
      ? [.title, .name, .body, .assignee, .dueDate, .urgent]
      : [.title, .name, .body]
  }
}

public enum HandwritingRecognitionStatus: String, Codable, Equatable, Sendable {
  case idle
  case recognizing
  case recognized
  case error
}

public enum HandwritingRecognitionPhase: String, Codable, Equatable, Sendable {
  case htrWait
  case htr
  case normWait
  case norm
}

public enum DigitalInkTool: String, Codable, CaseIterable, Sendable {
  case pen
  case pencil
  case marker
  case eraser
}

public enum DigitalPaperStrokeRole: String, Codable, Equatable, Sendable {
  case text
  case highlight
  case annotation
}

public struct DigitalPaperDirtyCellChange: Equatable, Sendable {
  public var textFingerprints: Set<String>
  public var annotationFingerprints: Set<String>
  public var removedFingerprints: Set<String>

  public init(
    textFingerprints: Set<String> = [],
    annotationFingerprints: Set<String> = [],
    removedFingerprints: Set<String> = []
  ) {
    self.textFingerprints = textFingerprints
    self.annotationFingerprints = annotationFingerprints
    self.removedFingerprints = removedFingerprints
  }

  public var hasTextChange: Bool {
    !textFingerprints.isEmpty || !removedFingerprints.isEmpty
  }
}

public struct DigitalPaperRecognitionDecision: Equatable, Sendable {
  public var shouldRunOCR: Bool
  public var shouldClearCell: Bool
  public var textStrokeFingerprint: String?

  public init(shouldRunOCR: Bool, shouldClearCell: Bool, textStrokeFingerprint: String? = nil) {
    self.shouldRunOCR = shouldRunOCR
    self.shouldClearCell = shouldClearCell
    self.textStrokeFingerprint = textStrokeFingerprint
  }
}

public func digitalPageTextStrokeFingerprint(_ fingerprints: Set<String>) -> String? {
  guard !fingerprints.isEmpty else { return nil }
  return "text-v1:" + fingerprints.sorted().joined(separator: "\n")
}

public func digitalPageRecognitionDecision(
  change: DigitalPaperDirtyCellChange,
  currentTextFingerprints: Set<String>,
  lastRecognizedTextStrokeFingerprint: String?
) -> DigitalPaperRecognitionDecision {
  guard change.hasTextChange else {
    return DigitalPaperRecognitionDecision(shouldRunOCR: false, shouldClearCell: false)
  }
  guard !currentTextFingerprints.isEmpty else {
    return DigitalPaperRecognitionDecision(shouldRunOCR: false, shouldClearCell: true)
  }
  let currentFingerprint = digitalPageTextStrokeFingerprint(currentTextFingerprints)
  guard currentFingerprint != lastRecognizedTextStrokeFingerprint else {
    return DigitalPaperRecognitionDecision(shouldRunOCR: false, shouldClearCell: false, textStrokeFingerprint: currentFingerprint)
  }
  return DigitalPaperRecognitionDecision(shouldRunOCR: true, shouldClearCell: false, textStrokeFingerprint: currentFingerprint)
}

public func digitalPageGeneratedTextForRecognition(
  existingRecognizedText: String,
  existingGeneratedText: String?,
  extractedText: String,
  generate: () async -> String?
) async -> String? {
  if extractedText == digitalPageNoExtractedTextPlaceholder {
    return nil
  }
  if existingRecognizedText == extractedText, let existingGeneratedText {
    return existingGeneratedText
  }
  return await generate()
}

public struct DigitalInkPoint: Codable, Equatable, Sendable {
  public var x: Double
  public var y: Double
  public var pressure: Double
  public var tiltX: Double
  public var tiltY: Double
  public var timestamp: Date

  public init(x: Double, y: Double, pressure: Double = 1, tiltX: Double = 0, tiltY: Double = 0, timestamp: Date = Date()) {
    self.x = x
    self.y = y
    self.pressure = pressure
    self.tiltX = tiltX
    self.tiltY = tiltY
    self.timestamp = timestamp
  }

  private enum CodingKeys: String, CodingKey {
    case x, y, pressure, tiltX, tiltY, timestamp
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    x = try container.decode(Double.self, forKey: .x)
    y = try container.decode(Double.self, forKey: .y)
    pressure = try container.decode(Double.self, forKey: .pressure)
    tiltX = try container.decode(Double.self, forKey: .tiltX)
    tiltY = try container.decode(Double.self, forKey: .tiltY)
    // A point's timestamp is read as text here (one per point), not through the decoder's
    // date strategy: the per-date strategy call dominated loading a large page.
    let text = try container.decode(String.self, forKey: .timestamp)
    guard let date = DigitalPaperSidecarTimestamp.date(from: text) else {
      throw DecodingError.dataCorruptedError(forKey: .timestamp, in: container, debugDescription: "Expected an ISO 8601 timestamp, got \(text).")
    }
    timestamp = date
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(x, forKey: .x)
    try container.encode(y, forKey: .y)
    try container.encode(pressure, forKey: .pressure)
    try container.encode(tiltX, forKey: .tiltX)
    try container.encode(tiltY, forKey: .tiltY)
    // STORE-10, written as text: see `init(from:)`.
    try container.encode(DigitalPaperSidecarTimestamp.string(from: timestamp), forKey: .timestamp)
  }
}

public struct DigitalInkStroke: Codable, Equatable, Sendable {
  public var strokeId: String
  /// Freeform only: transform- and color-invariant key the editor uses to
  /// re-find this stroke's stable `strokeId` after a move or recolor (see
  /// `DigitalPaperStrokeIdentityTable`). Grid cells omit it. A freeform stroke
  /// without it is not matched to an older fingerprint id.
  public var identityKey: String?
  public var tool: DigitalInkTool
  public var color: String
  public var points: [DigitalInkPoint]

  public init(strokeId: String, identityKey: String? = nil, tool: DigitalInkTool = .pen, color: String = "#1F1A14", points: [DigitalInkPoint] = []) {
    self.strokeId = strokeId
    self.identityKey = identityKey
    self.tool = tool
    self.color = color
    self.points = points
  }

  public func simplified(minimumPointDistance: Double = 1.5, maximumPointCount: Int = 512) -> DigitalInkStroke {
    guard points.count > 2 else { return self }
    var kept: [DigitalInkPoint] = []
    kept.reserveCapacity(min(points.count, maximumPointCount))
    for point in points {
      guard let last = kept.last else {
        kept.append(point)
        continue
      }
      let dx = point.x - last.x
      let dy = point.y - last.y
      if sqrt(dx * dx + dy * dy) >= minimumPointDistance {
        kept.append(point)
      }
    }
    if kept.last != points.last, let last = points.last {
      kept.append(last)
    }
    if kept.count > maximumPointCount {
      let stride = Double(kept.count - 1) / Double(maximumPointCount - 1)
      kept = (0..<maximumPointCount).map { kept[min(kept.count - 1, Int(round(Double($0) * stride)))] }
    }
    var next = self
    next.points = kept
    return next
  }

  /// Freeform sidecar form of a stroke: coordinates rounded to 0.01 pt and
  /// pressure/tilt to 0.001 (full-precision doubles were most of the bytes),
  /// then the same simplification the grid path's `compacted()` applies.
  /// Idempotent; the `.pkdrawing` keeps full fidelity.
  public func compactedForSidecar(minimumPointDistance: Double = 1.5, maximumPointCount: Int = 512) -> DigitalInkStroke {
    func rounded(_ value: Double, _ scale: Double) -> Double {
      (value * scale).rounded() / scale
    }
    var next = self
    next.points = points.map { point in
      DigitalInkPoint(
        x: rounded(point.x, 100),
        y: rounded(point.y, 100),
        pressure: rounded(point.pressure, 1000),
        tiltX: rounded(point.tiltX, 1000),
        tiltY: rounded(point.tiltY, 1000),
        timestamp: point.timestamp
      )
    }
    return next.simplified(minimumPointDistance: minimumPointDistance, maximumPointCount: maximumPointCount)
  }
}

/// A freeform-page region: a named set of strokes carrying one semantic
/// attribute for its group's object candidate. Membership is authoritative by
/// stroke id; `boundingPath` is derived display state (outline, hit test) and
/// never re-derives membership after creation.
public struct DigitalInkRegion: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  /// Regions sharing a groupId form one object candidate (one projected row).
  public var groupId: String
  /// Kind of object the group materializes; shared by all regions in a group
  /// (the projector uses the first region's value per group).
  public var groupType: DigitalPaperRowType
  public var attribute: DigitalRegionAttribute
  public var strokeIds: [String]
  /// Simplified lasso outline in page coordinates.
  public var boundingPath: [DigitalInkPoint]
  public var extractedText: String
  public var generatedText: String?
  public var recognitionStatus: HandwritingRecognitionStatus
  public var recognitionPhase: HandwritingRecognitionPhase?
  public var recognitionError: String?
  public var lastRecognizedTextStrokeFingerprint: String?
  public var updatedAt: Date

  public init(
    id: String,
    groupId: String,
    groupType: DigitalPaperRowType = .task,
    attribute: DigitalRegionAttribute = .title,
    strokeIds: [String] = [],
    boundingPath: [DigitalInkPoint] = [],
    extractedText: String = "",
    generatedText: String? = nil,
    recognitionStatus: HandwritingRecognitionStatus = .idle,
    recognitionPhase: HandwritingRecognitionPhase? = nil,
    recognitionError: String? = nil,
    lastRecognizedTextStrokeFingerprint: String? = nil,
    updatedAt: Date = Date()
  ) {
    self.id = id
    self.groupId = groupId
    self.groupType = groupType
    self.attribute = attribute
    self.strokeIds = strokeIds
    self.boundingPath = boundingPath
    self.extractedText = extractedText
    self.generatedText = generatedText
    self.recognitionStatus = recognitionStatus
    self.recognitionPhase = recognitionPhase
    self.recognitionError = recognitionError
    self.lastRecognizedTextStrokeFingerprint = lastRecognizedTextStrokeFingerprint
    self.updatedAt = updatedAt
  }

  enum CodingKeys: String, CodingKey {
    case id
    case groupId
    case groupType
    case attribute
    case strokeIds
    case boundingPath
    case extractedText
    case generatedText
    case recognitionStatus
    case recognitionPhase
    case recognitionError
    case lastRecognizedTextStrokeFingerprint
    case updatedAt
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.id = try container.decode(String.self, forKey: .id)
    self.groupId = try container.decodeIfPresent(String.self, forKey: .groupId) ?? id
    self.groupType = try container.decodeIfPresent(DigitalPaperRowType.self, forKey: .groupType) ?? .task
    self.attribute = try container.decodeIfPresent(DigitalRegionAttribute.self, forKey: .attribute) ?? .title
    self.strokeIds = try container.decodeIfPresent([String].self, forKey: .strokeIds) ?? []
    self.boundingPath = try container.decodeIfPresent([DigitalInkPoint].self, forKey: .boundingPath) ?? []
    self.extractedText = try container.decodeIfPresent(String.self, forKey: .extractedText) ?? ""
    self.generatedText = try container.decodeIfPresent(String.self, forKey: .generatedText)
    self.recognitionStatus = try container.decodeIfPresent(HandwritingRecognitionStatus.self, forKey: .recognitionStatus) ?? .idle
    self.recognitionPhase = try container.decodeIfPresent(HandwritingRecognitionPhase.self, forKey: .recognitionPhase)
    self.recognitionError = try container.decodeIfPresent(String.self, forKey: .recognitionError)
    self.lastRecognizedTextStrokeFingerprint = try container.decodeIfPresent(String.self, forKey: .lastRecognizedTextStrokeFingerprint)
    self.updatedAt = try container.decodeIfPresent(Date.self, forKey: .updatedAt) ?? Date()
  }
}

public struct DigitalInkCell: Codable, Equatable, Sendable {
  public var key: DigitalPaperCellKey
  public var extractedText: String
  public var generatedText: String?
  public var recognitionStatus: HandwritingRecognitionStatus
  public var recognitionPhase: HandwritingRecognitionPhase?
  public var recognitionError: String?
  /// Persisted fingerprint of the text strokes that produced `extractedText`.
  /// Lets `reconcileRecognitionTargets` skip re-HTRing a cell whose strokes
  /// match what was already recognized — without this, every cell with ink
  /// would re-recognize on every page open.
  public var lastRecognizedTextStrokeFingerprint: String?
  public var strokes: [DigitalInkStroke]
  public var updatedAt: Date

  public init(
    key: DigitalPaperCellKey,
    extractedText: String = "",
    generatedText: String? = nil,
    recognitionStatus: HandwritingRecognitionStatus = .idle,
    recognitionPhase: HandwritingRecognitionPhase? = nil,
    recognitionError: String? = nil,
    lastRecognizedTextStrokeFingerprint: String? = nil,
    strokes: [DigitalInkStroke] = [],
    updatedAt: Date = Date()
  ) {
    self.key = key
    self.extractedText = extractedText
    self.generatedText = generatedText
    self.recognitionStatus = recognitionStatus
    self.recognitionPhase = recognitionPhase
    self.recognitionError = recognitionError
    self.lastRecognizedTextStrokeFingerprint = lastRecognizedTextStrokeFingerprint
    self.strokes = strokes
    self.updatedAt = updatedAt
  }

  public init(key: DigitalPaperCellKey, handwritingCell cell: HandwritingCell, strokes: [DigitalInkStroke] = []) {
    self.init(
      key: key,
      extractedText: cell.recognizedText,
      generatedText: cell.generatedText,
      recognitionStatus: cell.status,
      recognitionPhase: cell.phase,
      recognitionError: cell.errorMessage,
      lastRecognizedTextStrokeFingerprint: cell.lastRecognizedTextStrokeFingerprint,
      strokes: strokes,
      updatedAt: cell.updatedAt
    )
  }

  public var handwritingCell: HandwritingCell {
    HandwritingCell(
      recognizedText: extractedText,
      generatedText: generatedText,
      status: recognitionStatus,
      phase: recognitionPhase,
      errorMessage: recognitionError,
      updatedAt: updatedAt,
      lastRecognizedTextStrokeFingerprint: lastRecognizedTextStrokeFingerprint
    )
  }
}

public struct DigitalInkRow: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var type: DigitalPaperRowType
  public var objectId: String?
  public var savedObjectFields: [String: String]?
  public var startOffset: Double
  public var endOffset: Double
  public var height: Double
  public var cells: [DigitalInkCell]

  public init(id: String, type: DigitalPaperRowType, objectId: String? = nil, savedObjectFields: [String: String]? = nil, startOffset: Double, endOffset: Double, height: Double, cells: [DigitalInkCell] = []) {
    self.id = id
    self.type = type
    self.objectId = objectId
    self.savedObjectFields = savedObjectFields
    self.startOffset = startOffset
    self.endOffset = endOffset
    self.height = max(44, height)
    self.cells = cells
  }

  enum CodingKeys: String, CodingKey {
    case id
    case type
    case objectId
    case savedObjectFields
    case startOffset
    case endOffset
    case height
    case cells
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.id = try container.decode(String.self, forKey: .id)
    self.type = try container.decode(DigitalPaperRowType.self, forKey: .type)
    self.objectId = try container.decodeIfPresent(String.self, forKey: .objectId)
    self.savedObjectFields = try container.decodeIfPresent([String: String].self, forKey: .savedObjectFields)
    self.startOffset = try container.decode(Double.self, forKey: .startOffset)
    self.endOffset = try container.decode(Double.self, forKey: .endOffset)
    self.height = try container.decode(Double.self, forKey: .height)
    self.cells = try container.decodeIfPresent([DigitalInkCell].self, forKey: .cells) ?? []
  }
}

public enum PaperColumnKey: String, Codable, CaseIterable, Sendable {
  case type
  case title
  case body
  case assignee
  case dueDate
  case urgent
  case extracted
  case create
}

public extension PaperColumnKey {
  var isTaskOnly: Bool {
    switch self {
    case .assignee, .dueDate, .urgent:
      return true
    default:
      return false
    }
  }
}

public struct PaperColumn: Codable, Equatable, Identifiable, Sendable {
  public var key: PaperColumnKey
  public var label: String
  public var width: Double
  public var minimumWidth: Double

  public var id: String { key.rawValue }

  public init(key: PaperColumnKey, label: String, width: Double, minimumWidth: Double) {
    self.key = key
    self.label = label
    self.width = max(minimumWidth, width)
    self.minimumWidth = minimumWidth
  }

  public func resizing(to width: Double) -> PaperColumn {
    PaperColumn(key: key, label: label, width: max(minimumWidth, width), minimumWidth: minimumWidth)
  }
}

public struct PaperTableLayout: Codable, Equatable, Sendable {
  public static let defaultColumns: [PaperColumn] = [
    PaperColumn(key: .type, label: "Type", width: 87, minimumWidth: 75),
    PaperColumn(key: .title, label: "Title/Body", width: 480, minimumWidth: 240),
    PaperColumn(key: .assignee, label: "Assignee", width: 161, minimumWidth: 120),
    PaperColumn(key: .dueDate, label: "Due Date", width: 152, minimumWidth: 120),
    PaperColumn(key: .urgent, label: "Urgent", width: 70, minimumWidth: 61),
  ]

  public var columns: [PaperColumn]

  public init(columns: [PaperColumn] = Self.defaultColumns) {
    let provided = Dictionary(uniqueKeysWithValues: columns.map { ($0.key, $0) })
    self.columns = Self.defaultColumns.map { defaultColumn in
      guard let column = provided[defaultColumn.key] else { return defaultColumn }
      let minimumWidth = max(column.minimumWidth, defaultColumn.minimumWidth)
      return PaperColumn(
        key: defaultColumn.key,
        label: column.label,
        width: max(column.width, minimumWidth),
        minimumWidth: minimumWidth
      )
    }
  }

  enum CodingKeys: String, CodingKey {
    case columns
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let decodedColumns = try container.decodeIfPresent([PaperColumn].self, forKey: .columns) ?? Self.defaultColumns
    self.init(columns: decodedColumns)
  }

  public var totalWidth: Double {
    columns.reduce(0) { $0 + $1.width }
  }

  public func cellKey(for columnKey: PaperColumnKey) -> DigitalPaperCellKey? {
    switch columnKey {
    case .type: return .rowType
    case .title: return .title
    case .body: return .body
    case .assignee: return .assignee
    case .dueDate: return .dueDate
    case .urgent: return .urgent
    case .extracted: return .extracted
    case .create: return .create
    }
  }

  public func resizingColumn(_ key: PaperColumnKey, to width: Double) -> PaperTableLayout {
    PaperTableLayout(columns: columns.map { $0.key == key ? $0.resizing(to: width) : $0 })
  }

  public func fittingTitleColumn(toTotalWidth targetWidth: Double) -> PaperTableLayout {
    guard let titleColumn = columns.first(where: { $0.key == .title }) else { return self }
    let fixedWidth = columns.reduce(0.0) { total, column in
      column.key == .title ? total : total + column.width
    }
    return resizingColumn(.title, to: max(titleColumn.minimumWidth, targetWidth - fixedWidth))
  }

  public func columnKey(atX x: Double) -> PaperColumnKey? {
    var offset = 0.0
    for column in columns {
      let next = offset + column.width
      if x >= offset && x < next {
        return column.key
      }
      offset = next
    }
    return nil
  }

  public func cellKey(atX x: Double) -> DigitalPaperCellKey? {
    guard let columnKey = columnKey(atX: x) else { return nil }
    return cellKey(for: columnKey)
  }
}

public struct DigitalPaperInkDocument: Codable, Equatable, Sendable {
  /// The one page-ink format. Grid and freeform both write it; `layout` says which.
  public static let format = "poutine.paperInk.v2"
  public static let supportedFormats: Set<String> = [format]
  public static let warningByteThreshold = 2_000_000
  public static let criticalByteThreshold = 8_000_000

  public var format: String
  public var paperId: String
  public var createdAt: Date
  public var updatedAt: Date
  public var thumbnailPath: String?
  public var layout: DigitalPaperLayout
  public var tableLayout: PaperTableLayout
  public var headerCells: [DigitalInkCell]
  public var rows: [DigitalInkRow]
  /// Page-level stroke store used by freeform pages (grid pages keep strokes
  /// inside row cells exactly as before).
  public var strokes: [DigitalInkStroke]
  public var regions: [DigitalInkRegion]

  public init(
    paperId: String,
    createdAt: Date = Date(),
    updatedAt: Date = Date(),
    thumbnailPath: String? = nil,
    layout: DigitalPaperLayout = .grid,
    tableLayout: PaperTableLayout = PaperTableLayout(),
    headerCells: [DigitalInkCell] = [],
    rows: [DigitalInkRow] = [],
    strokes: [DigitalInkStroke] = [],
    regions: [DigitalInkRegion] = []
  ) {
    self.format = Self.format
    self.paperId = paperId
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.thumbnailPath = thumbnailPath
    self.layout = layout
    self.tableLayout = tableLayout
    self.headerCells = headerCells
    self.rows = rows
    self.strokes = strokes
    self.regions = regions
  }

  enum CodingKeys: String, CodingKey {
    case format
    // The file key stays pageId. paperId and rowId are not read.
    case paperId = "pageId"
    case createdAt
    case updatedAt
    case thumbnailPath
    case layout
    case tableLayout
    case headerCells
    case rows
    case strokes
    case regions
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.format = try container.decode(String.self, forKey: .format)
    self.paperId = try container.decode(String.self, forKey: .paperId)
    self.createdAt = try container.decode(Date.self, forKey: .createdAt)
    self.updatedAt = try container.decode(Date.self, forKey: .updatedAt)
    self.thumbnailPath = try container.decodeIfPresent(String.self, forKey: .thumbnailPath)
    self.layout = try container.decodeIfPresent(DigitalPaperLayout.self, forKey: .layout) ?? .grid
    self.tableLayout = try container.decodeIfPresent(PaperTableLayout.self, forKey: .tableLayout) ?? PaperTableLayout()
    self.headerCells = try container.decodeIfPresent([DigitalInkCell].self, forKey: .headerCells) ?? []
    self.rows = try container.decodeIfPresent([DigitalInkRow].self, forKey: .rows) ?? []
    self.strokes = try container.decodeIfPresent([DigitalInkStroke].self, forKey: .strokes) ?? []
    self.regions = try container.decodeIfPresent([DigitalInkRegion].self, forKey: .regions) ?? []
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(format, forKey: .format)
    try container.encode(paperId, forKey: .paperId)
    try container.encode(createdAt, forKey: .createdAt)
    try container.encode(updatedAt, forKey: .updatedAt)
    try container.encodeIfPresent(thumbnailPath, forKey: .thumbnailPath)
    try container.encode(rows, forKey: .rows)
    try container.encode(layout, forKey: .layout)
    if layout == .freeform {
      // Freeform keeps page strokes and regions; grid columns stay absent.
      try container.encode(strokes, forKey: .strokes)
      try container.encode(regions, forKey: .regions)
    } else {
      try container.encode(tableLayout, forKey: .tableLayout)
      try container.encode(headerCells, forKey: .headerCells)
    }
  }

  public static func sidecarPath(paperId: String) -> String {
    "\(VaultObjectDirectories.paper)/\(paperId).ink.json"
  }

  /// Grid sidecars stay pretty-printed; freeform sidecars are written compact —
  /// indentation was about half of a large page's bytes. Both are plain JSON
  /// with sorted keys, and both use `format`.
  public func encodedJSON() throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = layout == .freeform ? [.sortedKeys] : [.prettyPrinted, .sortedKeys]
    // STORE-10: UTC with milliseconds, as JavaScript writes them (older sidecars hold whole seconds).
    encoder.dateEncodingStrategy = DigitalPaperSidecarTimestamp.encodingStrategy
    return try encoder.encode(self)
  }

  public var estimatedByteSize: Int {
    (SurfacedMobileFailure.optional("mobile.digital_paper_page.encoded_json", { try encodedJSON().count })) ?? 0
  }

  public var sizeWarning: DigitalPaperSizeWarning? {
    DigitalPaperSizeWarning(byteCount: estimatedByteSize)
  }

  public func compacted(minimumPointDistance: Double = 1.5, maximumPointCountPerStroke: Int = 512) -> DigitalPaperInkDocument {
    func compactCell(_ cell: DigitalInkCell) -> DigitalInkCell {
      var next = cell
      next.strokes = cell.strokes.map {
        $0.simplified(minimumPointDistance: minimumPointDistance, maximumPointCount: maximumPointCountPerStroke)
      }
      return next
    }

    var next = self
    next.headerCells = headerCells.map(compactCell)
    next.rows = rows.map { row in
      var compactRow = row
      compactRow.cells = row.cells.map(compactCell)
      return compactRow
    }
    next.strokes = strokes.map {
      $0.simplified(minimumPointDistance: minimumPointDistance, maximumPointCount: maximumPointCountPerStroke)
    }
    next.updatedAt = Date()
    if next.thumbnailPath == nil {
      next.thumbnailPath = Self.thumbnailPath(paperId: paperId)
    }
    return next
  }

  public static func thumbnailPath(paperId: String) -> String {
    "\(VaultObjectDirectories.paper)/\(paperId).thumb.webp"
  }

  /// Whether the sidecar holds anything worth keeping (rows, cell ink,
  /// freeform strokes or regions). Only an inked sidecar fixes the layout.
  public var hasContent: Bool {
    !rows.isEmpty || !strokes.isEmpty || !regions.isEmpty || headerCells.contains { !$0.strokes.isEmpty }
  }

  /// Stroke ink already stored: page strokes, region membership, or cell strokes.
  /// An empty create-page snapshot must not replace any of these.
  public var hasStrokes: Bool {
    if !strokes.isEmpty || regions.contains(where: { !$0.strokeIds.isEmpty }) { return true }
    if headerCells.contains(where: { !$0.strokes.isEmpty }) { return true }
    return rows.contains { row in row.cells.contains { !$0.strokes.isEmpty } }
  }

  public static func decodeJSON(_ data: Data) throws -> DigitalPaperInkDocument {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = DigitalPaperSidecarTimestamp.decodingStrategy
    let document = try decoder.decode(DigitalPaperInkDocument.self, from: data)
    guard Self.supportedFormats.contains(document.format) else {
      throw DigitalPaperInkDocumentError.unsupportedFormat(document.format)
    }
    return document
  }

  public func page() -> DigitalPaperPage {
    let headerCells = Dictionary(uniqueKeysWithValues: headerCells.map { ($0.key, $0.handwritingCell) })
    let rows = rows.map { row in
      DigitalPaperRow(
        id: row.id,
        type: row.type,
        objectId: row.objectId,
        height: row.height,
        cells: Dictionary(uniqueKeysWithValues: row.cells.map { ($0.key, $0.handwritingCell) }),
        savedObjectFields: row.savedObjectFields
      )
    }
    return DigitalPaperPage(
      id: paperId,
      date: headerCells[.date]?.recognizedText ?? "",
      name: headerCells[.name]?.recognizedText ?? "",
      projectId: headerCells[.project]?.recognizedText.nonEmptyString,
      taskId: headerCells[.task]?.recognizedText.nonEmptyString,
      participants: headerCells[.participants]?.recognizedText
        .split(separator: ",")
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty } ?? [],
      layout: layout,
      tableLayout: tableLayout,
      headerCells: headerCells,
      rows: rows,
      regions: regions,
      createdAt: createdAt,
      updatedAt: updatedAt
    )
  }
}

private extension String {
  var nonEmptyString: String? {
    isEmpty ? nil : self
  }
}

/// STORE-10 timestamps for ink sidecars, which hold one per ink point (tens of thousands on
/// a full page): `2026-10-13T05:55:29.123Z`, as `new Date().toISOString()` writes it, formatted
/// and parsed by hand because a date formatter per point made a large autosave ten times
/// slower. Rounded to the millisecond; whole-second and other `UtcTimestamp` forms still read.
public enum DigitalPaperSidecarTimestamp {
  public static func string(from date: Date) -> String {
    let totalMilliseconds = Int64((date.timeIntervalSince1970 * 1000).rounded())
    let milliseconds = Int(((totalMilliseconds % 1000) + 1000) % 1000)
    let seconds = (totalMilliseconds - Int64(milliseconds)) / 1000
    let days = seconds >= 0 ? seconds / 86_400 : (seconds - 86_399) / 86_400
    let secondOfDay = Int(seconds - days * 86_400)
    let (year, month, day) = civil(fromDays: days)
    return String(unsafeUninitializedCapacity: 24) { buffer in
      var index = 0
      func put(_ byte: UInt8) {
        buffer[index] = byte
        index += 1
      }
      func digits(_ value: Int, _ count: Int) {
        var remaining = value
        for offset in stride(from: count - 1, through: 0, by: -1) {
          buffer[index + offset] = UInt8(ascii: "0") + UInt8(remaining % 10)
          remaining /= 10
        }
        index += count
      }
      digits(Int(year), 4)
      put(UInt8(ascii: "-"))
      digits(month, 2)
      put(UInt8(ascii: "-"))
      digits(day, 2)
      put(UInt8(ascii: "T"))
      digits(secondOfDay / 3600, 2)
      put(UInt8(ascii: ":"))
      digits(secondOfDay / 60 % 60, 2)
      put(UInt8(ascii: ":"))
      digits(secondOfDay % 60, 2)
      put(UInt8(ascii: "."))
      digits(milliseconds, 3)
      put(UInt8(ascii: "Z"))
      return index
    }
  }

  /// A sidecar stamp in a form the fast path does not read (an offset, more fraction digits):
  /// the millisecond form, else whole seconds. Paper ink keeps the forms it read before B7
  /// moved `UtcTimestamp` to milliseconds only; its format is the paper/ink owner's.
  private static func otherForm(_ string: String) -> Date? {
    if let date = UtcTimestamp.date(from: string) { return date }
    let wholeSeconds = string.count >= 20 ? string.index(string.startIndex, offsetBy: 19) : nil
    guard let wholeSeconds, string[wholeSeconds] != "." else { return nil }
    return UtcTimestamp.date(from: string[..<wholeSeconds] + ".000" + string[wholeSeconds...])
  }

  /// `YYYY-MM-DDTHH:MM:SS[.fff]Z`, read without a formatter; anything else through `otherForm`.
  public static func date(from string: String) -> Date? {
    let bytes = Array(string.utf8)
    guard bytes.count == 20 || bytes.count == 24,
          bytes[4] == UInt8(ascii: "-"), bytes[7] == UInt8(ascii: "-"), bytes[10] == UInt8(ascii: "T"),
          bytes[13] == UInt8(ascii: ":"), bytes[16] == UInt8(ascii: ":"), bytes.last == UInt8(ascii: "Z"),
          bytes.count == 20 || bytes[19] == UInt8(ascii: ".")
    else { return otherForm(string) }
    func number(_ range: Range<Int>) -> Int? {
      var value = 0
      for index in range {
        let byte = bytes[index]
        guard byte >= UInt8(ascii: "0"), byte <= UInt8(ascii: "9") else { return nil }
        value = value * 10 + Int(byte - UInt8(ascii: "0"))
      }
      return value
    }
    guard let year = number(0 ..< 4), let month = number(5 ..< 7), let day = number(8 ..< 10),
          let hour = number(11 ..< 13), let minute = number(14 ..< 16), let second = number(17 ..< 19),
          (1 ... 12).contains(month), (1 ... 31).contains(day), hour < 24, minute < 60, second < 61
    else { return otherForm(string) }
    let milliseconds = bytes.count == 24 ? number(20 ..< 23) : 0
    guard let milliseconds else { return otherForm(string) }
    let days = daysFromCivil(year: Int64(year), month: month, day: day)
    let total = (days * 86_400 + Int64(hour * 3600 + minute * 60 + second)) * 1000 + Int64(milliseconds)
    return Date(timeIntervalSince1970: Double(total) / 1000)
  }

  public static let encodingStrategy: JSONEncoder.DateEncodingStrategy = .custom { date, encoder in
    var container = encoder.singleValueContainer()
    try container.encode(string(from: date))
  }

  public static let decodingStrategy: JSONDecoder.DateDecodingStrategy = .custom { decoder in
    let container = try decoder.singleValueContainer()
    let text = try container.decode(String.self)
    guard let date = date(from: text) else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Expected an ISO 8601 timestamp, got \(text).")
    }
    return date
  }

  /// Howard Hinnant's civil-from-days (proleptic Gregorian, days since 1970-01-01).
  private static func civil(fromDays days: Int64) -> (Int64, Int, Int) {
    let z = days + 719_468
    let era = (z >= 0 ? z : z - 146_096) / 146_097
    let doe = z - era * 146_097
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    let mp = (5 * doy + 2) / 153
    let day = Int(doy - (153 * mp + 2) / 5 + 1)
    let month = Int(mp < 10 ? mp + 3 : mp - 9)
    return (yoe + era * 400 + (month <= 2 ? 1 : 0), month, day)
  }

  private static func daysFromCivil(year: Int64, month: Int, day: Int) -> Int64 {
    let y = month <= 2 ? year - 1 : year
    let era = (y >= 0 ? y : y - 399) / 400
    let yoe = y - era * 400
    let shiftedMonth = Int64(month > 2 ? month - 3 : month + 9)
    let doy = (153 * shiftedMonth + 2) / 5 + Int64(day) - 1
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    return era * 146_097 + doe - 719_468
  }
}

/// Thrown when a sidecar's `format` is newer than this build understands.
/// Callers must surface a read-only/refuse-edit state instead of editing —
/// editing through an unknown format would silently drop its data (regions).
public enum DigitalPaperInkDocumentError: Error, Equatable, Sendable {
  case unsupportedFormat(String)
  /// The editor tried to write a sidecar of the other layout (the grid
  /// editor on a freeform paper, or vice versa).
  case layoutMismatch(expected: DigitalPaperLayout, actual: DigitalPaperLayout)
  /// An empty snapshot (a new page) would replace a sidecar that already has strokes.
  case emptyWouldEraseStrokes
}

extension DigitalPaperInkDocumentError: LocalizedError {
  public var errorDescription: String? {
    switch self {
    case .unsupportedFormat(let format):
      return "This paper was saved by a newer version of Poutine (\(format)). Update Poutine to edit it."
    case .layoutMismatch(let expected, let actual):
      return "This paper uses the \(expected.rawValue) layout; the \(actual.rawValue) editor will not save over it. Close and reopen it."
    case .emptyWouldEraseStrokes:
      return "This paper already has ink, so a blank page was not saved over it."
    }
  }
}

public enum DigitalPaperSizeSeverity: String, Codable, Equatable, Sendable {
  case warning
  case critical
}

public struct DigitalPaperSizeWarning: Codable, Equatable, Sendable {
  public var byteCount: Int
  public var severity: DigitalPaperSizeSeverity
  public var message: String

  public init?(byteCount: Int) {
    guard byteCount >= DigitalPaperInkDocument.warningByteThreshold else { return nil }
    self.byteCount = byteCount
    self.severity = byteCount >= DigitalPaperInkDocument.criticalByteThreshold ? .critical : .warning
    self.message = severity == .critical
      ? "This page is very large. Compact ink or split the page before syncing."
      : "This page is getting large. Poutine will compact strokes and keep a thumbnail."
  }
}

/// A file the paper editor saves beside its sidecar (a PencilKit drawing), vault-relative.
public struct DigitalPaperBinaryFile: Equatable, Sendable {
  public var relativePath: String
  public var data: Data

  public init(relativePath: String, data: Data) {
    self.relativePath = relativePath
    self.data = data
  }

  /// `paper/<id>.pkdrawing` (the page's ink) or `paper/<id>.header.pkdrawing` (the grid header's).
  public static func drawingPath(paperId: String, header: Bool = false) -> String {
    "\(VaultObjectDirectories.paper)/\(paperId)\(header ? ".header" : "").pkdrawing"
  }
}

public struct DigitalPaperSavedInkDocument: Equatable, Sendable {
  public var url: URL
  public var byteCount: Int

  public var sizeWarning: DigitalPaperSizeWarning? {
    DigitalPaperSizeWarning(byteCount: byteCount)
  }
}

public struct DigitalPaperFileStore: Sendable {
  public let repoPath: URL
  /// This build's marketing version, checked against the vault marker's
  /// `minAppVersion` (nil skips that check).
  public let appVersion: String?

  public init(repoPath: URL, appVersion: String? = nil) {
    self.repoPath = repoPath
    self.appVersion = appVersion
  }

  /// Throws when this build must not write paper ink into the vault: the
  /// vault marker requires something newer.
  public func checkVaultAllowsWrites() throws {
    try VaultFormatGate.checkWrites(repoPath: repoPath, appVersion: appVersion)
  }

  /// Format of the sidecar currently on disk, read from the head of the file
  /// (Swift writes sorted keys, so `format` is near the top); falls back to a
  /// full decode when the head does not name it.
  func existingSidecarFormat(at url: URL) -> String? {
    jsonStringField("format", at: url)
  }

  /// `layout` of the sidecar on disk. Nil when the file or the field is absent.
  /// Both page kinds write the same format, so layout is not inferred from it.
  func existingSidecarLayout(at url: URL) -> DigitalPaperLayout? {
    guard let raw = jsonStringField(CaptureRecordSchemas.Paper.Field.layout, at: url) else { return nil }
    return DigitalPaperLayout(rawValue: raw)
  }

  private func jsonStringField(_ key: String, at url: URL) -> String? {
    guard let handle = SurfacedMobileFailure.optional("mobile.digital_paper_page.file_handle", absentIfMissing: true, { try FileHandle(forReadingFrom: url) }) else { return nil }
    defer { try? handle.close() } // best-effort: closing a finished handle never fails the caller
    let head = (SurfacedMobileFailure.flattened("mobile.digital_paper_page.read", { try handle.read(upToCount: 4096) })) ?? Data()
    if let text = String(data: head, encoding: .utf8),
       let regex = SurfacedMobileFailure.optional("mobile.digital_paper_page.ns_regular_expression_3", { try NSRegularExpression(pattern: #""\#(key)"\s*:\s*"([^"]*)""#) }),
       let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
       let value = Range(match.range(at: 1), in: text) {
      return String(text[value])
    }
    guard let data = SurfacedMobileFailure.optional("mobile.digital_paper_page.data", absentIfMissing: true, { try Data(contentsOf: url) }),
          let json = SurfacedMobileFailure.optional("mobile.digital_paper_page.json_object", { try JSONSerialization.jsonObject(with: data) }) as? [String: Any] else { return nil }
    return json[key] as? String
  }

  public func inkURL(paperId: String) -> URL {
    DigitalPaperInkDocument.sidecarPath(paperId: paperId)
      .split(separator: "/")
      .reduce(repoPath) { url, component in
        url.appendingPathComponent(String(component))
      }
  }

  /// The vault's write queue: every paper file (sidecar, PencilKit drawings, thumbnail,
  /// TOML, vault marker) is written as one of its jobs (STORE-9).
  public var writeQueue: VaultWriteQueue { .forVault(repoPath) }

  /// Write the sidecar. Refuses (throws) instead of overwriting when the
  /// vault marker or the sidecar already on disk names a format this build
  /// does not read, or when an empty snapshot would replace strokes. Stamps
  /// the vault marker with the one page-ink format.
  @discardableResult
  public func saveInkDocument(_ document: DigitalPaperInkDocument) async throws -> URL {
    try await saveInkDocumentMeasured(document).url
  }

  /// The blank sidecar for a new page. No-op when a sidecar is already there:
  /// createPage's empty document must not replace it. The exists check is inside
  /// the write job, so a sidecar that appears after this call is asked for — rows
  /// and an object id, or strokes — is left as it is.
  @discardableResult
  public func saveInitialInkDocument(_ document: DigitalPaperInkDocument) async throws -> URL? {
    try await queuedSaveInitial(document).value
  }

  func queuedSaveInitial(_ document: DigitalPaperInkDocument) throws -> Task<URL?, Error> {
    let data = try document.encodedJSON()
    let store = self
    return writeQueue.enqueue(.batch, source: .external) { session in
      if FileManager.default.fileExists(atPath: store.inkURL(paperId: document.paperId).path) { return nil }
      return try store.saveInkDocument(document, encoded: data, in: session).url
    }
  }

  /// `saveInkDocument`, reporting the size of the bytes it wrote (the size
  /// warning comes from them instead of a second encode). `binaries` (the
  /// editor's PencilKit drawings, vault-relative) are written first, in the
  /// same queue job, so the checkpoint and the sidecar never interleave with
  /// another writer or a commit.
  public func saveInkDocumentMeasured(_ document: DigitalPaperInkDocument, binaries: [DigitalPaperBinaryFile] = []) async throws -> DigitalPaperSavedInkDocument {
    let data = try document.encodedJSON()
    return try await writeQueue.perform(.batch, source: .external) { session in
      for binary in binaries {
        try session.write(binary.data, to: binary.relativePath)
      }
      return try saveInkDocument(document, encoded: data, in: session)
    }
  }

  /// The paper's thumbnail (`paper/<id>.thumb.webp`), as a queue job.
  public func saveThumbnail(_ data: Data, paperId: String) async throws {
    try await writeQueue.writeBinary(DigitalPaperInkDocument.thumbnailPath(paperId: paperId), data: data, source: .external)
  }

  func saveInkDocument(_ document: DigitalPaperInkDocument, encoded data: Data, in session: VaultWriteSession) throws -> DigitalPaperSavedInkDocument {
    let url = inkURL(paperId: document.paperId)
    try checkVaultAllowsWrites()
    let existingFormat = existingSidecarFormat(at: url)
    if let existingFormat, !DigitalPaperInkDocument.supportedFormats.contains(existingFormat) {
      throw DigitalPaperInkDocumentError.unsupportedFormat(existingFormat)
    }
    try checkLayoutMatches(document, at: url)
    // After the format check: a blank snapshot must not replace strokes, rows, or
    // regions. createPage's TOML write and this sidecar are two jobs, so a sidecar
    // can land between them.
    if !document.hasContent, FileManager.default.fileExists(atPath: url.path) {
      let existing = try DigitalPaperInkDocument.decodeJSON(Data(contentsOf: url))
      if existing.hasContent {
        throw DigitalPaperInkDocumentError.emptyWouldEraseStrokes
      }
    }
    guard document.format == DigitalPaperInkDocument.format else {
      throw DigitalPaperInkDocumentError.unsupportedFormat(document.format)
    }
    try session.write(data, to: DigitalPaperInkDocument.sidecarPath(paperId: document.paperId))
    try stampVaultMarker(requiring: document.format, in: session)
    return DigitalPaperSavedInkDocument(url: url, byteCount: data.count)
  }

  /// The paper's `layout` from `paper/<id>.toml`, nil when absent.
  public func paperTomlLayout(paperId: String) -> DigitalPaperLayout? {
    let url = repoPath.appendingPathComponent(VaultObjectDirectories.paper).appendingPathComponent("\(paperId).toml")
    guard let text = SurfacedMobileFailure.optional("mobile.digital_paper_page.string", absentIfMissing: true, { try String(contentsOf: url, encoding: .utf8) }), let value = TomlFields.string(CaptureRecordSchemas.Paper.Field.layout, in: text) else { return nil }
    return DigitalPaperLayout(rawValue: value) ?? .grid
  }

  /// Layout the native editor must open, read fresh from disk at open time.
  public func editorLayout(paperId: String, requestedLayout: DigitalPaperLayout?) -> DigitalPaperLayout {
    digitalPaperEditorLayout(
      requestedLayout: requestedLayout,
      metadataLayout: paperTomlLayout(paperId: paperId)?.rawValue,
      sidecar: SurfacedMobileFailure.optional("mobile.digital_paper_page.load_ink_document", { try loadInkDocument(paperId: paperId) })
    )
  }

  /// Refuse a sidecar whose layout disagrees with the paper: an inked sidecar
  /// on disk fixes the layout; otherwise the TOML `layout` does.
  private func checkLayoutMatches(_ document: DigitalPaperInkDocument, at url: URL) throws {
    // Layout is a field. The full decode (to see whether the sidecar holds ink)
    // only runs when layouts disagree, so an ordinary autosave reads just the
    // file head and the TOML.
    let existingLayout = existingSidecarLayout(at: url)
    let tomlLayout = paperTomlLayout(paperId: document.paperId)
    guard existingLayout.map({ $0 != document.layout }) == true || tomlLayout.map({ $0 != document.layout }) == true else { return }
    let existing = existingLayout == nil ? nil : SurfacedMobileFailure.optional("mobile.digital_paper_page.decode_json", absentIfMissing: true, { try DigitalPaperInkDocument.decodeJSON(Data(contentsOf: url)) })
    if let existing, existing.hasContent {
      // Ink on disk fixes the layout, whatever the TOML says.
      if existing.layout != document.layout {
        throw DigitalPaperInkDocumentError.layoutMismatch(expected: existing.layout, actual: document.layout)
      }
      return
    }
    if let tomlLayout, tomlLayout != document.layout {
      throw DigitalPaperInkDocumentError.layoutMismatch(expected: tomlLayout, actual: document.layout)
    }
  }

  private func stampVaultMarker(requiring format: String, in session: VaultWriteSession) throws {
    let current = try PoutineVaultFormatMarker.load(repoPath: repoPath) ?? PoutineVaultFormatMarker()
    guard let next = current.requiring(format) else { return }
    try session.write(next.encodedJSON(), to: PoutineVaultFormatMarker.relativePath)
  }

  public func loadInkDocument(paperId: String) throws -> DigitalPaperInkDocument {
    try DigitalPaperInkDocument.decodeJSON(Data(contentsOf: inkURL(paperId: paperId)))
  }
}

public struct HandwritingCell: Codable, Equatable, Sendable {
  public var renderedImageData: Data
  public var recognizedText: String
  public var generatedText: String?
  public var status: HandwritingRecognitionStatus
  public var phase: HandwritingRecognitionPhase?
  public var errorMessage: String?
  public var updatedAt: Date
  public var correctedAt: Date?
  public var lastRecognizedStrokeUpdatedAt: Date?
  public var lastRecognizedTextStrokeFingerprint: String?

  public init(
    renderedImageData: Data = Data(),
    recognizedText: String = "",
    generatedText: String? = nil,
    status: HandwritingRecognitionStatus = .idle,
    phase: HandwritingRecognitionPhase? = nil,
    errorMessage: String? = nil,
    updatedAt: Date = Date(),
    correctedAt: Date? = nil,
    lastRecognizedStrokeUpdatedAt: Date? = nil,
    lastRecognizedTextStrokeFingerprint: String? = nil
  ) {
    self.renderedImageData = renderedImageData
    self.recognizedText = recognizedText
    self.generatedText = generatedText
    self.status = status
    self.phase = phase
    self.errorMessage = errorMessage
    self.updatedAt = updatedAt
    self.correctedAt = correctedAt
    self.lastRecognizedStrokeUpdatedAt = lastRecognizedStrokeUpdatedAt
    self.lastRecognizedTextStrokeFingerprint = lastRecognizedTextStrokeFingerprint
  }

  private enum CodingKeys: String, CodingKey {
    case renderedImageData
    case recognizedText
    case generatedText
    case status
    case phase
    case errorMessage
    case updatedAt
    case correctedAt
    case lastRecognizedStrokeUpdatedAt
    case lastRecognizedTextStrokeFingerprint
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    renderedImageData = try container.decodeIfPresent(Data.self, forKey: .renderedImageData) ?? Data()
    recognizedText = try container.decodeIfPresent(String.self, forKey: .recognizedText) ?? ""
    generatedText = try container.decodeIfPresent(String.self, forKey: .generatedText)
    status = try container.decodeIfPresent(HandwritingRecognitionStatus.self, forKey: .status) ?? .idle
    phase = try container.decodeIfPresent(HandwritingRecognitionPhase.self, forKey: .phase)
    errorMessage = try container.decodeIfPresent(String.self, forKey: .errorMessage)
    updatedAt = try container.decodeIfPresent(Date.self, forKey: .updatedAt) ?? Date()
    correctedAt = try container.decodeIfPresent(Date.self, forKey: .correctedAt)
    lastRecognizedStrokeUpdatedAt = try container.decodeIfPresent(Date.self, forKey: .lastRecognizedStrokeUpdatedAt)
    lastRecognizedTextStrokeFingerprint = try container.decodeIfPresent(String.self, forKey: .lastRecognizedTextStrokeFingerprint)
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(renderedImageData, forKey: .renderedImageData)
    try container.encode(recognizedText, forKey: .recognizedText)
    try container.encodeIfPresent(generatedText, forKey: .generatedText)
    try container.encode(status, forKey: .status)
    try container.encodeIfPresent(phase, forKey: .phase)
    try container.encodeIfPresent(errorMessage, forKey: .errorMessage)
    try container.encode(updatedAt, forKey: .updatedAt)
    try container.encodeIfPresent(correctedAt, forKey: .correctedAt)
    try container.encodeIfPresent(lastRecognizedStrokeUpdatedAt, forKey: .lastRecognizedStrokeUpdatedAt)
    try container.encodeIfPresent(lastRecognizedTextStrokeFingerprint, forKey: .lastRecognizedTextStrokeFingerprint)
  }

  public var needsRecognition: Bool {
    !renderedImageData.isEmpty && status != .recognizing && lastRecognizedStrokeUpdatedAt != updatedAt
  }

  public var hasManualCorrection: Bool {
    correctedAt != nil
  }

  public func correctingText(_ text: String, at date: Date = Date()) -> HandwritingCell {
    HandwritingCell(
      renderedImageData: renderedImageData,
      recognizedText: text,
      generatedText: nil,
      status: .recognized,
      phase: nil,
      errorMessage: nil,
      updatedAt: updatedAt,
      correctedAt: date,
      lastRecognizedStrokeUpdatedAt: lastRecognizedStrokeUpdatedAt,
      lastRecognizedTextStrokeFingerprint: lastRecognizedTextStrokeFingerprint
    )
  }

  public func applyingRecognition(text: String, generatedText: String? = nil, strokeUpdatedAt: Date, textStrokeFingerprint: String? = nil, at date: Date = Date()) -> HandwritingCell {
    if let correctedAt, correctedAt > strokeUpdatedAt {
      var stale = self
      stale.status = .error
      stale.errorMessage = "Recognition is stale because this cell was manually corrected."
      return stale
    }
    return HandwritingCell(
      renderedImageData: renderedImageData,
      recognizedText: text,
      generatedText: generatedText?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true ? nil : generatedText,
      status: .recognized,
      phase: nil,
      errorMessage: nil,
      updatedAt: date,
      correctedAt: nil,
      lastRecognizedStrokeUpdatedAt: strokeUpdatedAt,
      lastRecognizedTextStrokeFingerprint: textStrokeFingerprint ?? lastRecognizedTextStrokeFingerprint
    )
  }

  public func markingRecognitionFailed(_ message: String, recognizedText: String? = nil, generatedText: String? = nil, textStrokeFingerprint: String? = nil, at date: Date = Date()) -> HandwritingCell {
    HandwritingCell(
      renderedImageData: renderedImageData,
      recognizedText: recognizedText ?? self.recognizedText,
      generatedText: generatedText?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true ? nil : (generatedText ?? self.generatedText),
      status: .error,
      phase: nil,
      errorMessage: message,
      updatedAt: date,
      correctedAt: correctedAt,
      lastRecognizedStrokeUpdatedAt: lastRecognizedStrokeUpdatedAt,
      lastRecognizedTextStrokeFingerprint: textStrokeFingerprint ?? lastRecognizedTextStrokeFingerprint
    )
  }
}

public struct DigitalPaperRow: Identifiable, Codable, Equatable, Sendable {
  public var id: String
  public var type: DigitalPaperRowType
  public var objectId: String?
  public var height: Double
  public var cells: [DigitalPaperCellKey: HandwritingCell]
  public var assigneeId: String?
  public var urgent: Bool
  public var dueDate: String?
  public var savedObjectFields: [String: String]?

  public init(
    id: String,
    type: DigitalPaperRowType,
    objectId: String? = nil,
    height: Double = 88,
    cells: [DigitalPaperCellKey: HandwritingCell] = [:],
    assigneeId: String? = nil,
    urgent: Bool = false,
    dueDate: String? = nil,
    savedObjectFields: [String: String]? = nil
  ) {
    self.id = id
    self.type = type
    self.objectId = objectId
    self.height = max(44, height)
    self.cells = cells
    self.assigneeId = assigneeId
    self.urgent = urgent
    self.dueDate = dueDate
    self.savedObjectFields = savedObjectFields
  }

  public func recognizedValue(for key: DigitalPaperCellKey) -> String {
    cells[key]?.recognizedText ?? ""
  }

  public func generatedValue(for key: DigitalPaperCellKey) -> String {
    cells[key]?.generatedText ?? ""
  }

  public func updatingCell(_ key: DigitalPaperCellKey, renderedImageData: Data, at date: Date = Date()) -> DigitalPaperRow {
    var next = self
    let existing = next.cells[key] ?? HandwritingCell()
    next.cells[key] = HandwritingCell(
      renderedImageData: renderedImageData,
      recognizedText: existing.recognizedText,
      generatedText: existing.generatedText,
      status: .recognizing,
      phase: .htrWait,
      errorMessage: nil,
      updatedAt: date,
      correctedAt: existing.correctedAt,
      lastRecognizedStrokeUpdatedAt: existing.lastRecognizedStrokeUpdatedAt,
      lastRecognizedTextStrokeFingerprint: existing.lastRecognizedTextStrokeFingerprint
    )
    return next
  }

  public func correctingCell(_ key: DigitalPaperCellKey, text: String, at date: Date = Date()) -> DigitalPaperRow {
    var next = self
    let existing = next.cells[key] ?? HandwritingCell()
    next.cells[key] = existing.correctingText(text, at: date)
    return next
  }

  public func clearingCell(_ key: DigitalPaperCellKey) -> DigitalPaperRow {
    var next = self
    next.cells[key] = nil
    if key == .title {
      next.cells[.name] = nil
    }
    if key == .assignee {
      next.assigneeId = nil
    }
    if key == .dueDate {
      next.dueDate = nil
    }
    if key == .urgent {
      next.urgent = false
    }
    return next
  }

  public func applyingRecognition(_ update: DigitalPaperRecognitionUpdate, at date: Date = Date()) -> DigitalPaperRow {
    guard update.rowId == nil || update.rowId == id else { return self }
    var next = self
    let existing = next.cells[update.cellKey] ?? HandwritingCell(updatedAt: date)
    switch update.status {
    case .recognized:
      next.cells[update.cellKey] = existing.applyingRecognition(text: update.text, generatedText: update.generatedText, strokeUpdatedAt: existing.updatedAt, textStrokeFingerprint: update.textStrokeFingerprint, at: date)
    case .error:
      next.cells[update.cellKey] = existing.markingRecognitionFailed(
        update.errorMessage ?? "Recognition failed",
        recognizedText: update.text.isEmpty ? nil : update.text,
        generatedText: update.generatedText,
        textStrokeFingerprint: update.textStrokeFingerprint,
        at: date
      )
    case .idle, .recognizing:
      var cell = existing
      cell.status = update.status
      cell.phase = update.status == .recognizing ? update.phase : nil
      cell.errorMessage = update.errorMessage
      next.cells[update.cellKey] = cell
    }
    return next
  }

  public func resizing(to height: Double) -> DigitalPaperRow {
    var next = self
    next.height = max(44, height)
    return next
  }
}

public struct DigitalPaperRowPresentation: Equatable {
  public var extractedText: [PaperColumnKey: String]
  public var generatedText: [PaperColumnKey: String]
  public var payloadFields: [String: String]
  public var createPayloadCellKeys: [DigitalPaperCellKey]

  public init(
    row: DigitalPaperRow,
    titleBodySource: DigitalPaperTitleBodySource = .model,
    forceSingleLineTitleBody: Bool = false,
    personDisplayName: (String) -> String? = { _ in nil }
  ) {
    createPayloadCellKeys = DigitalPaperCellKey.createPayloadKeys(for: row.type)
    extractedText = Self.extractedDisplayText(for: row)
    generatedText = Self.generatedDisplayText(for: row, personDisplayName: personDisplayName)
    payloadFields = Self.payloadFields(
      for: row,
      titleBodySource: titleBodySource,
      forceSingleLineTitleBody: forceSingleLineTitleBody,
      keys: createPayloadCellKeys
    )
  }

  private static func extractedDisplayText(for row: DigitalPaperRow) -> [PaperColumnKey: String] {
    let rawTitle = row.recognizedValue(for: .title).isEmpty ? row.recognizedValue(for: .name) : row.recognizedValue(for: .title)
    let rawBody = row.recognizedValue(for: .body)
    let title = row.type == .task ? digitalPageTaskSingleLineText(rawTitle) : rawTitle
    let body = row.type == .task ? digitalPageTaskSingleLineText(rawBody) : rawBody
    let titleBodySeparator = row.type == .task ? " " : "\n"
    let titleBody = [title, body]
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
      .joined(separator: titleBodySeparator)
    let assigneeText: String
    if row.type == .task, !(row.assigneeId ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      assigneeText = ""
    } else {
      let recognizedAssignee = row.recognizedValue(for: .assignee)
      assigneeText = row.type == .task ? digitalPageTaskSingleLineText(recognizedAssignee) : recognizedAssignee
    }
    let recognizedDueDate = row.recognizedValue(for: .dueDate)
    let dueDateText = row.type == .task ? digitalPageTaskSingleLineText(recognizedDueDate) : recognizedDueDate
    let urgentText = row.recognizedValue(for: .urgent)
    return [
      .title: titleBody,
      .body: body,
      .assignee: digitalPageExtractedTextOrPlaceholder(assigneeText),
      .dueDate: dueDateText,
      .urgent: row.type == .task ? digitalPageTaskSingleLineText(urgentText) : urgentText,
    ]
  }

  private static func generatedDisplayText(
    for row: DigitalPaperRow,
    personDisplayName: (String) -> String?
  ) -> [PaperColumnKey: String] {
    let title = row.generatedValue(for: .title).trimmingCharacters(in: .whitespacesAndNewlines)
    let body = row.generatedValue(for: .body).trimmingCharacters(in: .whitespacesAndNewlines)
    let generatedAssignee = row.generatedValue(for: .assignee).trimmingCharacters(in: .whitespacesAndNewlines)
    let assigneeText: String
    if generatedAssignee == digitalPageNoExtractedTextPlaceholder {
      assigneeText = digitalPageNoExtractedTextPlaceholder
    } else {
      let assigneeId = (row.assigneeId ?? generatedAssignee).trimmingCharacters(in: .whitespacesAndNewlines)
      assigneeText = personDisplayName(assigneeId) ?? ""
    }
    return [
      .title: [title, body].filter { !$0.isEmpty }.joined(separator: "\n"),
      .body: body,
      .assignee: assigneeText,
      .dueDate: digitalPageDueDateDisplayText(row.generatedValue(for: .dueDate)),
      .urgent: digitalPageNormalizedUrgentText(
        recognizedText: row.recognizedValue(for: .urgent),
        generatedText: row.generatedValue(for: .urgent),
        urgent: row.urgent
      ),
    ]
  }

  private static func payloadFields(
    for row: DigitalPaperRow,
    titleBodySource: DigitalPaperTitleBodySource,
    forceSingleLineTitleBody: Bool,
    keys: [DigitalPaperCellKey]
  ) -> [String: String] {
    func preferred(_ key: DigitalPaperCellKey, titleBody: Bool = false) -> String {
      if titleBody {
        let value: String
        switch titleBodySource {
        case .ocr:
          value = digitalPageSemanticText(row.recognizedValue(for: key))
        case .model:
          let generated = digitalPageSemanticText(row.generatedValue(for: key))
          value = generated.isEmpty ? digitalPageSemanticText(row.recognizedValue(for: key)) : generated
        }
        return row.type == .task || forceSingleLineTitleBody ? digitalPageTaskSingleLineText(value) : value
      }
      let generated = digitalPageSemanticText(row.generatedValue(for: key))
      let value = generated.isEmpty ? digitalPageSemanticText(row.recognizedValue(for: key)) : generated
      return row.type == .task ? digitalPageTaskSingleLineText(value) : value
    }

    let selectedTitle = preferred(.title, titleBody: true)
    let selectedName = preferred(.name, titleBody: true)
    let titleBody = selectedTitle.isEmpty ? selectedName : selectedTitle
    let selectedBody = preferred(.body, titleBody: true)
    let body = selectedBody.isEmpty ? titleBody : selectedBody
    let extractedSeparator = row.type == .task || forceSingleLineTitleBody ? " " : "\n"
    let extracted = keys.map { key in
      preferred(key, titleBody: key.isTitleBody).trimmingCharacters(in: .whitespacesAndNewlines)
    }
      .filter { !$0.isEmpty }
      .joined(separator: extractedSeparator)
    var fields: [String: String] = [
      "title": titleBody,
      "body": body,
      "extracted": extracted,
    ]
    if row.type == .task {
      let urgentText = preferred(.urgent)
      fields["assignee"] = row.assigneeId ?? preferred(.assignee)
      fields["dueDate"] = row.dueDate ?? preferred(.dueDate)
      fields["urgent"] = row.urgent || digitalPageUrgentValue(urgentText) ? "true" : ""
    }
    return fields.filter { !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  }
}

/// Whether an open ink page has anything to write (MB-3): its ink or rows differ from what the last
/// save (or load) wrote, header recognition included. An idle page writes nothing, so `updatedAt` moves only when the ink does.
public func digitalPageHasUnsavedInk<Drawing: Equatable>(
  drawing: Drawing, baseDrawing: Drawing,
  headerDrawing: Drawing, baseHeaderDrawing: Drawing,
  rows: [DigitalPaperRow], baseRows: [DigitalPaperRow],
  headerCells: [DigitalPaperCellKey: HandwritingCell], baseHeaderCells: [DigitalPaperCellKey: HandwritingCell]
) -> Bool {
  drawing != baseDrawing || headerDrawing != baseHeaderDrawing || rows != baseRows || headerCells != baseHeaderCells
}

public struct DigitalPaperPage: Identifiable, Codable, Equatable, Sendable {
  public static let autosaveIntervalSeconds: TimeInterval = 3
  public static let headerProjectWidthRatio = 0.42

  public var id: String
  public var date: String
  public var name: String
  public var projectId: String?
  public var taskId: String?
  public var participants: [String]
  public var layout: DigitalPaperLayout
  public var tableLayout: PaperTableLayout
  public var headerCells: [DigitalPaperCellKey: HandwritingCell]
  public var rows: [DigitalPaperRow]
  public var regions: [DigitalInkRegion]
  public var createdAt: Date
  public var updatedAt: Date

  public init(
    id: String,
    date: String,
    name: String = "",
    projectId: String? = nil,
    taskId: String? = nil,
    participants: [String] = [],
    layout: DigitalPaperLayout = .grid,
    tableLayout: PaperTableLayout = PaperTableLayout(),
    headerCells: [DigitalPaperCellKey: HandwritingCell] = [:],
    rows: [DigitalPaperRow] = [],
    regions: [DigitalInkRegion] = [],
    createdAt: Date = Date(),
    updatedAt: Date = Date()
  ) {
    self.id = id
    self.date = date
    self.name = name
    self.projectId = projectId
    self.taskId = taskId
    self.participants = participants
    self.layout = layout
    self.tableLayout = tableLayout
    self.headerCells = headerCells
    self.rows = rows
    self.regions = regions
    self.createdAt = createdAt
    self.updatedAt = updatedAt
  }

  enum CodingKeys: String, CodingKey {
    case id
    case date
    case name
    case projectId
    case taskId
    case participants
    case layout
    case tableLayout
    case headerCells
    case rows
    case regions
    case createdAt
    case updatedAt
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.id = try container.decode(String.self, forKey: .id)
    self.date = try container.decodeIfPresent(String.self, forKey: .date) ?? ""
    self.name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
    self.projectId = try container.decodeIfPresent(String.self, forKey: .projectId)
    self.taskId = try container.decodeIfPresent(String.self, forKey: .taskId)
    self.participants = try container.decodeIfPresent([String].self, forKey: .participants) ?? []
    self.layout = try container.decodeIfPresent(DigitalPaperLayout.self, forKey: .layout) ?? .grid
    self.tableLayout = try container.decodeIfPresent(PaperTableLayout.self, forKey: .tableLayout) ?? PaperTableLayout()
    self.headerCells = try container.decodeIfPresent([DigitalPaperCellKey: HandwritingCell].self, forKey: .headerCells) ?? [:]
    self.rows = try container.decodeIfPresent([DigitalPaperRow].self, forKey: .rows) ?? []
    self.regions = try container.decodeIfPresent([DigitalInkRegion].self, forKey: .regions) ?? []
    self.createdAt = try container.decodeIfPresent(Date.self, forKey: .createdAt) ?? Date()
    self.updatedAt = try container.decodeIfPresent(Date.self, forKey: .updatedAt) ?? Date()
  }

  public var isPortraitOnly: Bool { true }

  public func applyingObjectMetadata(
    date: String? = nil,
    name: String? = nil,
    projectId: String? = nil,
    taskId: String? = nil,
    participants: [String]? = nil,
    at updatedAt: Date = Date()
  ) -> DigitalPaperPage {
    var next = self
    if let date, !date.isEmpty {
      next.date = date
      if next.headerCells[.date]?.recognizedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
        next.headerCells[.date] = HandwritingCell(recognizedText: date, status: .recognized, updatedAt: updatedAt)
      }
    }
    if let name, !name.isEmpty {
      next.name = name
      if next.headerCells[.name]?.recognizedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
        next.headerCells[.name] = HandwritingCell(recognizedText: name, status: .recognized, updatedAt: updatedAt)
      }
    }
    if let projectId, !projectId.isEmpty {
      next.projectId = projectId
      if next.headerCells[.project]?.recognizedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
        next.headerCells[.project] = HandwritingCell(recognizedText: projectId, status: .recognized, updatedAt: updatedAt)
      }
    }
    if let taskId, !taskId.isEmpty {
      next.taskId = taskId
      if next.headerCells[.task]?.recognizedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
        next.headerCells[.task] = HandwritingCell(recognizedText: taskId, status: .recognized, updatedAt: updatedAt)
      }
    }
    if let participants, !participants.isEmpty {
      next.participants = participants
      if next.headerCells[.participants]?.recognizedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
        next.headerCells[.participants] = HandwritingCell(recognizedText: participants.joined(separator: ", "), status: .recognized, updatedAt: updatedAt)
      }
    }
    return next
  }

  public var rowsForInfiniteScroll: [DigitalPaperRow] {
    rows + [DigitalPaperRow(id: "new_\(rows.count + 1)", type: .task)]
  }

  public var relatedTaskIds: [String] {
    rows.compactMap { $0.type == .task ? $0.objectId : nil }
  }

  public var relatedNoteIds: [String] {
    rows.compactMap { $0.type == .note ? $0.objectId : nil }
  }

  public func rowSlugCell(rowId: String) -> HandwritingCell? {
    rows.first { $0.id == rowId }?.cells[.rowType]
  }

  public func rowIndex(atY y: Double) -> Int? {
    var offset = 0.0
    for (index, row) in rows.enumerated() {
      offset += row.height
      if y <= offset { return index }
    }
    return rows.indices.last
  }

  public func rowAndCellForStrokeMidpoint(x: Double, y: Double) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    guard let rowIndex = rowIndex(atY: y),
          rows.indices.contains(rowIndex),
          let cellKey = tableLayout.cellKey(atX: x) else { return nil }
    return (rows[rowIndex].id, cellKey)
  }

  public func visibleRowAndCellForStrokeMidpoint(x: Double, y: Double) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    guard let cellKey = tableLayout.cellKey(atX: x) else { return nil }
    var offset = 0.0
    for row in rowsForInfiniteScroll {
      offset += row.height
      if y <= offset {
        return (row.id, cellKey)
      }
    }
    guard let row = rowsForInfiniteScroll.last else { return nil }
    return (row.id, cellKey)
  }

  public func headerCellKey(atX x: Double, totalWidth: Double) -> DigitalPaperCellKey? {
    guard totalWidth > 0, x >= 0, x < totalWidth else { return nil }
    return x < totalWidth * Self.headerProjectWidthRatio ? .project : .participants
  }

  public func shouldMaterializeBottomRowForStrokeMidpoint(x: Double, y: Double) -> Bool {
    guard let target = visibleRowAndCellForStrokeMidpoint(x: x, y: y) else { return false }
    return target.rowId.hasPrefix("new_") && ![DigitalPaperCellKey.rowType, .create].contains(target.cellKey)
  }

  public func createPayloadFields(
    for row: DigitalPaperRow,
    titleBodySource: DigitalPaperTitleBodySource = .model,
    forceSingleLineTitleBody: Bool = false
  ) -> [String: String] {
    DigitalPaperRowPresentation(
      row: row,
      titleBodySource: titleBodySource,
      forceSingleLineTitleBody: forceSingleLineTitleBody
    ).payloadFields
  }

  public func createPayloadValidationError(
    for row: DigitalPaperRow,
    titleBodySource: DigitalPaperTitleBodySource = .model,
    forceSingleLineTitleBody: Bool = false
  ) -> String? {
    if row.objectId != nil { return "Row has already been created." }
    if row.id.hasPrefix("new_") { return "Write in a real row before creating an object." }

    let fields = createPayloadFields(for: row, titleBodySource: titleBodySource, forceSingleLineTitleBody: forceSingleLineTitleBody)
    let title = fields["title"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let body = fields["body"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if title.isEmpty { return "Title is required." }
    if body.isEmpty { return "Body is required." }

    let createCells = DigitalPaperCellKey.createPayloadKeys(for: row.type).compactMap { row.cells[$0] }
    if createCells.contains(where: { $0.status == .recognizing }) {
      return "Handwriting recognition is still running."
    }
    if createCells.contains(where: { $0.status == .error }) {
      return "Resolve handwriting recognition errors before creating."
    }

    let dueDate = fields["dueDate"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if row.type == .task,
       !dueDate.isEmpty,
       dueDate.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) == nil {
      return "Due date must be YYYY-MM-DD."
    }

    return nil
  }

  public func canCreateObject(from row: DigitalPaperRow) -> Bool {
    createPayloadValidationError(for: row) == nil
  }

  public func headerInkCells(updatedAt: Date = Date()) -> [DigitalInkCell] {
    var cells = headerCells
    func setDefault(_ key: DigitalPaperCellKey, _ value: String) {
      guard cells[key] == nil, !value.isEmpty else { return }
      cells[key] = HandwritingCell(recognizedText: value, status: .recognized, updatedAt: updatedAt)
    }
    setDefault(.date, date)
    setDefault(.name, name)
    setDefault(.project, projectId ?? "")
    setDefault(.task, taskId ?? "")
    setDefault(.participants, participants.joined(separator: ", "))
    return cells.map { key, cell in
      DigitalInkCell(key: key, handwritingCell: cell)
    }.sorted { $0.key.rawValue < $1.key.rawValue }
  }

  public func inkDocument(freeformStrokes: [DigitalInkStroke] = []) -> DigitalPaperInkDocument {
    var offset = 0.0
    let inkRows = rows.map { row -> DigitalInkRow in
      let start = offset
      offset += row.height
      return DigitalInkRow(
        id: row.id,
        type: row.type,
        objectId: row.objectId,
        savedObjectFields: row.savedObjectFields,
        startOffset: start,
        endOffset: offset,
        height: row.height,
        cells: row.cells.map { key, cell in
          DigitalInkCell(key: key, handwritingCell: cell)
        }.sorted { $0.key.rawValue < $1.key.rawValue }
      )
    }
    if layout == .freeform {
      // Freeform: ink lives in the page-level stroke store; rows are the
      // materialized projection of region groups and carry no cell ink.
      return DigitalPaperInkDocument(
        paperId: id,
        createdAt: createdAt,
        updatedAt: updatedAt,
        layout: .freeform,
        rows: inkRows,
        strokes: freeformStrokes,
        regions: regions
      )
    }
    return DigitalPaperInkDocument(
      paperId: id,
      createdAt: createdAt,
      updatedAt: updatedAt,
      tableLayout: tableLayout,
      headerCells: headerInkCells(updatedAt: updatedAt),
      rows: inkRows
    )
  }
}

public protocol HandwritingTextRecognizer: Sendable {
  func recognizeText(fromImageData imageData: Data) async throws -> String
}

public struct DigitalPaperRecognitionUpdate: Equatable, Sendable {
  public var rowId: String?
  public var cellKey: DigitalPaperCellKey
  public var status: HandwritingRecognitionStatus
  public var phase: HandwritingRecognitionPhase?
  public var text: String
  public var generatedText: String?
  public var errorMessage: String?
  public var textStrokeFingerprint: String?

  public init(rowId: String?, cellKey: DigitalPaperCellKey, status: HandwritingRecognitionStatus, phase: HandwritingRecognitionPhase? = nil, text: String = "", generatedText: String? = nil, errorMessage: String? = nil, textStrokeFingerprint: String? = nil) {
    self.rowId = rowId
    self.cellKey = cellKey
    self.status = status
    self.phase = phase
    self.text = text
    self.generatedText = generatedText
    self.errorMessage = errorMessage
    self.textStrokeFingerprint = textStrokeFingerprint
  }
}

public struct DigitalPaperRowResizePolicy: Equatable, Sendable {
  public enum Target: Equatable, Sendable {
    case realRow(Int)
    case bottomPlaceholder
  }

  public init() {}

  public func editableRowIndex(forRenderedRowBorderIndex index: Int, realRowCount: Int) -> Int? {
    guard index >= 0, index < realRowCount else { return nil }
    return index
  }

  public func target(forRenderedRowBorderIndex index: Int, realRowCount: Int) -> Target? {
    guard index >= 0 else { return nil }
    if let rowIndex = editableRowIndex(forRenderedRowBorderIndex: index, realRowCount: realRowCount) {
      return .realRow(rowIndex)
    }
    return index == realRowCount ? .bottomPlaceholder : nil
  }
}

public func digitalPageCanChangeRowType(rowId _: String) -> Bool {
  true
}

public enum DigitalPaperEditKind: String, Codable, Sendable {
  case ink
  case erase
  case resizeRow
  case changeRowType
  case updatePickerValue
  case correctRecognition
  case createObjectFromRow
}

public struct DigitalPaperUndoEntry: Codable, Equatable, Sendable {
  public var kind: DigitalPaperEditKind
  public var paperBeforeEdit: DigitalPaperPage
  public var createdAt: Date

  public init(kind: DigitalPaperEditKind, paperBeforeEdit: DigitalPaperPage, createdAt: Date = Date()) {
    self.kind = kind
    self.paperBeforeEdit = paperBeforeEdit
    self.createdAt = createdAt
  }
}

public struct DigitalPaperEditingSession: Equatable, Sendable {
  public var page: DigitalPaperPage
  public var undoStack: [DigitalPaperUndoEntry]
  public var lastAutosavedAt: Date?
  public var lastAutosaveError: String?

  public init(page: DigitalPaperPage, undoStack: [DigitalPaperUndoEntry] = [], lastAutosavedAt: Date? = nil, lastAutosaveError: String? = nil) {
    self.page = page
    self.undoStack = undoStack
    self.lastAutosavedAt = lastAutosavedAt
    self.lastAutosaveError = lastAutosaveError
  }

  public var canUndo: Bool { !undoStack.isEmpty }

  public mutating func recordEdit(_ kind: DigitalPaperEditKind, apply: (inout DigitalPaperPage) -> Void) {
    undoStack.append(DigitalPaperUndoEntry(kind: kind, paperBeforeEdit: page))
    apply(&page)
    page.updatedAt = Date()
  }

  public mutating func undoLastEdit() {
    guard let entry = undoStack.popLast() else { return }
    page = entry.paperBeforeEdit
  }

  public mutating func applyRecognition(_ update: DigitalPaperRecognitionUpdate, at date: Date = Date()) {
    recordEdit(.correctRecognition) { draft in
      if let rowId = update.rowId, let index = draft.rows.firstIndex(where: { $0.id == rowId }) {
        draft.rows[index] = draft.rows[index].applyingRecognition(update, at: date)
      } else {
        let existing = draft.headerCells[update.cellKey] ?? HandwritingCell(updatedAt: date)
        switch update.status {
        case .recognized:
          draft.headerCells[update.cellKey] = existing.applyingRecognition(text: update.text, generatedText: update.generatedText, strokeUpdatedAt: existing.updatedAt, textStrokeFingerprint: update.textStrokeFingerprint, at: date)
        case .error:
          draft.headerCells[update.cellKey] = existing.markingRecognitionFailed(update.errorMessage ?? "Recognition failed", at: date)
        case .idle, .recognizing:
          var cell = existing
          cell.status = update.status
          cell.phase = update.status == .recognizing ? update.phase : nil
          cell.errorMessage = update.errorMessage
          draft.headerCells[update.cellKey] = cell
        }
      }
    }
  }

  public mutating func recordObjectCreation(rowId: String, objectId: String, savedObjectFields: [String: String]? = nil) {
    recordEdit(.createObjectFromRow) { draft in
      if let index = draft.rows.firstIndex(where: { $0.id == rowId }) {
        draft.rows[index].objectId = objectId
        draft.rows[index].savedObjectFields = savedObjectFields
      }
    }
  }
}

public enum DigitalPaperAutosavePhase: String, Codable, Equatable, Sendable {
  case checkpointInk
  case checkpointRecognition
  case commitLinkedObjects
}

public struct DigitalPaperAutosavePlan: Equatable, Sendable {
  public var phases: [DigitalPaperAutosavePhase]
  public var requiresInkBeforeRecognition: Bool

  public init(phases: [DigitalPaperAutosavePhase] = [.checkpointInk, .checkpointRecognition, .commitLinkedObjects], requiresInkBeforeRecognition: Bool = true) {
    self.phases = phases
    self.requiresInkBeforeRecognition = requiresInkBeforeRecognition
  }
}

// MARK: - Autosave status

/// Editor status text for a failed autosave. A layout mismatch right after a
/// layout change is transient (the panel is still writing the TOML): the
/// repeating autosave retries and succeeds once the TOML matches, so it must
/// not read as a permanent failure.
public func digitalPageSaveFailureStatus(_ error: Error) -> String {
  if case DigitalPaperInkDocumentError.layoutMismatch = error { return "Waiting for layout…" }
  return "Save failed"
}
