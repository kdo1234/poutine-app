import Foundation
import PoutineSyncCore
import Testing

// Swift half of shared/contracts/log-redaction/cases.json; the TS half is
// src/services/logRedactionContract.test.ts. Both run the one policy (PV1, SEC-7).
private let contractURL = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .appendingPathComponent("shared/contracts/log-redaction/cases.json")

private struct RedactionContract: Decodable {
  let cases: [RedactionCase]
}

private struct RedactionCase: Decodable {
  let name: String
  let key: String
  let value: PoutineNativeLogValue?
  /// A key-shaped value is stored in parts so no tracked file holds a whole provider-pattern literal.
  let valueParts: [String]?
  let expected: PoutineNativeLogValue

  /// The case's value: the joined parts, or `value`; exactly one of them is set.
  func resolvedValue() throws -> PoutineNativeLogValue {
    switch (value, valueParts) {
    case (let value?, nil): return value
    case (nil, let parts?): return .string(parts.joined())
    default: throw RedactionContractError.needsExactlyOneValue(name)
    }
  }
}

private enum RedactionContractError: Error {
  case needsExactlyOneValue(String)
}

extension PoutineNativeLogValue: Decodable {
  public init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Int.self) {
      self = .int(value)
    } else if let value = try? container.decode(Double.self) {
      self = .double(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else {
      self = .stringArray(try container.decode([String].self))
    }
  }
}

private func redactionCases() throws -> [RedactionCase] {
  try JSONDecoder().decode(RedactionContract.self, from: Data(contentsOf: contractURL)).cases
}

@Test func logRedactionMatchesTheSharedVector() throws {
  let cases = try redactionCases()
  #expect(cases.count >= 40)
  for entry in cases {
    let redacted = PoutineNativeLogFormatter.sanitizedFields(.safe([entry.key: try entry.resolvedValue()]))[entry.key]
    #expect(redacted == entry.expected, "\(entry.name)")
  }
}

/// The policy's `maxArrayItems` (50), as the TS half asserts it.
@Test func logRedactionKeepsAtMostFiftyListItems() {
  let ids = (0..<52).map { "id\($0)" }
  #expect(PoutineLogRedaction.redact(key: "ids", value: .stringArray(ids)) == .stringArray(Array(ids.prefix(50))))
}
