import Foundation
import PoutineRegistry

/// The one rule for a web source's identity (RULE-1): the canonical URI
/// (`canonicalizeSourceUri`, src/domain/sources.ts) and the source id derived from it
/// (`sourceIdForWebUri`), so a link clipped on iOS and on the Mac is the same source and a
/// re-clip lands on it. Both implementations are held to the shared vectors in
/// shared/contracts/source-uri/cases.json (src/domain/sourceUriContract.test.ts and the Swift
/// SourceUriIdentityTests).
///
/// The TypeScript rule runs the WHATWG URL parser; this is the same steps for the absolute
/// http(s) URLs a share or a clip hands over (already serialised by the browser): lower-case
/// scheme and host, the fragment kept (hash-routed apps), no default port, no trailing slashes on a non-root path, the
/// tracking parameters removed and the query re-serialised as sorted
/// `application/x-www-form-urlencoded` (URLSearchParams.sort). Anything else is returned
/// trimmed, as the TypeScript rule does for text it cannot parse.
public enum SourceUriIdentity {
  /// URLSearchParams names `canonicalizeSourceUri` removes.
  public static let removableParameters: Set<String> = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"]

  public static func canonicalize(_ uri: String) -> String {
    let trimmed = uri.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let schemeEnd = trimmed.range(of: "://") else { return trimmed }
    let scheme = trimmed[..<schemeEnd.lowerBound].lowercased()
    guard scheme == "http" || scheme == "https" else { return trimmed }
    var rest = String(trimmed[schemeEnd.upperBound...])
    // The fragment is part of the identity (FR15): hash-routed web apps keep one source per route.
    var fragment: String?
    if let hash = rest.firstIndex(of: "#") {
      fragment = String(rest[rest.index(after: hash)...])
      rest = String(rest[..<hash])
    }
    var query: String?
    if let mark = rest.firstIndex(of: "?") {
      query = String(rest[rest.index(after: mark)...])
      rest = String(rest[..<mark])
    }
    let authorityEnd = rest.firstIndex(where: { $0 == "/" || $0 == "\\" }) ?? rest.endIndex
    let authority = String(rest[..<authorityEnd])
    var path = String(rest[authorityEnd...]).replacingOccurrences(of: "\\", with: "/")

    var userinfo = ""
    var hostPort = authority
    if let at = authority.lastIndex(of: "@") {
      userinfo = String(authority[...at])
      hostPort = String(authority[authority.index(after: at)...])
    }
    var host = hostPort
    var port = ""
    if let colon = hostPort.lastIndex(of: ":"), !hostPort.hasSuffix("]") || hostPort.contains("]:") {
      host = String(hostPort[..<colon])
      port = String(hostPort[hostPort.index(after: colon)...])
    }
    host = host.lowercased()
    guard !host.isEmpty else { return trimmed }
    if !port.isEmpty {
      guard let number = Int(port) else { return trimmed }
      port = (scheme == "https" && number == 443) || (scheme == "http" && number == 80) ? "" : String(number)
    }

    path = normalizedPath(path)
    if path != "/" {
      while path.hasSuffix("/") { path.removeLast() }
      if path.isEmpty { path = "/" }
    }

    var result = "\(scheme)://\(userinfo)\(host)\(port.isEmpty ? "" : ":\(port)")\(path)"
    let pairs = parseForm(query ?? "").filter { !removableParameters.contains($0.name) }
    let sorted = pairs.enumerated().sorted { lhs, rhs in
      let order = compareUTF16(lhs.element.name, rhs.element.name)
      return order == 0 ? lhs.offset < rhs.offset : order < 0
    }.map(\.element)
    let serialized = sorted.map { "\(formEncode($0.name))=\(formEncode($0.value))" }.joined(separator: "&")
    if !serialized.isEmpty { result += "?\(serialized)" }
    if let fragment { result += "#\(fragmentEncode(fragment))" }
    return result
  }

  /// The WHATWG fragment percent-encode set beyond controls: space, `"`, `<`, `>`, and the backtick.
  static func fragmentEncode(_ fragment: String) -> String {
    var out = ""
    for byte in fragment.utf8 {
      if byte <= 0x20 || byte == 0x7F || byte == 0x22 || byte == 0x3C || byte == 0x3E || byte == 0x60 {
        out += String(format: "%%%02X", byte)
      } else {
        out += String(decoding: [byte], as: UTF8.self)
      }
    }
    return out
  }

  /// `sourceIdForWebUri`: `source_<host without www, id-safe>_<FNV-1a 32 of the canonical URI>`;
  /// nil when the URI has no web host.
  public static func sourceId(forWebUri uri: String) -> String? {
    let canonical = canonicalize(uri)
    guard let schemeEnd = canonical.range(of: "://") else { return nil }
    let afterScheme = canonical[schemeEnd.upperBound...]
    let authority = afterScheme.prefix { $0 != "/" && $0 != "?" }
    let hostPort = authority.split(separator: "@", omittingEmptySubsequences: false).last.map(String.init) ?? ""
    var host = hostPort.split(separator: ":", omittingEmptySubsequences: false).first.map(String.init) ?? ""
    if host.hasPrefix("www.") { host.removeFirst(4) }
    let safe = idSafePart(host)
    guard !safe.isEmpty else { return nil }
    return "\(KindRegistry.idStart("source"))\(safe)_\(fnv1a32Hex(canonical))"
  }

