import Foundation
import PoutineCapture

public struct MobileModelResponse: Equatable, Sendable {
  public var text: String
  public var modelId: String
  public var durationSeconds: TimeInterval

  public init(text: String, modelId: String, durationSeconds: TimeInterval) {
    self.text = text
    self.modelId = modelId
    self.durationSeconds = durationSeconds
  }
}

/// Pure policy: with only one MLX model resident per process (report
/// reports/tech-stt-local-models.md §5.5, "Keep one resident LLM per process and
/// unload on switch"), decide which currently-loaded model ids must be evicted
/// before loading `requestedModelId`. Kept free of any MLX/runtime dependency so
/// it can be unit-tested without real model weights.
public enum SingleModelResidency {
  public static func idsToEvict(loadedModelIds: [String], beforeLoading requestedModelId: String) -> [String] {
    loadedModelIds.filter { $0 != requestedModelId }
  }
}

/// MLX keeps freed generation buffers in its own cache and they count toward
/// the process footprint jetsam watches. Measured (E4, app adapter on a Mac):
/// Qwen3.5-2B peaked at 4.8 GB footprint for 2.0 GB of live MLX memory; with a
/// 64 MB cap, 1.9 GB at the same tokens/s. The bridge sets this before loading.
public enum MobileMLXMemoryPolicy {
  public static let bufferCacheLimitBytes = 64 * 1024 * 1024
}

public protocol MobileModelRuntimeAdapter: Sendable {
  /// Downloads from `source` (Settings → Components → Download sources: huggingface.co or a mirror).
  func downloadIfNeeded(modelId: String, source: MobileHuggingFaceSource) async throws
  func warm(modelId: String) async throws
  func unload(modelId: String?) async
  func respond(modelId: String, prompt: String, options: MobileModelGenerationOptions) async throws -> MobileModelResponse
}

public enum MLXRuntimeAdapterError: Error, Equatable, LocalizedError {
  case runtimeUnavailable(String)
  case modelNotInCatalog(String)
  case modelNotDownloaded(String)

  public var errorDescription: String? {
    switch self {
    case .runtimeUnavailable(let modelId):
      "MLX Swift is not linked for \(MobileLLMModel.defaultDisplayName(for: modelId)). Link MLXLMCommon, MLXLLM, HuggingFace, and Tokenizers into the PoutineMobile app target."
    case .modelNotInCatalog(let modelId):
      "\(MobileLLMModel.defaultDisplayName(for: modelId)) is not one of the approved Poutine mobile models."
    case .modelNotDownloaded(let modelId):
      "\(MobileLLMModel.defaultDisplayName(for: modelId)) is not downloaded. Download it in Settings → On-Device Models before loading."
    }
  }
}

public struct MLXRuntimeAdapter: MobileModelRuntimeAdapter, MobileModelRunner {
  public init() {}

  public func downloadIfNeeded(modelId: String, source: MobileHuggingFaceSource) async throws {
    let modelId = try validate(modelId: modelId)
    #if targetEnvironment(simulator)
    // Simulator: no-op. Ollama on the host Mac handles inference;
    // no model files need to be fetched.
    _ = (modelId, source)
    #else
    #if canImport(MLXLMCommon) && canImport(MLXLLM) && canImport(HuggingFace) && canImport(Tokenizers)
    try await MLXRuntimeBridge.shared.downloadIfNeeded(modelId: modelId, source: source)
    #else
    throw MLXRuntimeAdapterError.runtimeUnavailable(modelId)
    #endif
    #endif
  }

  public func warm(modelId: String) async throws {
    let modelId = try validate(modelId: modelId)
    #if targetEnvironment(simulator)
    // Simulator: Ollama is always ready; no warm-up needed.
    _ = modelId
    #else
    #if canImport(MLXLMCommon) && canImport(MLXLLM) && canImport(HuggingFace) && canImport(Tokenizers)
    try await MLXRuntimeBridge.shared.warm(modelId: modelId)
    #else
    throw MLXRuntimeAdapterError.runtimeUnavailable(modelId)
    #endif
    #endif
  }

