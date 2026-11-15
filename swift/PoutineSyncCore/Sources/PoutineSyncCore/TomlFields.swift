import Foundation
import PoutineJSHost

/// Top-level TOML field reads (RULE-1). The parser is `readTomlTopFields` in src/domain/tomlReader.ts,
/// on the runtime `VaultIdentity.installRuntime` installs. This target names no JavaScriptCore
/// (SYNC-5). A read does not build a context.
public enum TomlFields {
  public enum Value: Equatable, Sendable {
    /// A quoted string, escapes resolved.
    case string(String)
    /// A bare value as written, comment removed: `2026-03-04`, `2026-10-01T09:00:00Z`, `true`, `42`.
    case bare(String)
    /// An inline list; entries that are not strings are left out.
    case strings([String])

    /// The text of a string or a bare scalar; nil for a list.
    public var text: String? {
      switch self {
      case .string(let value), .bare(let value): return value
      case .strings: return nil
      }
    }

    /// The entries of a list; nil for anything else.
    public var list: [String]? {
      if case .strings(let values) = self { return values }
      return nil
    }
  }

  /// Every top-level key of `text` before the first table header. A key written twice keeps its first value.
  public static func read(_ text: String) -> [String: Value] {
    let wires = VaultIdentity.withRuntime { json($0, "readTomlFields", [text], as: [String: Wire].self) }
    var result: [String: Value] = [:]
    for (key, wire) in wires {
      switch wire.kind {
      case "string":
        guard let text = wire.text else { preconditionFailure("toml field \(key) has no text") }
        result[key] = .string(text)
      case "bare":
        guard let text = wire.text else { preconditionFailure("toml field \(key) has no text") }
        result[key] = .bare(text)
      case "strings":
        result[key] = .strings(wire.list ?? [])
      default:
        preconditionFailure("toml field \(key) kind \(wire.kind)")
      }
    }
    return result
  }

  /// A string value, or a bare scalar's text, for `key`; nil when absent or a list.
  public static func string(_ key: String, in text: String) -> String? {
    VaultIdentity.withRuntime { jsonOptional($0, "tomlFieldString", [key, text], as: String.self) }
  }

  /// A list of strings for `key`; nil when absent or not a list.
  public static func strings(_ key: String, in text: String) -> [String]? {
    VaultIdentity.withRuntime { jsonOptional($0, "tomlFieldStrings", [key, text], as: [String].self) }
  }

  /// The instant a TOML date-time value names, quoted or bare, with or without fractional seconds; nil for anything else.
  public static func instant(_ value: Value?) -> Date? {
    guard let text = value?.text else { return nil }
    guard let ms = VaultIdentity.withRuntime({ jsonOptional($0, "tomlFieldInstant", [text], as: Double.self) }) else { return nil }
    return Date(timeIntervalSince1970: ms / 1000)
  }

  private struct Wire: Decodable {
    var kind: String
    var text: String?
    var list: [String]?
  }
}

/// TOML basic string literals (`"…"`), the TypeScript writer (`tomlBasicString`). Capture writes
/// through this (`CaptureObjectFiles.literal`), not a second escaper. Same runtime as `TomlFields`.
public enum TomlString {
  /// `value` as a quoted TOML basic string.
  public static func basic(_ value: String) -> String {
    VaultIdentity.withRuntime { call($0, "tomlBasicString", [value]) }
  }

  /// The escaped body of a basic string (no surrounding quotes).
  public static func escaped(_ value: String) -> String {
    VaultIdentity.withRuntime { call($0, "tomlEscapedBasicString", [value]) }
  }
}

private func call(_ runtime: any JSBundleRuntime, _ method: String, _ strings: [String]) -> String {
  switch runtime.callString(method, strings: strings) {
  case let .success(value): return value
  case let .failure(failure): preconditionFailure("toml \(method) failed: \(failure)")
  }
}

private func json<T: Decodable>(_ runtime: any JSBundleRuntime, _ method: String, _ strings: [String], as type: T.Type) -> T {
  decode(call(runtime, method, strings), as: type, method: method)
}

private func jsonOptional<T: Decodable>(_ runtime: any JSBundleRuntime, _ method: String, _ strings: [String], as type: T.Type) -> T? {
  let text = call(runtime, method, strings)
  if text == "null" { return nil }
  return decode(text, as: type, method: method)
}

private func decode<T: Decodable>(_ text: String, as type: T.Type, method: String) -> T {
  guard let data = text.data(using: .utf8) else { preconditionFailure("toml \(method) returned \(text)") }
  do { return try JSONDecoder().decode(type, from: data) } catch {
    preconditionFailure("toml \(method) returned \(text): \(error)")
  }
}
