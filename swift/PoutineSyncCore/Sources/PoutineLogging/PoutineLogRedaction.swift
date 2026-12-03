import Foundation

/// The Swift reader of the one log-redaction policy (PV1, SEC-7):
/// shared/contracts/log-redaction/policy.json, generated into `LogRedactionPolicy`. It is the
/// allow-list `src/services/logRedaction.ts` applies, for the flat values a native log line
/// carries: only a known-safe key keeps a token-shaped value (still scrubbed of secrets, emails,
/// URLs, paths and phone numbers), a path-like key keeps an extension and a hash, a secret key
/// keeps nothing, and every other string keeps only its length. Lengths and the hash count
/// UTF-16 code units, as JavaScript does. shared/contracts/log-redaction/cases.json is the
/// vector both languages run (LogRedactionContractTests).
public enum PoutineLogRedaction {
  /// The redacted form of one field.
  public static func redact(key: String, value: PoutineNativeLogValue) -> PoutineNativeLogValue {
    switch value {
    case .bool:
      return value
    case .string(let string) where matches(redactionMarker, string):
      return value
    case .int, .double:
      return isSecretKey(key) && !matches(tokenCountKey, key) ? .string("[redacted:secret]") : value
    case .string(let string):
      return isSecretKey(key) ? .string("[redacted:secret]") : .string(redactKeyedString(string, key: key))
    case .stringArray(let values):
      if isSecretKey(key) { return .string("[redacted:secret]") }
      return .stringArray(values.prefix(LogRedactionPolicy.maxArrayItems).map { item in
        matches(redactionMarker, item) ? item : redactKeyedString(item, key: key)
      })
    }
  }

  /// A path or URL as `[path:<hash>.<ext>]`: the same path always gives the same token.
  public static func pathToken(_ value: String) -> String {
    let bare = pathTokenStrip.reduce(value) { text, pattern in replace(pattern, in: text) { _ in "" } }
    let name = split(bare, on: pathTokenSeparator).last ?? ""
    let ext = firstCapture(pathTokenExtension, in: name)
    return "[path:\(fnv1a32Hex(bare))\(ext.map { ".\($0)" } ?? "")]"
  }

  /// Scrubs secrets, emails, URLs, paths and phone numbers from a string that keeps its value.
  public static func redactString(_ value: String) -> String {
    let units = Array(value.utf16)
    let capped = units.count > LogRedactionPolicy.maxStringLength
      ? String(decoding: units.prefix(LogRedactionPolicy.maxStringLength), as: UTF16.self) + "…"
      : value
    return stringPatterns.reduce(capped) { output, entry in
      replace(entry.regex, in: output) { match in
        switch entry.token {
        case "path": return pathToken(match)
        case "fileUrlPath": return pathToken(String(match.dropFirst("file://".count)))
        default: return entry.replacement ?? ""
        }
      }
    }
  }

  private static func redactKeyedString(_ value: String, key: String) -> String {
    if value.isEmpty { return value }
    if isPathKey(key) { return pathToken(value) }
    if key == "frames" { return matches(frameShape, value) ? value : textToken(value) }
    let fits = value.utf16.count <= LogRedactionPolicy.maxSafeValueLength
      && (LogRedactionPolicy.safeTextKeys.contains(key) || !value.contains { $0.isWhitespace })
    guard isSafeKey(key), fits else { return textToken(value) }
    return redactString(value)
  }

  private static func textToken(_ value: String) -> String {
    "[redacted:string,\(value.utf16.count)]"
  }

  private static func isSafeKey(_ key: String) -> Bool {
    LogRedactionPolicy.safeKeys.contains(key) || LogRedactionPolicy.safeTextKeys.contains(key) || matches(safeKeySuffix, key)
  }

  private static func isPathKey(_ key: String) -> Bool {
    LogRedactionPolicy.pathKeys.contains(key) || matches(pathKeySuffix, key)
  }