  public func unload(modelId: String? = nil) async {
    #if targetEnvironment(simulator)
    _ = modelId
    await SimulatorOllamaClient.shared.unload()
    #else
    #if canImport(MLXLMCommon) && canImport(MLXLLM) && canImport(HuggingFace) && canImport(Tokenizers)
    await MLXRuntimeBridge.shared.unload(modelId: modelId)
    #else
    _ = modelId
    #endif
    #endif
  }

  public func respond(modelId: String, prompt: String, options: MobileModelGenerationOptions = MobileModelGenerationOptions()) async throws -> MobileModelResponse {
    let modelId = try validate(modelId: modelId)
    #if targetEnvironment(simulator)
    // Simulator: proxy to Ollama running on the host Mac (localhost:11434).
    // This gives real model responses so the full chat UI can be tested without hardware.
    let started = Date()
    let text = try await SimulatorOllamaClient.shared.generate(prompt: prompt, options: options)
    return MobileModelResponse(
      text: text, modelId: modelId, durationSeconds: Date().timeIntervalSince(started))
    #else
    #if canImport(MLXLMCommon) && canImport(MLXLLM) && canImport(HuggingFace) && canImport(Tokenizers)
    let started = Date()
    let text = try await MLXRuntimeBridge.shared.respond(modelId: modelId, prompt: prompt, options: options)
    return MobileModelResponse(
      text: text, modelId: modelId, durationSeconds: Date().timeIntervalSince(started))
    #else
    throw MLXRuntimeAdapterError.runtimeUnavailable(modelId)
    #endif
    #endif
  }

  public func respond(modelId: String, prompt: String) async throws -> String {
    try await respond(modelId: modelId, prompt: prompt).text
  }

  private func validate(modelId: String) throws -> String {
    let modelId = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !modelId.isEmpty, MobileModelCatalog.bundledModels.contains(where: { $0.id == modelId })
    else { throw MLXRuntimeAdapterError.modelNotInCatalog(modelId) }
    return modelId
  }
}

// MARK: - Simulator Ollama Proxy

