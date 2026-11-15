import Foundation
import PoutineLogging

/// The device index's messages on the native side (src/services/deviceIndex/protocol.ts is the
/// definition; these decode what the TypeScript writer answers and encode what the web views
/// receive).

/// What changed: an object (`id`), a whole kind or meta kind (`embedding`), or `*` (the vault's whole index).
public struct IndexChangedObject: Codable, Equatable, Sendable {
  public var kind: String
  public var id: String?

  public init(kind: String, id: String? = nil) {
    self.kind = kind
    self.id = id
  }

  public static let everything = IndexChangedObject(kind: "*")
}

/// A reported field's value before and after a batch (a task's status).
public struct IndexFieldTransition: Codable, Equatable, Sendable {
  public var kind: String
  public var id: String
  public var field: String
  public var before: String
  public var after: String
}

/// What made a write batch.
public enum IndexWriteSource: String, Codable, Sendable {
  case queue, sync, rebuild, store, commit
  case catchUp = "catch-up"
}

/// A change broadcast: after a write batch that changed rows, what changed and the vault's new index version.
public struct IndexChangedEvent: Codable, Equatable, Sendable {
  public var vaultId: String
  public var indexVersion: Int
  public var changed: [IndexChangedObject]
  public var source: IndexWriteSource?
  public var transitions: [IndexFieldTransition]?

  public init(vaultId: String, indexVersion: Int, changed: [IndexChangedObject], source: IndexWriteSource? = nil, transitions: [IndexFieldTransition]? = nil) {
    self.vaultId = vaultId
    self.indexVersion = indexVersion
    self.changed = changed
    self.source = source
    self.transitions = transitions
  }

  /// The event as JSON (a web view's `changed` message).
  public var json: String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    do {
      return String(decoding: try encoder.encode(self), as: UTF8.self)
    } catch {
      PoutineNativeLogger(category: "device-index").exception("native.device_index.changed_event", error)
      return "{}"
    }
  }
}

/// A changed vault path as a sync or git reports it: vault-relative with `/`, `status` a git short status ("D": deleted).
public struct VaultIndexChange: Codable, Equatable, Hashable, Sendable {
  public var path: String
  public var status: String

  public init(path: String, status: String) {
    self.path = path
    self.status = status
  }
}

public struct VaultIndexReadError: Codable, Equatable, Sendable {
  public var path: String
  public var message: String

  public init(path: String, message: String) {
    self.path = path
    self.message = message
  }
}

/// The writer's answer to a batch (`IndexWriteResult`).
public struct IndexWriteResult: Codable, Equatable, Sendable {
  public var vaultId: String
  public var source: IndexWriteSource
  public var indexVersion: Int
  public var changed: [IndexChangedObject]
  public var transitions: [IndexFieldTransition]
  public var read: Int
  public var deleted: Int
  public var errors: [VaultIndexReadError]
  public var walFrames: Int
  public var indexedCommit: String?
}

/// The writer's answer to opening a vault: held from `root`, or refused (the folder is a copy).
/// `retired`: ids that answer no read any more (their rows deleted, or moved to `vaultId`).
/// `rekeyed`: `vaultId` took over the rows of another id indexed from the same folder (the
/// folder was stamped with its durable id), built when that one was, at its index version.
public enum OpenVaultResult: Equatable, Sendable {
  case opened(vaultId: String, root: String, indexedCommit: String?, movedFrom: String?, rekeyed: Rekeyed?, retired: [String])
  case rootConflict(vaultId: String, root: String, existingRoot: String, message: String)

  public struct Rekeyed: Decodable, Equatable, Sendable {
    public var from: String
    public var indexVersion: Int
  }

  struct Payload: Decodable {
    var ok: Bool
    var vaultId: String
    var root: String
    var indexedCommit: String?
    var moved: Moved?
    var rekeyed: Rekeyed?
    var retired: [String]?
    var existingRoot: String?
    var message: String?

    struct Moved: Decodable {
      var from: String
    }
  }

  init(_ payload: Payload) {
    if payload.ok {
      self = .opened(vaultId: payload.vaultId, root: payload.root, indexedCommit: payload.indexedCommit, movedFrom: payload.moved?.from, rekeyed: payload.rekeyed, retired: payload.retired ?? [])
    } else {
      self = .rootConflict(vaultId: payload.vaultId, root: payload.root, existingRoot: payload.existingRoot ?? "", message: payload.message ?? "")
    }
  }
}

/// A vault the file holds: its root, and whether its first build finished.
public struct IndexedVault: Codable, Equatable, Sendable {
  public var vaultId: String
  public var root: String
  public var built: Bool?
}

public struct IndexCheckpointResult: Codable, Equatable, Sendable {
  public var busy: Bool
  public var log: Int
  public var checkpointed: Int
}

public struct IndexEngineError: Error, CustomStringConvertible, Equatable, Sendable {
  public var code: String
  public var message: String

  public init(code: String, message: String) {
    self.code = code
    self.message = message
  }

  public var description: String { "\(code): \(message)" }
}

/// One `WorkerReply` (`{ jobId, ok, value }` or `{ ok: false, error }`).
enum WorkerReplyDecoder {
  private struct Envelope<Value: Decodable>: Decodable {
    var ok: Bool
    var value: Value?
    var error: IndexEngineErrorPayload?
  }

  private struct IndexEngineErrorPayload: Decodable {
    var code: String?
    var message: String?
  }

  private struct Ignored: Decodable {
    init(from decoder: Decoder) throws {}
  }

  static func decode<Value: Decodable>(_ type: Value.Type, from json: String) throws -> Value? {
    let envelope = try JSONDecoder().decode(Envelope<Value>.self, from: Data(json.utf8))
    guard envelope.ok else { throw IndexEngineError(code: envelope.error?.code ?? "failed", message: envelope.error?.message ?? "The index writer failed.") }
    return envelope.value
  }

  /// A reply whose value is not needed: only its failure.
  static func check(_ json: String) throws {
    _ = try decode(Ignored.self, from: json)
  }

  static func openVault(_ json: String) throws -> OpenVaultResult {
    guard let payload = try decode(OpenVaultResult.Payload.self, from: json) else {
      throw IndexEngineError(code: "failed", message: "The index writer did not answer the vault open.")
    }
    return OpenVaultResult(payload)
  }
}
