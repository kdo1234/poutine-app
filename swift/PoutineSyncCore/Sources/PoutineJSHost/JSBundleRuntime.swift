/// The JavaScript runtime the shared Swift engines run their bundled TypeScript in (SYNC-5):
/// the merge engine (SYNC-2, `MergeEngine`, PoutineGitCore) and the device index (READ-6,
/// `IndexEngineContext`, PoutineIndexCore). This target names no platform framework, so the
/// engines that use it build wherever Swift does; an implementation (JavaScriptCore on Apple
/// platforms: `JSCBundleRuntime`, PoutineJSHostJSC) is chosen at the platform edge — the iOS
/// app's and the Mac helper's composition — and handed in as a `JSBundleRuntimeFactory`.
///
/// One runtime runs one bundle (scripts/lib/jscBundle.mjs: esbuild, platform neutral, its
/// banner supplying the host globals a bare context lacks) that defines one global object;
/// calls cross as JSON text, and the host functions of `JSBundleSpec.hostObjects` are
/// installed before the bundle is evaluated. A runtime is not safe to enter from two threads at
/// once: its owner serializes calls (the merge engine behind a lock, each index thread on its own
/// serial queue). Two runtimes never share a virtual machine, so two threads run two at once.
public protocol JSBundleRuntime: AnyObject, Sendable {
  /// Loads the bundle now (otherwise the first call does); the load failure, if any.
  @discardableResult
  func load() -> JSBundleFailure?

  /// Calls `globalThis[globalName][method](...arguments)`; an exception is `.threw`.
  func call(_ method: String, _ arguments: [JSBundleArgument]) -> Result<JSBundleValue, JSBundleFailure>

  /// `globalThis[globalName][name]`; undefined is `.noResult`.
  func property(_ name: String) -> Result<JSBundleValue, JSBundleFailure>
}

/// Makes the runtime for one bundle (the platform's implementation).
public typealias JSBundleRuntimeFactory = @Sendable (JSBundleSpec) -> any JSBundleRuntime

/// What a runtime runs: `source`, whose evaluation defines `globalThis[globalName]`, and the
/// host objects installed on the global object first.
public struct JSBundleSpec: Sendable {
  public let name: String
  public let source: String
  public let globalName: String
  public let hostObjects: [JSBundleHostObject]

  public init(name: String, source: String, globalName: String, hostObjects: [JSBundleHostObject] = []) {
    self.name = name
    self.source = source
    self.globalName = globalName
    self.hostObjects = hostObjects
  }
}

/// `globalThis[name]`: an object whose members are synchronous host functions.
public struct JSBundleHostObject: Sendable {
  public let name: String
  public let functions: [String: JSBundleHostFunction]

  public init(name: String, functions: [String: JSBundleHostFunction]) {
    self.name = name
    self.functions = functions
  }
}

/// A synchronous host function: the JavaScript arguments in, its return value out. A thrown
/// error makes the JavaScript call throw (a `JSBundleHostError`'s message, else the error's
/// description).
public typealias JSBundleHostFunction = @Sendable ([JSBundleValue]) throws -> JSBundleValue

/// An error a host function throws into its JavaScript caller: an `Error` with exactly
/// `message`, and each of `fields` set on it as a property (a SQLite error's `code` and
/// `errcode`, as node:sqlite sets them on desktop), so the caller reads a code, not the text.
public struct JSBundleHostError: Error, Equatable, Sendable {
  public let message: String
  public let fields: [String: JSBundleValue]

  public init(_ message: String, fields: [String: JSBundleValue] = [:]) {
    self.message = message
    self.fields = fields
  }
}

/// A JavaScript value crossing the runtime boundary (only primitives cross: calls are JSON
/// text; any object or function arrives as `.object`).
public enum JSBundleValue: Equatable, Sendable {
  case undefined
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case object

  /// The string a JavaScript string is; nil for any other value.
  public var stringValue: String? {
    if case .string(let text) = self { text } else { nil }
  }