  private static func isSecretKey(_ key: String) -> Bool {
    matches(sensitiveKey, key)
  }

  // MARK: - Compiled policy

  private struct CompiledPattern {
    let regex: NSRegularExpression
    let replacement: String?
    let token: String?
  }

  private static func compile(_ pattern: String, ignoreCase: Bool = false) -> NSRegularExpression {
    do {
      return try NSRegularExpression(pattern: pattern, options: ignoreCase ? [.caseInsensitive] : [])
    } catch {
      // The generated policy is compiled by LogRedactionContractTests; a bad pattern is a build defect.
      preconditionFailure("log-redaction policy pattern does not compile: \(pattern)")
    }
  }

  private static let safeKeySuffix = compile("[a-z0-9](?:\(LogRedactionPolicy.safeKeySuffixes.joined(separator: "|")))$")
  private static let pathKeySuffix = compile("[a-z0-9](?:\(LogRedactionPolicy.pathKeySuffixes.joined(separator: "|")))$")
  private static let sensitiveKey = compile(LogRedactionPolicy.sensitiveKey, ignoreCase: true)
  private static let tokenCountKey = compile(LogRedactionPolicy.tokenCountKey, ignoreCase: true)
  private static let frameShape = compile(LogRedactionPolicy.frameShape)
  private static let redactionMarker = compile(LogRedactionPolicy.redactionMarker)
  private static let pathTokenStrip = LogRedactionPolicy.pathTokenStrip.map { compile($0) }
  private static let pathTokenSeparator = compile(LogRedactionPolicy.pathTokenSeparator)
  private static let pathTokenExtension = compile(LogRedactionPolicy.pathTokenExtension)
  private static let stringPatterns = LogRedactionPolicy.stringPatterns.map { entry in
    CompiledPattern(regex: compile(entry.pattern, ignoreCase: entry.ignoreCase), replacement: entry.replacement, token: entry.token)
  }

  // MARK: - Regex helpers (NSString ranges are UTF-16, as in JavaScript)

  private static func matches(_ regex: NSRegularExpression, _ value: String) -> Bool {
    regex.firstMatch(in: value, range: NSRange(location: 0, length: (value as NSString).length)) != nil
  }

  private static func replace(_ regex: NSRegularExpression, in value: String, with replacement: (String) -> String) -> String {
    let text = value as NSString
    let found = regex.matches(in: value, range: NSRange(location: 0, length: text.length))
    guard !found.isEmpty else { return value }
    let output = NSMutableString(string: value)
    for match in found.reversed() {
      output.replaceCharacters(in: match.range, with: replacement(text.substring(with: match.range)))
    }
    return output as String
  }

  private static func split(_ value: String, on regex: NSRegularExpression) -> [String] {
    let text = value as NSString
    var parts: [String] = []
    var start = 0
    for match in regex.matches(in: value, range: NSRange(location: 0, length: text.length)) {
      parts.append(text.substring(with: NSRange(location: start, length: match.range.location - start)))
      start = match.range.location + match.range.length
    }
    parts.append(text.substring(from: start))
    return parts
  }

  private static func firstCapture(_ regex: NSRegularExpression, in value: String) -> String? {
    let text = value as NSString
    guard let match = regex.firstMatch(in: value, range: NSRange(location: 0, length: text.length)),
          match.numberOfRanges > 1, match.range(at: 1).location != NSNotFound else { return nil }
    return text.substring(with: match.range(at: 1))
  }

  /// 32-bit FNV-1a over UTF-16 code units, as `fnv1a32Hex` (src/domain/fnv1a.ts).
  private static func fnv1a32Hex(_ value: String) -> String {
    var hash: UInt32 = 0x811C_9DC5
    for unit in value.utf16 {
      hash ^= UInt32(unit)
      hash = hash &* 0x0100_0193
    }
    let hex = String(hash, radix: 16)
    return String(repeating: "0", count: 8 - hex.count) + hex
  }
}