#if targetEnvironment(simulator)
/// Routes MLX inference calls to an Ollama server on the host Mac (localhost:11434).
/// Picks the first available model automatically so no manual configuration is needed.
private actor SimulatorOllamaClient {
  static let shared = SimulatorOllamaClient()

  private let baseURL = "http://localhost:11434"
  private var resolvedModel: String?

  /// Generate a response for `prompt` using the first available Ollama model.
  func generate(prompt: String, options: MobileModelGenerationOptions = MobileModelGenerationOptions()) async throws -> String {
    let model = try await pickModel()
    return try await callGenerate(model: model, prompt: prompt, options: options)
  }

  func unload() {
    resolvedModel = nil
  }

  // MARK: - Private

  private func pickModel() async throws -> String {
    if let cached = resolvedModel { return cached }
    guard let url = URL(string: "\(baseURL)/api/tags") else {
      throw SimOllamaError.unreachable
    }
    let (data, _) = try await URLSession.shared.data(from: url)
    guard
      let json = SurfacedMobileFailure.optional("mobile.mlx_runtime_adapter.json_object", { try JSONSerialization.jsonObject(with: data) }) as? [String: Any],
      let models = json["models"] as? [[String: Any]],
      let first = models.first?["name"] as? String
    else { throw SimOllamaError.noModels }
    resolvedModel = first
    return first
  }

  private func callGenerate(model: String, prompt: String, options: MobileModelGenerationOptions) async throws -> String {
    guard let url = URL(string: "\(baseURL)/api/chat") else {
      throw SimOllamaError.unreachable
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.timeoutInterval = 120
    request.httpBody = try JSONSerialization.data(withJSONObject: [
      "model": model,
      "messages": options.transcript(prompt: prompt).map { ["role": $0.role, "content": $0.content] },
      "stream": false,
      "options": [
        "num_predict": options.maxNewTokens ?? 256,
        "num_ctx": options.contextTokenLimit ?? 2048,
      ],
    ] as [String: Any])
    let (data, response) = try await URLSession.shared.data(for: request)
    if let http = response as? HTTPURLResponse, http.statusCode != 200 {
      let body = String(data: data, encoding: .utf8) ?? "(no body)"
      throw SimOllamaError.httpError(http.statusCode, body)
    }
    guard
      let json = SurfacedMobileFailure.optional("mobile.mlx_runtime_adapter.json_object_2", { try JSONSerialization.jsonObject(with: data) }) as? [String: Any],
      let message = json["message"] as? [String: Any],
      let text = message["content"] as? String
    else { throw SimOllamaError.badResponse }
    return text
  }
}

private enum SimOllamaError: Error, LocalizedError {
  case unreachable
  case noModels
  case badResponse
  case httpError(Int, String)

  var errorDescription: String? {
    switch self {
    case .unreachable:
      return "Ollama is not running at localhost:11434. Start Ollama on the host Mac to use MLX models in the simulator."
    case .noModels:
      return "No Ollama models are installed. Run 'ollama pull phi4' (or any model) on the host Mac."
    case .badResponse:
      return "Unexpected response format from Ollama."
    case .httpError(let code, let body):
      return "Ollama returned HTTP \(code): \(body)"
    }
  }
}
#endif

// MARK: - Real-device MLX bridge (Apple Silicon only)

#if canImport(MLXLMCommon) && canImport(MLXLLM) && canImport(HuggingFace) && canImport(Tokenizers)
import MLX
import MLXLLM
import MLXLMCommon
import HuggingFace
import Tokenizers

private actor MLXRuntimeBridge {
  static let shared = MLXRuntimeBridge()
  private var loadedModels: [String: ModelContainer] = [:]

  /// The catalog's pinned commit for every download and every load (DL6): no model reads `main`.
  private static func pinnedConfiguration(modelId: String) throws -> ModelConfiguration {
    guard let revision = MobileModelCatalog.revision(for: modelId) else { throw MLXRuntimeAdapterError.modelNotInCatalog(modelId) }
    return ModelConfiguration(id: modelId, revision: revision)
  }

  /// Download model files to the HuggingFace on-disk cache.
  /// Does NOT load weights into GPU memory — that is deferred to `warm` / first `respond`.
  func downloadIfNeeded(modelId: String, source: MobileHuggingFaceSource) async throws {
    if loadedModels[modelId] != nil { return }
    let configuration = try Self.pinnedConfiguration(modelId: modelId)
    _ = try await withError {
      try await MLXLMCommon.resolve(
        configuration: configuration,
        from: HubSnapshotDownloader(localOnly: false, source: source),
        useLatest: false,
        progressHandler: { _ in }
      )
    }
  }

  /// Load model weights from the HuggingFace cache into GPU memory.
  func warm(modelId: String) async throws {
    _ = try await container(modelId: modelId)
  }

  func unload(modelId: String? = nil) {
    if let modelId {
      loadedModels.removeValue(forKey: modelId)
    } else {
      loadedModels.removeAll()
    }
  }

  func respond(modelId: String, prompt: String, options: MobileModelGenerationOptions = MobileModelGenerationOptions()) async throws -> String {
    let model = try await container(modelId: modelId)
    let generationParameters = GenerateParameters(
      maxTokens: options.maxNewTokens,
      maxKVSize: options.contextTokenLimit
    )
    // Thinking off in the template + strip any reasoning that still comes back
    // (Qwen3/Qwen3.5 are hybrid thinking models; see MobileModelThinkingOutput).
    // Structured turns (AI1): the system text as instructions and the earlier turns as history,
    // so the chat template keeps each role instead of reading one flattened user turn.
    let session = ChatSession(
      model,
      instructions: options.instructions?.isEmpty == false ? options.instructions : nil,
      history: options.history.map { $0.role == .assistant ? Chat.Message.assistant($0.content) : Chat.Message.user($0.content) },
      generateParameters: generationParameters,
      additionalContext: MobileModelThinkingOutput.chatTemplateContext
    )
    let text = try await withError {
      try await session.respond(to: prompt)
    }
    return MobileModelThinkingOutput.stripped(text)
  }

  /// Load from the local on-disk HuggingFace cache — no network call.
  private func container(modelId: String) async throws -> ModelContainer {
    if let loaded = loadedModels[modelId] { return loaded }
    // Only one MLX model stays resident per process — drop any other loaded
    // model before loading this one (SingleModelResidency).
    for staleId in SingleModelResidency.idsToEvict(loadedModelIds: Array(loadedModels.keys), beforeLoading: modelId) {
      loadedModels.removeValue(forKey: staleId)
    }
    Memory.cacheLimit = MobileMLXMemoryPolicy.bufferCacheLimitBytes
    let configuration = try Self.pinnedConfiguration(modelId: modelId)
    let resolved = try await withError {
      try await MLXLMCommon.resolve(
        configuration: configuration,
        from: HubSnapshotDownloader(localOnly: true),
        useLatest: false,
        progressHandler: { _ in }
      )
    }
    let container = try await withError {
      try await LLMModelFactory.shared.loadContainer(
        from: resolved.modelDirectory,
        using: TransformersTokenizerLoader()
      )
    }
    loadedModels[modelId] = container
    return container
  }
}

private enum MobileHuggingFaceDownloadError: Error, LocalizedError {
  case invalidRepositoryID(String)
  case missingRevision(String)
  var errorDescription: String? {
    switch self {
    case .invalidRepositoryID(let id): return "Invalid Hugging Face repository ID: \(id)"
    case .missingRevision(let id): return "No pinned revision for \(id); a model download reads a catalog commit, never main."
    }
  }
}

/// Downloads to the HuggingFace on-disk cache via `HubClient`, from the source's
/// endpoint with its origin-bound token (never the process environment's HF_ENDPOINT).
/// `localOnly = true` → resolves from cache only, throws if files are absent.
/// Integrity: the catalog pins a commit revision per model and gives no per-file sha256, so there is
/// no pinned hash to verify a Hub snapshot against; the pinned commit is the only check.
private struct HubSnapshotDownloader: Downloader {
  private let hubClient: HubClient
  private let localOnly: Bool

  init(localOnly: Bool = false, source: MobileHuggingFaceSource = MobileHuggingFaceSource()) {
    self.hubClient = HubClient(host: source.effectiveEndpoint, bearerToken: source.bearerToken)
    self.localOnly = localOnly
  }

  func download(
    id: String,
    revision: String?,
    matching patterns: [String],
    useLatest: Bool,
    progressHandler: @Sendable @escaping (Progress) -> Void
  ) async throws -> URL {
    guard let repoID = Repo.ID(rawValue: id) else {
      throw MobileHuggingFaceDownloadError.invalidRepositoryID(id)
    }
    guard let revision else { throw MobileHuggingFaceDownloadError.missingRevision(id) }
    return try await hubClient.downloadSnapshot(
      of: repoID,
      revision: revision,
      matching: patterns,
      localFilesOnly: localOnly,
      progressHandler: { @MainActor progress in progressHandler(progress) }
    )
  }
}

private struct TransformersTokenizerLoader: TokenizerLoader {
  func load(from directory: URL) async throws -> any MLXLMCommon.Tokenizer {
    let tokenizer = try await AutoTokenizer.from(modelFolder: directory)
    return TransformersTokenizerBridge(tokenizer)
  }
}

private struct TransformersTokenizerBridge: MLXLMCommon.Tokenizer {
  private let upstream: any Tokenizers.Tokenizer
  init(_ upstream: any Tokenizers.Tokenizer) { self.upstream = upstream }

  func encode(text: String, addSpecialTokens: Bool) -> [Int] {
    upstream.encode(text: text, addSpecialTokens: addSpecialTokens)
  }
  func decode(tokenIds: [Int], skipSpecialTokens: Bool) -> String {
    upstream.decode(tokens: tokenIds, skipSpecialTokens: skipSpecialTokens)
  }
  func convertTokenToId(_ token: String) -> Int? { upstream.convertTokenToId(token) }
  func convertIdToToken(_ id: Int) -> String? { upstream.convertIdToToken(id) }

  var bosToken: String? { upstream.bosToken }
  var eosToken: String? { upstream.eosToken }
  var unknownToken: String? { upstream.unknownToken }

  func applyChatTemplate(
    messages: [[String: any Sendable]],
    tools: [[String: any Sendable]]?,
    additionalContext: [String: any Sendable]?
  ) throws -> [Int] {
    do {
      return try upstream.applyChatTemplate(
        messages: messages, tools: tools, additionalContext: additionalContext)
    } catch Tokenizers.TokenizerError.missingChatTemplate {
      throw MLXLMCommon.TokenizerError.missingChatTemplate
    }
  }
}
#endif