  /// null or undefined.
  public var isNullish: Bool {
    self == .null || self == .undefined
  }

  /// JavaScript's `String(value)` for a primitive (the conversion a typed host parameter got).
  public var jsString: String {
    switch self {
    case .undefined: "undefined"
    case .null: "null"
    case .bool(let value): value ? "true" : "false"
    case .number(let value): Self.numberString(value)
    case .string(let text): text
    case .object: "[object Object]"
    }
  }

  /// JavaScript truthiness.
  public var jsBool: Bool {
    switch self {
    case .undefined, .null: false
    case .bool(let value): value
    case .number(let value): value != 0 && !value.isNaN
    case .string(let text): !text.isEmpty
    case .object: true
    }
  }

  /// JavaScript's ToInt32 (the conversion a typed `Int` host parameter got).
  public var jsInt32: Int {
    let number: Double = switch self {
    case .bool(let value): value ? 1 : 0
    case .number(let value): value
    case .string(let text): Double(text.trimmingWhitespace()) ?? .nan
    case .undefined, .null, .object: .nan
    }
    guard number.isFinite else { return 0 }
    let wrapped = number.rounded(.towardZero).truncatingRemainder(dividingBy: 4_294_967_296)
    let unsigned = wrapped < 0 ? wrapped + 4_294_967_296 : wrapped
    return Int(unsigned >= 2_147_483_648 ? unsigned - 4_294_967_296 : unsigned)
  }

  private static func numberString(_ value: Double) -> String {
    if value.isNaN { return "NaN" }
    if value.isInfinite { return value < 0 ? "-Infinity" : "Infinity" }
    if value == value.rounded(), abs(value) < 1e21 { return String(Int64(value)) }
    return String(value)
  }
}

private extension String {
  func trimmingWhitespace() -> Substring {
    let isSpace: (Character) -> Bool = { $0.isWhitespace }
    guard let start = firstIndex(where: { !isSpace($0) }), let end = lastIndex(where: { !isSpace($0) }) else { return "" }
    return self[start ... end]
  }
}

public extension [JSBundleValue] {
  /// Argument `index` (undefined when the caller passed fewer).
  func argument(_ index: Int) -> JSBundleValue {
    indices.contains(index) ? self[index] : .undefined
  }
}

/// One argument of a call: a value, or a function the bundle may call back synchronously
/// during the call.
public enum JSBundleArgument: Sendable {
  case value(JSBundleValue)
  case function(JSBundleHostFunction)

  public static func string(_ text: String) -> JSBundleArgument { .value(.string(text)) }
}

public enum JSBundleFailure: Error, Equatable, Sendable, CustomStringConvertible {
  /// The runtime could not make a context.
  case unavailable
  /// The bundle threw while it was evaluated.
  case loadThrew(String)
  /// The bundle defines no `globalName` object.
  case missingGlobal(String)
  /// The call threw.
  case threw(String)
  /// The call returned no value of the expected type.
  case noResult

  public var description: String {
    switch self {
    case .unavailable: "the JavaScript runtime is unavailable"
    case .loadThrew(let exception): "failed to load: \(exception)"
    case .missingGlobal(let name): "defines no \(name)"
    case .threw(let message): "threw: \(message)"
    case .noResult: "returned no result"
    }
  }
}

public extension JSBundleRuntime {
  /// `call` whose result must be a string (the JSON calls).
  func callString(_ method: String, _ arguments: [JSBundleArgument] = []) -> Result<String, JSBundleFailure> {
    call(method, arguments).flatMap { value in
      guard let text = value.stringValue else { return .failure(.noResult) }
      return .success(text)
    }
  }

  /// `callString` with string arguments.
  func callString(_ method: String, strings: [String]) -> Result<String, JSBundleFailure> {
    callString(method, strings.map(JSBundleArgument.string))
  }
}
