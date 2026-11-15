import Foundation
import PoutineJSHost
import PoutineSyncCore
import Synchronization

/// The ONE merge engine, run in Swift (SYNC-2): the TypeScript engine (src/domain/vaultFileMerge.ts,
/// objectThreeWayMerge.ts and the kind files' merge policy) bundled for JavaScriptCore
/// (`PoutineMergeBundle.generated.swift`, scripts/build-merge-bundle.mjs). Swift keeps the git
/// plumbing (index conflicts, writing results, the conflict inbox); every merge decision is the
/// engine's, so a save in the app and a sync on the Mac helper or iOS end the same way.
///
/// One JavaScript runtime (`JSBundleRuntime`, PoutineJSHost: no platform framework, SYNC-5;
/// the context is made on first use), guarded by a lock: calls are serialized (a context is not
/// safe to enter from two threads at once). The runtime's implementation is the platform edge's
/// choice: `installRuntime` once per process (JavaScriptCore on Apple platforms,
/// `JSCBundleRuntime.factory`) before the first merge. A JavaScript exception, an engine that
/// fails to load, no installed runtime or a result that doesn't decode is a whole-file
/// conflict, never merged text (STORE-4).
public final class MergeEngine: ConflictFieldWriting, Sendable {
  /// The engine every resolver uses (the bundled source, loaded once, in the installed runtime).
  public static let shared = MergeEngine(source: PoutineMergeBundle.source, runtime: nil)

  /// Set once, by the first `installRuntime`.
  private static let installedRuntime = Mutex<JSBundleRuntimeFactory?>(nil)

  /// The process's JavaScript runtime for `shared` (the platform edge: the iOS app's process
  /// owners, the Mac helper, a test target). The first install wins; later ones are ignored, so
  /// every composition root can install without ordering against the others.
  public static func installRuntime(_ factory: @escaping JSBundleRuntimeFactory) {
    installedRuntime.withLock { installed in
      if installed == nil { installed = factory }
    }
  }

  private static var installed: JSBundleRuntimeFactory? {
    installedRuntime.withLock { $0 }
  }

  /// A recorded manual resolution (B1) of a field's two values as TOML text, or nil.
  public typealias Resolver = (_ field: String, _ ours: String?, _ theirs: String?) -> String?

  public struct ConflictField: Decodable, Equatable, Sendable {
    /// The field (`external.etag` for a table key), or the kind's body field when `body`.
    public let field: String
    /// The Markdown body: the values are the body texts.
    public let body: Bool
    public let base: String?
    public let ours: String?
    public let theirs: String?
    /// `text-too-large` when the field conflicts because a text value is over the merge size cap; nil otherwise.
    public let reason: String?
  }

  public struct Conflict: Decodable, Equatable, Sendable {
    public let fields: [ConflictField]
    /// The file can't be merged or reported field by field: the whole file is the conflict.
    public let wholeFile: Bool
    /// The working copy while the user decides: merged fields at their merged value, each
    /// conflicting one at ours. Nil for a whole-file conflict.
    public let partial: String?
    public let oursUpdatedAt: String?
    public let theirsUpdatedAt: String?
    public let reason: String

    static func failure(_ reason: String) -> Conflict {
      Conflict(fields: [], wholeFile: true, partial: nil, oursUpdatedAt: nil, theirsUpdatedAt: nil, reason: reason)
    }
  }

  public enum FileResult: Equatable, Sendable {
    case merged(String)
    case conflicted(Conflict)
  }

  /// The merge of two flat maps of raw TOML values (`PoutineConflictResolver.mergeStructuredFields`).
  struct FieldMapResult: Decodable, Equatable {
    let merged: [String: String]
    let conflicts: [ConflictField]
  }

  private struct FileResultPayload: Decodable {
    let status: String
    let text: String?
    let fields: [ConflictField]?
    let wholeFile: Bool?
    let partial: String?
    let oursUpdatedAt: String?
    let theirsUpdatedAt: String?
    let reason: String?
  }

  private let spec: JSBundleSpec
  private let factory: JSBundleRuntimeFactory?
  private let runtime = Mutex<(any JSBundleRuntime)?>(nil)

  /// An engine over `source` in `runtime`'s runtime, or (nil) the installed one (tests load a
  /// broken script to prove an exception is a conflict).
  init(source: String, runtime: JSBundleRuntimeFactory?) {
    spec = JSBundleSpec(name: "Poutine merge engine", source: source, globalName: "PoutineMerge")
    factory = runtime
  }

  /// An engine over the bundled source in `runtime` (a composition that injects its own).
  public convenience init(runtime: @escaping JSBundleRuntimeFactory) {
    self.init(source: PoutineMergeBundle.source, runtime: runtime)
  }

  /// Merge one vault file (vault-relative `path`): TOML and Markdown objects field by field,
  /// the non-object files merge.yaml declares by key. `virtualBase` builds a criss-cross
  /// virtual base (a field the bases disagree on holds the unknown marker).
  public func mergeVaultFile(path: String, base: String?, ours: String, theirs: String, virtualBase: Bool = false, resolutionFor: Resolver? = nil) -> FileResult {
    let request: [String: Any] = ["path": path, "base": base ?? NSNull(), "ours": ours, "theirs": theirs, "virtualBase": virtualBase]
    switch call("mergeVaultFileJson", request: request, resolver: resolutionFor) {
    case .failure(let reason):
      return .conflicted(.failure(reason))
    case .success(let data):
      guard let payload = SurfacedSyncFailure.optional("git.merge_engine.decode_116", { try JSONDecoder().decode(FileResultPayload.self, from: data) })else {
        return .conflicted(.failure("the merge engine's result did not decode"))
      }
      if payload.status == "merged", let text = payload.text { return .merged(text) }
      return .conflicted(Conflict(
        fields: payload.fields ?? [], wholeFile: payload.wholeFile ?? true, partial: payload.partial,
        oursUpdatedAt: payload.oursUpdatedAt, theirsUpdatedAt: payload.theirsUpdatedAt, reason: payload.reason ?? "conflict"
      ))
    }
  }

