import Foundation
import Synchronization

/// Where a `PoutineNativeLogger` writes. The shared target ships a backend that drops lines.
/// The Apple edge installs `PoutineOSLogBackend` (`PoutineLoggingOSLog`); a Windows build installs its own.
public protocol PoutineLogBackend: Sendable {
  func write(subsystem: String, category: String, level: PoutineNativeLogLevel, event: String, details: String)
}

public struct PoutineNullLogBackend: PoutineLogBackend {
  public init() {}
  public func write(subsystem: String, category: String, level: PoutineNativeLogLevel, event: String, details: String) {}
}

public final class PoutineLogBackends: Sendable {
  public static let shared = PoutineLogBackends()
  private let backend = Mutex<any PoutineLogBackend>(PoutineNullLogBackend())

  public func install(_ backend: any PoutineLogBackend) {
    self.backend.withLock { $0 = backend }
  }

  func write(subsystem: String, category: String, level: PoutineNativeLogLevel, event: String, details: String) {
    let backend = self.backend.withLock { $0 }
    backend.write(subsystem: subsystem, category: category, level: level, event: event, details: details)
  }
}

public enum PoutineNativeLogLevel: String, Sendable {
  case debug
  case info
  case warn
  case error
}

public enum PoutineNativeLogValue: Equatable, Sendable {
  case string(String)
  case int(Int)
  case double(Double)
  case bool(Bool)
  case stringArray([String])
}

public struct PoutineNativeErrorSummary: Equatable, Sendable {
  public var type: String
  public var domain: String?
  public var code: Int?

  public init(type: String, domain: String? = nil, code: Int? = nil) {
    self.type = type
    self.domain = domain
    self.code = code
  }
}

public struct PoutineNativeLogDetails: Equatable, Sendable {
  public var fields: [String: PoutineNativeLogValue]

  public init(_ fields: [String: PoutineNativeLogValue] = [:]) {
    self.fields = fields
  }

  public static func safe(_ fields: [String: PoutineNativeLogValue] = [:]) -> PoutineNativeLogDetails {
    PoutineNativeLogDetails(fields)
  }

  public static func error(_ error: Error, fields: [String: PoutineNativeLogValue] = [:]) -> PoutineNativeLogDetails {
    var merged = fields
    for (key, value) in PoutineNativeLogValue.errorSummary(error).fields(prefix: "error") {
      merged[key] = value
    }
    return PoutineNativeLogDetails(merged)
  }
}

public protocol PoutineNativeLogging: Sendable {
  func debug(_ event: String, _ details: PoutineNativeLogDetails)
  func info(_ event: String, _ details: PoutineNativeLogDetails)
  func warn(_ event: String, _ details: PoutineNativeLogDetails)
  func error(_ event: String, _ details: PoutineNativeLogDetails)
  func exception(_ event: String, _ error: Error, _ details: PoutineNativeLogDetails)
}

public struct PoutineNativeLogger: PoutineNativeLogging {
  private let category: String
  private let subsystem: String

  public init(category: String, subsystem: String = "app.poutine") {
    self.category = category
    self.subsystem = subsystem
  }

  public func debug(_ event: String, _ details: PoutineNativeLogDetails = .safe()) {
    write(level: .debug, event: event, details: details)
  }

  public func info(_ event: String, _ details: PoutineNativeLogDetails = .safe()) {
    write(level: .info, event: event, details: details)
  }

  public func warn(_ event: String, _ details: PoutineNativeLogDetails = .safe()) {
    write(level: .warn, event: event, details: details)
  }

  public func error(_ event: String, _ details: PoutineNativeLogDetails = .safe()) {
    write(level: .error, event: event, details: details)
  }

  public func exception(_ event: String, _ error: Error, _ details: PoutineNativeLogDetails = .safe()) {
    var merged = details.fields
    for (key, value) in PoutineNativeLogValue.errorSummary(error).fields(prefix: "error") {
      merged[key] = value
    }
    write(level: .error, event: event, details: PoutineNativeLogDetails(merged))
  }

  private func write(level: PoutineNativeLogLevel, event: String, details: PoutineNativeLogDetails) {
    let formatted = PoutineNativeLogFormatter.format(level: level, event: event, details: details)
    PoutineLogBackends.shared.write(subsystem: subsystem, category: category, level: level, event: formatted.event, details: formatted.privateDetails)
  }
}

public enum PoutineNativeLogFormatter {
  public struct Formatted: Equatable, Sendable {
    public var event: String
    public var privateDetails: String
  }

  public static func isValidEvent(_ event: String) -> Bool {
    guard !event.isEmpty else { return false }
    return event.range(of: #"^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$"#, options: .regularExpression) != nil
  }

  public static func format(level: PoutineNativeLogLevel, event: String, details: PoutineNativeLogDetails) -> Formatted {
    let safeEvent = isValidEvent(event) ? event : "native.invalid_event"
    var rendered: [String] = ["level=\(level.rawValue)"]
    for key in details.fields.keys.sorted() {
      let value = PoutineLogRedaction.redact(key: key, value: details.fields[key] ?? .string(""))
      rendered.append("\(key)=\(render(value))")
    }
    return Formatted(event: safeEvent, privateDetails: rendered.joined(separator: " "))
  }

  public static func sanitizedFields(_ details: PoutineNativeLogDetails) -> [String: PoutineNativeLogValue] {
    var sanitized: [String: PoutineNativeLogValue] = [:]
    for (key, value) in details.fields {
      sanitized[key] = PoutineLogRedaction.redact(key: key, value: value)
    }
    return sanitized
  }

  private static func render(_ value: PoutineNativeLogValue) -> String {
    switch value {
    case .string(let string):
      return quote(string)
    case .int(let int):
      return String(int)
    case .double(let double):
      return String(double)
    case .bool(let bool):
      return bool ? "true" : "false"
    case .stringArray(let values):
      return "[" + values.map(quote).joined(separator: ",") + "]"
    }
  }

  private static func quote(_ value: String) -> String {
    "\"" + value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
  }
}

public extension PoutineNativeLogValue {
  /// A file's path as `[path:<hash>.<ext>]`, the token every key keeps as it is: the same path
  /// always gives the same token, and no folder or file name is logged.
  static func pathToken(_ url: URL) -> PoutineNativeLogValue {
    .string(PoutineLogRedaction.pathToken(url.path))
  }

  static func errorSummary(_ error: Error) -> PoutineNativeErrorSummary {
    let nsError = error as NSError
    return PoutineNativeErrorSummary(type: String(reflecting: type(of: error)), domain: nsError.domain, code: nsError.code)
  }
}

private extension PoutineNativeErrorSummary {
  func fields(prefix: String) -> [String: PoutineNativeLogValue] {
    var fields: [String: PoutineNativeLogValue] = [
      "\(prefix)Type": .string(type),
    ]
    if let domain {
      fields["\(prefix)Domain"] = .string(domain)
    }
    if let code {
      fields["\(prefix)Code"] = .int(code)
    }
    return fields
  }
}
