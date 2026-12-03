import Foundation
import PoutineSQLite

/// The JSON text statements and their rows cross the JavaScriptCore boundary as
/// (src/services/deviceIndex/jscPlatform.ts): parameters as an array (a BLOB as
/// `{"$b": base64}`), rows as `{"c": columns, "r": rows}` (a BLOB the same way). Rows are
/// encoded by hand: a page of rows is the hot path, and this skips building Foundation objects.
enum SQLiteJSON {
  /// The parameters of `json` (a JSON array; booleans already arrive as 1/0).
  static func parameters(_ json: String) throws -> [SQLiteValue] {
    if json == "[]" || json.isEmpty { return [] }
    guard let values = try JSONSerialization.jsonObject(with: Data(json.utf8), options: [.fragmentsAllowed]) as? [Any] else {
      throw SQLiteError(code: 1, message: "Statement parameters must be a JSON array.")
    }
    return try values.map(parameter)
  }

  private static func isBoolean(_ number: NSNumber) -> Bool {
    #if canImport(Darwin)
    return CFGetTypeID(number) == CFBooleanGetTypeID()
    #else
    // Foundation off Apple records a JSON boolean's type as a C char (or C++ bool); its integers are wider.
    return ["c", "B"].contains(String(cString: number.objCType))
    #endif
  }

  private static func isFloatingPoint(_ number: NSNumber) -> Bool {
    #if canImport(Darwin)
    return CFNumberIsFloatType(number)
    #else
    return ["d", "f"].contains(String(cString: number.objCType))
    #endif
  }

  private static func parameter(_ value: Any) throws -> SQLiteValue {
    switch value {
    case is NSNull:
      return .null
    case let text as String:
      return .text(text)
    case let number as NSNumber:
      if isBoolean(number) { return .integer(number.boolValue ? 1 : 0) }
      if isFloatingPoint(number) {
        let double = number.doubleValue
        if double.rounded() == double, abs(double) < 9_007_199_254_740_992 { return .integer(Int64(double)) }
        return .real(double)
      }
      return .integer(number.int64Value)
    case let object as [String: Any]:
      if let base64 = object["$b"] as? String, let data = Data(base64Encoded: base64) { return .blob(data) }
      throw SQLiteError(code: 1, message: "Unsupported statement parameter object.")
    default:
      throw SQLiteError(code: 1, message: "Unsupported statement parameter \(type(of: value)).")
    }
  }

  /// Runs `sql` and encodes its rows.
  static func rows(_ conn: SQLiteConnection, _ sql: String, _ params: [SQLiteValue]) throws -> String {
    var out = "{\"c\":["
    var first = true
    try conn.step(sql, params, columns: { columns in
      for (index, column) in columns.enumerated() {
        if index > 0 { out += "," }
        appendString(column, to: &out)
      }
      out += "],\"r\":["
    }, row: { values in
      if !first { out += "," }
      first = false
      out += "["
      for (index, value) in values.enumerated() {
        if index > 0 { out += "," }
        append(value, to: &out)
      }
      out += "]"
    })
    out += "]}"
    return out
  }

  static func append(_ value: SQLiteValue, to out: inout String) {
    switch value {
    case .null:
      out += "null"
    case .integer(let number):
      out += String(number)
    case .real(let number):
      out += number.isFinite ? "\(number)" : "null"
    case .text(let text):
      appendString(text, to: &out)
    case .blob(let data):
      out += "{\"$b\":\""
      out += data.base64EncodedString()
      out += "\"}"
    }
  }

  private static let hex: [Character] = Array("0123456789abcdef")

  /// `text` as a JSON string literal.
  static func appendString(_ text: String, to out: inout String) {
    out += "\""
    var plainStart = text.unicodeScalars.startIndex
    let scalars = text.unicodeScalars
    var index = scalars.startIndex
    while index != scalars.endIndex {
      let scalar = scalars[index]
      let escaped: String? = switch scalar {
      case "\"": "\\\""
      case "\\": "\\\\"
      case "\n": "\\n"
      case "\r": "\\r"
      case "\t": "\\t"
      case "\u{2028}": "\\u2028"
      case "\u{2029}": "\\u2029"
      default: scalar.value < 0x20 ? "\\u00\(hex[Int(scalar.value >> 4)])\(hex[Int(scalar.value & 0xF)])" : nil
      }
      if let escaped {
        out.unicodeScalars.append(contentsOf: scalars[plainStart..<index])
        out += escaped
        plainStart = scalars.index(after: index)
      }
      index = scalars.index(after: index)
    }
    out.unicodeScalars.append(contentsOf: scalars[plainStart..<scalars.endIndex])
    out += "\""
  }
}
