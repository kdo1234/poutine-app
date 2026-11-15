import Foundation

// Quick-capture descriptor types; `QuickCaptureRules.generated.swift` (from
// shared/poutine-rules/rules/quick-capture.yaml) fills them in. They live in
// the PoutineCapture library so extensions and the Watch app share one rule
// set; PoutineMobileCore re-exports them. The library depends on PoutineSyncCore.

public enum QuickCaptureObjectKind: String, Codable, Sendable, CaseIterable {
  case note
  case task
}

/// How a capture was made (its title fallback when it has no first sentence).
public enum QuickCaptureMode: String, Codable, Sendable, CaseIterable {
  case text
  case voice
}

public enum QuickCaptureDefaultValue: Equatable, Sendable {
  case string(String)
  case bool(Bool)
  case number(Double)
  case array([QuickCaptureDefaultValue])
}

public struct QuickCaptureObjectDescriptor: Equatable, Sendable {
  public var label: String
  public var idPrefix: String
  public var vaultDirectory: String
  public var fileExtension: String
  public var format: String
  public var displayField: String
  public var titleFallbacks: [QuickCaptureMode: String]
  public var defaults: [String: QuickCaptureDefaultValue]
}

public struct QuickCaptureParsedFieldRule: Equatable, Sendable {
  public var pattern: String
  public var caseInsensitive: Bool
}

public enum QuickCaptureError: Error, Equatable, LocalizedError {
  case unknownObjectKind(String)
  case unsupportedObjectFileExtension(String)

  public var errorDescription: String? {
    switch self {
    case .unknownObjectKind(let kind):
      "Unknown quick capture object kind: \(kind)"
    case .unsupportedObjectFileExtension(let fileExtension):
      "Unsupported quick capture file extension: \(fileExtension)"
    }
  }
}
