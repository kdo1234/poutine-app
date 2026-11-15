import Foundation
import JavaScriptCore
import PoutineJSHost
import PoutineLogging
import Synchronization

/// The JavaScriptCore `JSBundleRuntime` (SYNC-5): the Apple platforms' runtime of the bundled
/// TypeScript engines, injected at the platform edge (`JSCBundleRuntime.factory`: the iOS app's
/// process owners, the Mac helper, the Swift test targets). The one target of the shared Swift
/// packages that imports JavaScriptCore.
///
/// Each runtime has its own `JSVirtualMachine`, so two runtimes on two threads never contend for
/// one VM lock. The context is made, and the bundle evaluated, on first use.
public final class JSCBundleRuntime: JSBundleRuntime, Sendable {
  /// The factory the platform edge hands the engines.
  public static let factory: JSBundleRuntimeFactory = { spec in JSCBundleRuntime(spec) }

  private static let logger = PoutineNativeLogger(category: "js-host")

  private struct State {
    var context: JSContext?
    var bridge: JSValue?
    var loadFailure: JSBundleFailure?
    var lastException: String?
  }

  public let spec: JSBundleSpec
  private let lock = Mutex(())
  // isolation: JSContext and JSValue are not Sendable; every read and write holds `lock`.
  nonisolated(unsafe) private var state = State()

  public init(_ spec: JSBundleSpec) {
    self.spec = spec
  }

  @discardableResult
  public func load() -> JSBundleFailure? {
    switch loaded() {
    case .success: nil
    case .failure(let failure): failure
    }
  }

  public func call(_ method: String, _ arguments: [JSBundleArgument]) -> Result<JSBundleValue, JSBundleFailure> {
    let bridge: JSValue
    let context: JSContext
    switch loaded() {
    case .success(let loaded):
      bridge = loaded
      guard let current = storedContext() else { return .failure(.unavailable) }
      context = current
    case .failure(let failure): return .failure(failure)
    }
    let values: [Any] = arguments.map { argument in
      switch argument {
      case .value(let value): Self.jsValue(value, in: context)
      case .function(let function): Self.jsFunction(function, in: context)
      }
    }
    lock.withLock { _ in state.lastException = nil }
    // JS can re-enter this runtime (the exception handler). Do not hold `lock` across the call.
    let result = bridge.invokeMethod(method, withArguments: values)
    if let exception = takeException() { return .failure(.threw(exception)) }
    guard let result else { return .failure(.noResult) }
    return .success(Self.bundleValue(result))
  }

  public func property(_ name: String) -> Result<JSBundleValue, JSBundleFailure> {
    loaded().flatMap { bridge in
      guard let value = bridge.objectForKeyedSubscript(name), !value.isUndefined else { return .failure(.noResult) }
      return .success(Self.bundleValue(value))
    }
  }

  private func loaded() -> Result<JSValue, JSBundleFailure> {
    if let ready = storedReady() { return ready }
    guard let machine = JSVirtualMachine(), let context = JSContext(virtualMachine: machine) else {
      return publishFailure(.unavailable)
    }
    context.name = spec.name
    context.exceptionHandler = { [weak self] _, exception in
      guard let self else { return }
      let message = exception?.toString() ?? "an exception"
      let stack = exception?.objectForKeyedSubscript("stack")?.toString() ?? ""
      let text = stack.isEmpty || stack == "undefined" ? message : "\(message)\n\(stack)"
      self.lock.withLock { _ in self.state.lastException = text }
    }
    let hostName = spec.name
    let log: @convention(block) (String) -> Void = { message in
      Self.logger.debug("native.js_host.console", .safe(["host": .string(hostName), "message": .string(String(message.prefix(500)))]))
    }
    context.globalObject.setObject(log, forKeyedSubscript: "__poutineHostLog" as NSString)
    // Crypto-strength bytes, as hex, for the bundle's `crypto` (scripts/lib/jscBundle.mjs banner):
    // an id minted inside the bundle is as random as one minted anywhere else.
    let randomBytes: @convention(block) (Int) -> String = { count in
      var generator = SystemRandomNumberGenerator()
      return (0..<max(0, min(count, 65_536)))
        .map { _ in String(format: "%02x", UInt8.random(in: .min ... .max, using: &generator)) }
        .joined()
    }
    context.globalObject.setObject(randomBytes, forKeyedSubscript: "__poutineHostRandomBytes" as NSString)
    for hostObject in spec.hostObjects {
      guard let object = JSValue(newObjectIn: context) else { continue }
      for (name, function) in hostObject.functions {
        object.setObject(Self.jsFunction(function, in: context), forKeyedSubscript: name as NSString)
      }
      context.setObject(object, forKeyedSubscript: hostObject.name as NSString)
    }
    // The bundle can call back into this runtime. Unlock before evaluating it.
    context.evaluateScript(spec.source)
    if let exception = takeException() { return publishFailure(.loadThrew(exception)) }
    guard let bridge = context.objectForKeyedSubscript(spec.globalName), bridge.isObject else {
      return publishFailure(.missingGlobal(spec.globalName))
    }
    var published: Result<JSValue, JSBundleFailure>?
    lock.withLock { _ in
      if let existing = state.bridge {
        published = .success(existing)
        return
      }
      state.context = context
      state.bridge = bridge
    }
    return published ?? .success(bridge)
  }

