import Foundation

public enum PoutineInputKind: String, Codable, CaseIterable, Identifiable, Sendable {
  case objectName
  case personFirstName
  case personLastName
  case objectId
  case objectSearch
  case markdownBody
  case transcriptText
  case chatComposer
  case url
  case date
  case number
  case promptTemplate

  public var id: String { rawValue }

  public var allowsMultiline: Bool {
    switch self {
    case .markdownBody, .transcriptText, .chatComposer, .promptTemplate:
      true
    case .objectName, .personFirstName, .personLastName, .objectId, .objectSearch, .url, .date, .number:
      false
    }
  }

  public var requiresExactTextPreservation: Bool {
    switch self {
    case .objectId, .url, .promptTemplate:
      true
    case .objectName, .personFirstName, .personLastName, .objectSearch, .markdownBody, .transcriptText, .chatComposer, .date, .number:
      false
    }
  }

  public var shouldBlurOnSubmit: Bool {
    switch self {
    case .objectName, .personFirstName, .personLastName, .objectId, .objectSearch, .url, .date, .number:
      true
    case .markdownBody, .transcriptText, .chatComposer, .promptTemplate:
      false
    }
  }

  public var protectsObjectLinksFromAutocorrection: Bool {
    switch self {
    case .markdownBody, .chatComposer:
      true
    case .objectName, .personFirstName, .personLastName, .objectId, .objectSearch, .transcriptText, .url, .date, .number, .promptTemplate:
      false
    }
  }

  public var allowsSmartPunctuation: Bool {
    switch self {
    case .objectName, .personFirstName, .personLastName, .markdownBody, .transcriptText, .chatComposer:
      true
    case .objectId, .objectSearch, .url, .date, .number, .promptTemplate:
      false
    }
  }
}

public struct PoutineInputAccessibility: Equatable, Sendable {
  public var kind: PoutineInputKind
  public var label: String

  public init(kind: PoutineInputKind, label: String) {
    self.kind = kind
    self.label = label
  }
}