  // MARK: Steps

  /// `idSafePartOrEmpty` (src/domain/ids.ts).
  static func idSafePart(_ value: String) -> String {
    let folded = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().decomposedStringWithCompatibilityMapping
    var result = ""
    var pendingUnderscore = false
    for scalar in folded.unicodeScalars {
      if (0x300 ... 0x36F).contains(scalar.value) { continue }
      if ("a" ... "z").contains(scalar) || ("0" ... "9").contains(scalar) {
        if pendingUnderscore, !result.isEmpty { result += "_" }
        pendingUnderscore = false
        result.unicodeScalars.append(scalar)
      } else {
        pendingUnderscore = true
      }
    }
    return result
  }

  /// `fnv1a32Hex` (src/domain/fnv1a.ts): 32-bit FNV-1a over UTF-16 code units, 8 hex digits.
  static func fnv1a32Hex(_ text: String) -> String {
    var hash: UInt32 = 0x811C_9DC5
    for unit in text.utf16 {
      hash ^= UInt32(unit)
      hash = hash &* 0x0100_0193
    }
    let hex = String(hash, radix: 16)
    return String(repeating: "0", count: 8 - hex.count) + hex
  }

  /// The WHATWG path state for a special scheme: dot segments resolved, the path
  /// percent-encode set (C0 controls, space, `"`, `#`, `<`, `>`, `?`, `` ` ``, `{`, `}`, and
  /// everything above `~`) encoded, existing `%XX` kept.
  static func normalizedPath(_ raw: String) -> String {
    guard !raw.isEmpty else { return "/" }
    var segments: [String] = []
    let parts = raw.dropFirst().split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    for (index, part) in parts.enumerated() {
      let lowered = part.lowercased()
      let isLast = index == parts.count - 1
      if lowered == ".." || lowered == ".%2e" || lowered == "%2e." || lowered == "%2e%2e" {
        if !segments.isEmpty { segments.removeLast() }
        if isLast { segments.append("") }
      } else if lowered == "." || lowered == "%2e" {
        if isLast { segments.append("") }
      } else {
        segments.append(percentEncodePath(part))
      }
    }
    return "/" + segments.joined(separator: "/")
  }

  private static func percentEncodePath(_ segment: String) -> String {
    var result = ""
    for byte in segment.utf8 {
      let encode = byte < 0x21 || byte > 0x7E || [0x22, 0x23, 0x3C, 0x3E, 0x3F, 0x60, 0x7B, 0x7D].contains(byte)
      result += encode ? String(format: "%%%02X", byte) : String(UnicodeScalar(byte))
    }
    return result
  }

  /// `application/x-www-form-urlencoded` parsing (URLSearchParams).
  static func parseForm(_ query: String) -> [(name: String, value: String)] {
    query.split(separator: "&", omittingEmptySubsequences: true).map { pair in
      let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
      let name = percentDecode(String(parts[0]).replacingOccurrences(of: "+", with: " "))
      let value = parts.count > 1 ? percentDecode(String(parts[1]).replacingOccurrences(of: "+", with: " ")) : ""
      return (name, value)
    }
  }

  private static func percentDecode(_ text: String) -> String {
    let bytes = Array(text.utf8)
    var out: [UInt8] = []
    var index = 0
    while index < bytes.count {
      if bytes[index] == 0x25, index + 2 < bytes.count, let high = hexValue(bytes[index + 1]), let low = hexValue(bytes[index + 2]) {
        out.append(high << 4 | low)
        index += 3
      } else {
        out.append(bytes[index])
        index += 1
      }
    }
    return String(decoding: out, as: UTF8.self)
  }

  private static func hexValue(_ byte: UInt8) -> UInt8? {
    switch byte {
    case 0x30 ... 0x39: byte - 0x30
    case 0x41 ... 0x46: byte - 0x41 + 10
    case 0x61 ... 0x66: byte - 0x61 + 10
    default: nil
    }
  }

  /// The `application/x-www-form-urlencoded` byte serializer.
  static func formEncode(_ text: String) -> String {
    var result = ""
    for byte in text.utf8 {
      switch byte {
      case 0x2A, 0x2D, 0x2E, 0x5F, 0x30 ... 0x39, 0x41 ... 0x5A, 0x61 ... 0x7A:
        result.unicodeScalars.append(UnicodeScalar(byte))
      case 0x20:
        result += "+"
      default:
        result += String(format: "%%%02X", byte)
      }
    }
    return result
  }

  /// JavaScript string order (UTF-16 code units), as URLSearchParams.sort compares names.
  private static func compareUTF16(_ lhs: String, _ rhs: String) -> Int {
    for (a, b) in zip(lhs.utf16, rhs.utf16) where a != b { return a < b ? -1 : 1 }
    return lhs.utf16.count == rhs.utf16.count ? 0 : (lhs.utf16.count < rhs.utf16.count ? -1 : 1)
  }
}