  /// A bridge already published, or the failure that blocked it. `JSValue` is not returned from `withLock`.
  private func storedReady() -> Result<JSValue, JSBundleFailure>? {
    var found: Result<JSValue, JSBundleFailure>?
    lock.withLock { _ in
      if let bridge = state.bridge { found = .success(bridge) }
      else if let loadFailure = state.loadFailure { found = .failure(loadFailure) }
    }
    return found
  }

  /// The context of a published bridge. `JSContext` is not returned from `withLock`.
  private func storedContext() -> JSContext? {
    var found: JSContext?
    lock.withLock { _ in found = state.context }
    return found
  }

  /// The exception recorded since it was last cleared, then cleared.
  private func takeException() -> String? {
    var found: String?
    lock.withLock { _ in
      found = state.lastException
      state.lastException = nil
    }
    return found
  }

  /// Records `failure` unless a bridge was published while this load ran.
  private func publishFailure(_ failure: JSBundleFailure) -> Result<JSValue, JSBundleFailure> {
    var result: Result<JSValue, JSBundleFailure> = .failure(failure)
    lock.withLock { _ in
      if let bridge = state.bridge {
        result = .success(bridge)
        return
      }
      state.loadFailure = failure
    }
    return result
  }

  /// A JavaScript function that calls `function` with its arguments; a thrown error becomes
  /// the caller's exception. The block holds no context (the context holds the block).
  private static func jsFunction(_ function: @escaping JSBundleHostFunction, in context: JSContext) -> JSValue {
    let block: @convention(block) () -> JSValue? = {
      guard let current = JSContext.current() else { return nil }
      let arguments = (JSContext.currentArguments() ?? []).compactMap { $0 as? JSValue }.map(bundleValue)
      do {
        return jsValue(try function(arguments), in: current)
      } catch {
        let hostError = error as? JSBundleHostError
        let exception: JSValue = JSValue(newErrorFromMessage: hostError?.message ?? String(describing: error), in: current)
        for (name, value) in hostError?.fields ?? [:] { exception.setValue(jsValue(value, in: current), forProperty: name) }
        current.exception = exception
        return JSValue(undefinedIn: current)
      }
    }
    return JSValue(object: block, in: context)
  }

  private static func jsValue(_ value: JSBundleValue, in context: JSContext) -> JSValue {
    switch value {
    case .undefined, .object: JSValue(undefinedIn: context)
    case .null: JSValue(nullIn: context)
    case .bool(let flag): JSValue(bool: flag, in: context)
    case .number(let number): JSValue(double: number, in: context)
    case .string(let text): JSValue(object: text, in: context)
    }
  }

  private static func bundleValue(_ value: JSValue) -> JSBundleValue {
    if value.isUndefined { return .undefined }
    if value.isNull { return .null }
    if value.isBoolean { return .bool(value.toBool()) }
    if value.isNumber { return .number(value.toDouble()) }
    if value.isString { return .string(value.toString() ?? "") }
    return .object
  }
}
