import Foundation

/// Any JSON value, decoded as it was written and encoded back the same (an integer stays an
/// integer). The conflict inbox keeps the entry fields this build does not model in it, so a
/// rewrite writes them back (S27): the renderer, the Mac helper and the iOS app all write
/// `.poutine/sync/conflict-inbox.json`, and none may drop a field another of them added.
public indirect enum PreservedJSONValue: Codable, Equatable, Sendable {
  case null
  case bool(Bool)
  case integer(Int64)
  case number(Double)
  case string(String)
  case array([PreservedJSONValue])
  case object([String: PreservedJSONValue])

  public init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(Bool.self) { // best-effort: a JSON value of another type is tried as the next type
      self = .bool(value)
    } else if let value = try? container.decode(Int64.self) { // best-effort: a JSON value of another type is tried as the next type
      self = .integer(value)
    } else if let value = try? container.decode(Double.self) { // best-effort: a JSON value of another type is tried as the next type
      self = .number(value)
    } else if let value = try? container.decode(String.self) { // best-effort: a JSON value of another type is tried as the next type
      self = .string(value)
    } else if let value = try? container.decode([PreservedJSONValue].self) { // best-effort: a JSON value of another type is tried as the next type
      self = .array(value)
    } else {
      self = .object(try container.decode([String: PreservedJSONValue].self))
    }
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .bool(let value): try container.encode(value)
    case .integer(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .string(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    }
  }
}

/// Any key of a JSON object, for reading the keys a `Codable` type does not name.
struct PreservedJSONKey: CodingKey {
  let stringValue: String
  var intValue: Int? { nil }
  init(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}
