import Foundation
import PoutineJSHost

/// The person identity rules are the TypeScript bundle (`PoutinePersonBundle`,
/// scripts/build-person-bundle.mjs): email normalization, the mailbox key, the
/// email-born id, the random id and the auto-merge survivor (RULE-1). This
/// target names no JavaScriptCore; the caller injects the runtime (SYNC-5).
/// Each call builds its own runtime, so two threads never share one.
public struct PersonIdentity: Sendable {
  public struct SurvivorCandidate: Equatable, Sendable {
    public var id: String
    public var createdAt: String
    public init(id: String, createdAt: String) {
      self.id = id
      self.createdAt = createdAt
    }
  }

  private let spec: JSBundleSpec
  private let factory: JSBundleRuntimeFactory

  public init(runtime: @escaping JSBundleRuntimeFactory) {
    spec = JSBundleSpec(name: "Poutine person identity", source: PoutinePersonBundle.source, globalName: "PoutinePersonIdentity")
    factory = runtime
  }

  public func normalizeEmail(_ raw: String) -> String {
    string("normalizeEmail", [raw])
  }

  public func mailboxKey(_ raw: String) -> String {
    string("mailboxKey", [raw])
  }

  public func emailBornPersonId(email: String, vaultId: String = "") -> String {
    string("emailBornPersonId", [email, vaultId])
  }

  public func isEmailBornPersonId(_ id: String) -> Bool {
    boolResult("isEmailBornPersonId", [id])
  }

  /// `person_` plus 8 base36 characters, from `createRandomPersonId`. `existing` ids are skipped.
  public func randomPersonId(existing: Set<String> = []) -> String {
    string("randomPersonId", [jsonText(Array(existing))])
  }

  /// Auto-merge survivor id, or nil when `people` is empty. The order is the bundle's.
  public func survivor(_ people: [SurvivorCandidate]) -> String? {
    let payload = people.map { ["id": $0.id, "createdAt": $0.createdAt] }
    let id = string("survivor", [jsonText(payload)])
    return id.isEmpty ? nil : id
  }

  private func string(_ method: String, _ arguments: [String]) -> String {
    switch call(method, arguments) {
    case let .success(value):
      guard let text = value.stringValue else { preconditionFailure("person identity \(method) returned \(value)") }
      return text
    case let .failure(failure):
      preconditionFailure("person identity \(method) failed: \(failure)")
    }
  }

  private func boolResult(_ method: String, _ arguments: [String]) -> Bool {
    switch call(method, arguments) {
    case let .success(value):
      guard case let .bool(isSet) = value else { preconditionFailure("person identity \(method) returned \(value)") }
      return isSet
    case let .failure(failure):
      preconditionFailure("person identity \(method) failed: \(failure)")
    }
  }

  private func call(_ method: String, _ arguments: [String]) -> Result<JSBundleValue, JSBundleFailure> {
    factory(spec).call(method, arguments.map(JSBundleArgument.string))
  }

  private func jsonText(_ value: Any) -> String {
    do {
      let data = try JSONSerialization.data(withJSONObject: value)
      guard let text = String(data: data, encoding: .utf8) else { preconditionFailure("person identity could not encode its arguments") }
      return text
    } catch {
      preconditionFailure("person identity could not encode its arguments: \(error)")
    }
  }
}