  /// The field merge over raw TOML value texts; nil when the engine failed.
  func mergeFieldMaps(path: String, base: [String: String], ours: [String: String], theirs: [String: String], resolutionFor: Resolver?) -> FieldMapResult? {
    let request: [String: Any] = ["path": path, "base": base, "ours": ours, "theirs": theirs]
    guard case .success(let data) = call("mergeFieldMapsJson", request: request, resolver: resolutionFor) else { return nil }
    return SurfacedSyncFailure.optional("git.merge_engine.decode_131", { try JSONDecoder().decode(FieldMapResult.self, from: data) })
  }

  /// A file's fields as the engine reads them (JSON: table keys dotted, the body under the
  /// kind's body field; without `path`, the TOML document as it is; `asToml`: each value as the
  /// TOML text the canonical writer writes). Nil when unreadable.
  func readFieldsJson(path: String?, text: String, asToml: Bool = false) -> Data? {
    var request: [String: Any] = ["text": text, "asToml": asToml]
    if let path { request["path"] = path }
    guard case .success(let data) = call("readFieldsJson", request: request, resolver: nil) else { return nil }
    return data
  }

  private struct FieldWritePayload: Decodable {
    let status: String
    let text: String?
    let reason: String?
  }

  /// A field conflict's kept side applied to the object file by the engine
  /// (`writeVaultObjectField`; shared/contracts/merge/field-writes.json). An engine failure is
  /// `unwritable`: nothing is written (STORE-4).
  public func writeConflictField(path: String, text: String?, field: String, checkExpected: Bool, expected: String?, value: String?) -> ConflictFieldWriteResult {
    var request: [String: Any] = ["path": path, "text": text ?? NSNull(), "field": field, "value": value ?? NSNull()]
    if checkExpected { request["expected"] = expected ?? NSNull() }
    switch call("writeObjectFieldJson", request: request, resolver: nil) {
    case .failure(let reason):
      return .unwritable(reason)
    case .success(let data):
      guard let payload = SurfacedSyncFailure.optional("git.merge_engine.decode_160", { try JSONDecoder().decode(FieldWritePayload.self, from: data) })else {
        return .unwritable("the merge engine's field write did not decode")
      }
      switch payload.status {
      case "written":
        guard let text = payload.text else { return .unwritable("the merge engine wrote no text") }
        return .written(text)
      case "stale":
        return .stale(payload.reason ?? "the field changed after the conflict was recorded")
      default:
        return .unwritable(payload.reason ?? "the merge engine could not write the field")
      }
    }
  }

  private enum CallResult: Sendable {
    case success(Data)
    case failure(String)
  }

  private func call(_ function: String, request: [String: Any], resolver: Resolver?) -> CallResult {
    guard let requestData = SurfacedSyncFailure.optional("git.merge_engine.encode_181", { try JSONSerialization.data(withJSONObject: request) }),
          let requestJson = String(data: requestData, encoding: .utf8) else { return .failure("the merge request did not encode") }
    return runtime.withLock { runtime in
      guard let host = loadedRuntime(&runtime) else { return .failure("no JavaScript runtime is installed for the merge engine") }
      var arguments: [JSBundleArgument] = [.string(requestJson)]
      if let resolver {
        // isolation: Resolver is not Sendable; the host calls it on this thread while `runtime` is held.
        nonisolated(unsafe) let resolver = resolver
        arguments.append(.function { values in
          let text = { (value: JSBundleValue) -> String? in value.isNullish ? nil : value.jsString }
          guard let resolved = resolver(values.argument(0).jsString, text(values.argument(1)), text(values.argument(2))) else { return .null }
          return .string(resolved)
        })
      }
      return callLocked(host, function, arguments)
    }
  }

  private func callLocked(_ host: any JSBundleRuntime, _ function: String, _ arguments: [JSBundleArgument]) -> CallResult {
    switch host.callString(function, arguments) {
    case .success(let text):
      return .success(Data(text.utf8))
    case .failure(.loadThrew(let exception)):
      return .failure("the merge engine failed to load: \(exception)")
    case .failure(.missingGlobal):
      return .failure("the merge engine bundle defines no PoutineMerge")
    case .failure(.unavailable):
      return .failure("the JavaScript runtime is unavailable")
    case .failure(.threw(let exception)):
      return .failure("the merge engine threw: \(exception)")
    case .failure(.noResult):
      return .failure("the merge engine returned no result")
    }
  }

  /// The runtime (made on the first call, under `runtime`), nil when none is injected or installed.
  private func loadedRuntime(_ runtime: inout (any JSBundleRuntime)?) -> (any JSBundleRuntime)? {
    if let runtime { return runtime }
    guard let make = factory ?? Self.installed else { return nil }
    let made = make(spec)
    runtime = made
    return made
  }
}
