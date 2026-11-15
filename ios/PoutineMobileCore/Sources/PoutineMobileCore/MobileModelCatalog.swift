import Foundation

public struct MobileLLMModel: Identifiable, Equatable, Codable, Sendable {
  public let id: String
  public let displayName: String
  public let requiresDownload: Bool
  /// The 40-hex Hugging Face commit the download and every load read (DL6). The same pin as the
  /// repo's set in components/locks/huggingface-weights.lock.json (mobileModelCatalogParity.test.ts).
  public let revision: String

  public init(id: String, revision: String, displayName: String? = nil, requiresDownload: Bool = true) {
    self.id = id
    self.revision = revision
    self.displayName = displayName ?? Self.defaultDisplayName(for: id)
    self.requiresDownload = requiresDownload
  }

  public static func defaultDisplayName(for id: String) -> String {
    id.replacingOccurrences(of: "mlx-community/", with: "")
  }
}

/// The list of models and the default id are generated (MobileModelCatalog.generated.swift, from
/// src/config/onDeviceModelCatalog.json and the weights lock); no 9B sizes (about 5 GB at 4-bit is too
/// much for 6-8 GB iPhones) and no Gemma 4 "qat-mobile" conversions (MLXLLM cannot load them).
public enum MobileModelCatalog {
  /// The pinned commit of a bundled model, nil for an id the catalog does not list.
  public static func revision(for modelId: String) -> String? {
    bundledModels.first { $0.id == modelId }?.revision
  }

  /// What the page editors' title and body cleanup shows when no model is on the device (AI8).
  public static let paperNormalizationNeedsModelHint = "AI titles need a model"

  /// The model a page editor's title and body cleanup reads (AI8, from the per-model states the
  /// MLX plugin keeps): the one resident now (a chat's model, so the cleanup does not evict it),
  /// else an installed one with the default first. Nil when none is installed: the cleanup is
  /// skipped with `paperNormalizationNeedsModelHint`. No second model is ever fetched for it.
  /// The model the app has selected (`selectedModelId`, sent by the page editor's open call) wins
  /// when it is resident or installed, so the cleanup runs on the model the user picked.
  public static func paperNormalizationModelId(modelStates: [String: String], selectedModelId: String? = nil) -> String? {
    if let selected = selectedModelId, ["loaded", "loading", "installed"].contains(modelStates[selected]) { return selected }
    let resident = modelStates.filter { $0.value == "loaded" || $0.value == "loading" }.keys.sorted()
    if let first = resident.first { return first }
    return ([defaultModelId] + bundledModels.map(\.id)).first { modelStates[$0] == "installed" }
  }
}

/// One earlier turn of a chat the on-device model reads before the prompt (AI1).
public struct MobileModelChatMessage: Equatable, Sendable {
  public enum Role: String, Equatable, Sendable {
    case user
    case assistant
  }

  public var role: Role
  public var content: String

  public init(role: Role, content: String) {
    self.role = role
    self.content = content
  }
}

public struct MobileModelGenerationOptions: Equatable, Sendable {
  public var maxNewTokens: Int?
  public var contextTokenLimit: Int?
  /// The system text, passed as the chat template's instructions rather than flattened into the prompt (AI1).
  public var instructions: String?
  /// The earlier turns, oldest first; the prompt is the newest user message.
  public var history: [MobileModelChatMessage]

  public init(
    maxNewTokens: Int? = nil,
    contextTokenLimit: Int? = nil,
    instructions: String? = nil,
    history: [MobileModelChatMessage] = []
  ) {
    self.maxNewTokens = maxNewTokens
    self.contextTokenLimit = contextTokenLimit
    self.instructions = instructions
    self.history = history
  }

  /// The whole conversation in order: instructions (when set), history, then `prompt` as the user turn.
  public func transcript(prompt: String) -> [(role: String, content: String)] {
    var messages: [(role: String, content: String)] = []
    if let instructions, !instructions.isEmpty { messages.append((role: "system", content: instructions)) }
    messages.append(contentsOf: history.map { (role: $0.role.rawValue, content: $0.content) })
    messages.append((role: "user", content: prompt))
    return messages
  }

  /// Decodes the bridge's `history` array; entries with an unknown role or no content are dropped.
  public static func history(from entries: [[String: Any]]) -> [MobileModelChatMessage] {
    entries.compactMap { entry in
      guard let raw = entry["role"] as? String, let role = MobileModelChatMessage.Role(rawValue: raw),
            let content = entry["content"] as? String
      else { return nil }
      return MobileModelChatMessage(role: role, content: content)
    }
  }
}

public protocol MobileModelRunner: Sendable {
  func warm(modelId: String) async throws
  func respond(modelId: String, prompt: String) async throws -> String
}

public struct UnconfiguredMLXModelRunner: MobileModelRunner {
  public init() {}

  public func warm(modelId: String) async throws {
    throw MobileModelRunnerError.mlxRuntimeNotLinked(modelId)
  }

  public func respond(modelId: String, prompt: String) async throws -> String {
    throw MobileModelRunnerError.mlxRuntimeNotLinked(modelId)
  }
}

public enum MobileModelRunnerError: Error, Equatable, LocalizedError {
  case mlxRuntimeNotLinked(String)

  public var errorDescription: String? {
    switch self {
    case .mlxRuntimeNotLinked(let modelId):
      "MLX Swift runtime is not linked for \(modelId). Add mlx-swift-lm to the iOS app target."
    }
  }
}
