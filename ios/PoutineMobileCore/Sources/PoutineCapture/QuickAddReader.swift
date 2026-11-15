import Foundation
import PoutineJSHost
import Synchronization

/// A capture's task fields from its first line (src/domain/captureQuickAdd.ts): the title with
/// dates, urgency, #tags and resolved names cut, and those values.
public struct CaptureQuickAdd: Decodable, Equatable, Sendable {
  public let title: String
  public let dueDate: String?
  public let urgent: Bool
  public let tags: [String]
  public let assignees: [String]
}

/// Reads a native capture's title with the app's own quick-add reader (docs/quick-add-design.md,
/// unit 7): the bundled TypeScript (`PoutineQuickAddBundle`) in the process's installed
/// JavaScript runtime, so iOS and the app never hold two copies of the rules. With no runtime
/// installed (an extension, a test without one) or a failure, the answers are nil and the capture
/// keeps its words as typed.
public final class QuickAddReader: Sendable {
  public static let shared = QuickAddReader(source: PoutineQuickAddBundle.source, runtime: nil)

  /// Set once, by the first `installRuntime`.
  private static let installedRuntime = Mutex<JSBundleRuntimeFactory?>(nil)

  /// The process's JavaScript runtime for `shared` (the app's process owners, beside the merge
  /// engine's). The first install wins.
  public static func installRuntime(_ factory: @escaping JSBundleRuntimeFactory) {
    installedRuntime.withLock { installed in
      if installed == nil { installed = factory }
    }
  }

  private static var installed: JSBundleRuntimeFactory? {
    installedRuntime.withLock { $0 }
  }

  private let spec: JSBundleSpec
  private let factory: JSBundleRuntimeFactory?
  private let runtime = Mutex<(any JSBundleRuntime)?>(nil)

  init(source: String, runtime: JSBundleRuntimeFactory?) {
    spec = JSBundleSpec(name: "Poutine quick-add parser", source: source, globalName: "PoutineQuickAdd")
    factory = runtime
  }

  /// A reader over the bundled parser in `runtime` (tests inject their own).
  public convenience init(runtime: @escaping JSBundleRuntimeFactory) {
    self.init(source: PoutineQuickAddBundle.source, runtime: runtime)
  }

  /// The names the capture's first line asks to resolve (typed @names; "for <Name>" when `spoken`),
  /// or nil when the reader cannot run.
  public func names(_ text: String, today: String, spoken: Bool) -> [String]? {
    guard let json = call("namesJson", ["text": text, "today": today, "spoken": spoken]) else { return nil }
    return SurfacedMobileFailure.optional("mobile.quick_add_reader.json_decoder", { try JSONDecoder().decode([String].self, from: Data(json.utf8)) })
  }

  /// The capture's task fields read against the local day `today` with the resolved `people`
  /// (name → person id), or nil when the reader cannot run.
  public func read(_ text: String, today: String, spoken: Bool, people: [String: String]) -> CaptureQuickAdd? {
    guard let json = call("readJson", ["text": text, "today": today, "spoken": spoken, "people": people]) else { return nil }
    return SurfacedMobileFailure.optional("mobile.quick_add_reader.json_decoder_2", { try JSONDecoder().decode(CaptureQuickAdd.self, from: Data(json.utf8)) })
  }

  private func call(_ method: String, _ request: [String: Any]) -> String? {
    guard let data = SurfacedMobileFailure.optional("mobile.quick_add_reader.data", { try JSONSerialization.data(withJSONObject: request) }), let json = String(data: data, encoding: .utf8) else { return nil }
    return runtime.withLock { runtime in
      guard let host = loadedRuntime(&runtime), case .success(let result) = host.callString(method, strings: [json]) else { return nil }
      return result
    }
  }

  private func loadedRuntime(_ runtime: inout (any JSBundleRuntime)?) -> (any JSBundleRuntime)? {
    if let runtime { return runtime }
    guard let make = factory ?? Self.installed else { return nil }
    let made = make(spec)
    runtime = made
    return made
  }
}
