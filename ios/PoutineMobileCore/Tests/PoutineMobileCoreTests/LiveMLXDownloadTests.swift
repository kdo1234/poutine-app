import Foundation
import Testing
@testable import PoutineMobileCore

/// Live Hub download of the smallest catalog model (`mlx-community/Qwen3.5-0.8B-4bit`,
/// about 630 MB). Skipped unless `POUTINE_LIVE_MLX=1`. Launch with `HF_HUB_CACHE` and
/// `POUTINE_LIVE_MLX_ROOT` already set: Hub reads `ProcessInfo` environment at first
/// use, so a later `setenv` does not move the cache.
///
/// ```
/// ROOT=$(mktemp -d /tmp/poutine-live-mlx.XXXXXX)
/// mkdir -p "$ROOT/huggingface/hub"
/// POUTINE_LIVE_MLX=1 POUTINE_LIVE_MLX_ROOT="$ROOT" \
///   HF_HUB_CACHE="$ROOT/huggingface/hub" HF_HOME="$ROOT/hf-home" \
///   swift test --package-path ios/PoutineMobileCore \
///   --filter liveMlxDownloadInstallsAndDropsACancelledPartial
/// ```
private let liveMlxDownloadEnabled = ProcessInfo.processInfo.environment["POUTINE_LIVE_MLX"] == "1"

private let liveModelId = "mlx-community/Qwen3.5-0.8B-4bit"

private enum LiveMLXHarnessError: Error, CustomStringConvertible {
  case refusingCache(String)
  case noPartialBytes
  case buttonCheck(String)

  var description: String {
    switch self {
    case .refusingCache(let message): message
    case .noPartialBytes: "The download wrote no bytes into the temporary Hub cache before the wait ended."
    case .buttonCheck(let output): "The Download button check failed.\n\(output)"
    }
  }
}

@Test(
  .enabled(if: liveMlxDownloadEnabled),
  .timeLimit(.minutes(20))
)
func liveMlxDownloadInstallsAndDropsACancelledPartial() async throws {
  let environment = ProcessInfo.processInfo.environment
  let rootPath = try #require(environment["POUTINE_LIVE_MLX_ROOT"])
  let hubPath = try #require(environment["HF_HUB_CACHE"])
  let root = URL(fileURLWithPath: rootPath, isDirectory: true)
  let hub = URL(fileURLWithPath: hubPath, isDirectory: true)
  let expectedHub = root.appendingPathComponent("huggingface/hub", isDirectory: true)
  guard hub.standardizedFileURL.path == expectedHub.standardizedFileURL.path else {
    throw LiveMLXHarnessError.refusingCache("HF_HUB_CACHE must be \(expectedHub.path).")
  }
  guard root.path.hasPrefix("/tmp/") || root.path.hasPrefix(FileManager.default.temporaryDirectory.path) else {
    throw LiveMLXHarnessError.refusingCache("POUTINE_LIVE_MLX_ROOT must be a temporary directory.")
  }
  let homeCache = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent(".cache/huggingface/hub/models--mlx-community--Qwen3.5-0.8B-4bit", isDirectory: true)
  let homeBytesBefore = directoryByteCount(homeCache)
  defer { try? FileManager.default.removeItem(at: root) }

  let store = MobileModelInstallStore(
    markerDirectory: root.appendingPathComponent("markers", isDirectory: true),
    cacheDirectory: root
  )
  let repo = hub.appendingPathComponent("models--mlx-community--Qwen3.5-0.8B-4bit", isDirectory: true)
  #expect(store.isInstalled(modelId: liveModelId) == false)

  let task = Task {
    try await MLXRuntimeAdapter().downloadIfNeeded(modelId: liveModelId, source: MobileHuggingFaceSource())
  }
  let sawBytes = await waitForPartialBytes(in: hub, repo: repo, store: store)
  if !sawBytes {
    throw LiveMLXHarnessError.noPartialBytes
  }
  #expect(store.hasCompleteSnapshot(modelId: liveModelId) == false)
  task.cancel()

  let event = await downloadEvent(from: task)
  let resolution = try resolveLikeThePlugin(event, modelId: liveModelId, store: store)
  print("LIVE_MLX_CANCEL_STATE=\(resolution.state ?? "nil")")
  try #require(resolution.state == "notInstalled")
  try #require(resolution.markInstalled == false)
  try #require(resolution.deletePartialCache == true)
  #expect(store.isInstalled(modelId: liveModelId) == false)
  #expect(FileManager.default.fileExists(atPath: repo.path) == false)
  try assertDownloadButtonShowsDownload(for: resolution.state ?? "")

  try await MLXRuntimeAdapter().downloadIfNeeded(modelId: liveModelId, source: MobileHuggingFaceSource())
  // A branch download finishes in snapshots/<commit> and refs/main. That tree is
  // installed before the plugin writes its marker. Hub still skips the metadata
  // JSON when the revision is "main".
  let weights = try weightFiles(in: repo)
  guard weights.contains(where: { $0.bytes > 1_000_000 }) else {
    let found = weights.map { "\($0.name) \($0.bytes)" }.joined(separator: ", ")
    throw LiveMLXHarnessError.refusingCache("The download returned without a model weight in \(repo.path). Found: \(found)")
  }
  #expect(store.hasCompleteSnapshot(modelId: liveModelId))
  let installed = MLXDownloadResolution.resolve(.succeeded, completeInstallRemains: store.isInstalled(modelId: liveModelId))
  try apply(installed, modelId: liveModelId, store: store)
  #expect(installed.state == "installed")
  #expect(installed.markInstalled)
  #expect(store.isInstalled(modelId: liveModelId))
  #expect(directoryByteCount(homeCache) == homeBytesBefore)
  print("LIVE_MLX_INSTALLED=1")
}

/// The plugin's cancel and failure path: publish the resolution, and delete the
/// partial Hub tree only when that resolution says to.
private func resolveLikeThePlugin(
  _ event: LiveDownloadEvent,
  modelId: String,
  store: MobileModelInstallStore
) throws -> MLXDownloadResolution {
  switch event {
  case .cancelled:
    let resolution = MLXDownloadResolution.resolve(.cancelled, completeInstallRemains: store.isInstalled(modelId: modelId))
    try apply(resolution, modelId: modelId, store: store)
    return resolution
  case .failed(let message):
    let resolution = MLXDownloadResolution.resolve(.failed(message), completeInstallRemains: store.isInstalled(modelId: modelId))
    try apply(resolution, modelId: modelId, store: store)
    return resolution
  case .succeededAfterCancel:
    // Same as the plugin: a success that loses the race with cancel does not
    // mark the model installed and does not delete the tree.
    let late = MLXDownloadResolution.lateSuccessAfterCancel()
    try apply(late, modelId: modelId, store: store)
    if store.hasCompleteSnapshot(modelId: modelId) {
      throw LiveMLXHarnessError.refusingCache("The download finished before cancel. The partial-cache check did not run.")
    }
    throw LiveMLXHarnessError.refusingCache("Cancel returned success with an incomplete snapshot, and the partial cache would stay.")
  }
}

private func apply(_ resolution: MLXDownloadResolution, modelId: String, store: MobileModelInstallStore) throws {
  if resolution.deletePartialCache {
    store.removePartialHubTree(modelId: modelId)
  }
  if resolution.markInstalled {
    try store.markInstalled(modelId: modelId)
  }
}

private enum LiveDownloadEvent {
  case cancelled
  case failed(String)
  case succeededAfterCancel
}

private func downloadEvent(from task: Task<Void, Error>) async -> LiveDownloadEvent {
  do {
    try await task.value
    return .succeededAfterCancel
  } catch is CancellationError {
    return .cancelled
  } catch {
    return .failed(String(describing: error))
  }
}

private func waitForPartialBytes(in hub: URL, repo: URL, store: MobileModelInstallStore) async -> Bool {
  let deadline = Date().addingTimeInterval(180)
  while Date() < deadline {
    if store.hasCompleteSnapshot(modelId: liveModelId) { return false }
    if directoryByteCount(repo) > 0 || directoryByteCount(hub) > 0 { return true }
    try? await Task.sleep(nanoseconds: 200_000_000)
  }
  return false
}

private struct LiveWeightFile {
  var name: String
  var bytes: Int64
}

/// Weight files under the Hub repo, following symlinks to the blob.
private func weightFiles(in repo: URL) throws -> [LiveWeightFile] {
  guard let enumerator = FileManager.default.enumerator(
    at: repo,
    includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey],
    options: []
  ) else { return [] }
  var found: [LiveWeightFile] = []
  for case let file as URL in enumerator {
    guard file.pathExtension == "safetensors" else { continue }
    let values = try file.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey])
    if values.isDirectory == true { continue }
    var bytes = Int64(values.fileSize ?? 0)
    if values.isSymbolicLink == true {
      let destination = try FileManager.default.destinationOfSymbolicLink(atPath: file.path)
      let resolved = URL(fileURLWithPath: destination, relativeTo: file.deletingLastPathComponent()).standardizedFileURL
      let attributes = try FileManager.default.attributesOfItem(atPath: resolved.path)
      bytes = (attributes[.size] as? NSNumber)?.int64Value ?? bytes
    }
    found.append(LiveWeightFile(name: file.lastPathComponent, bytes: bytes))
  }
  return found
}

private func directoryByteCount(_ url: URL) -> Int64 {
  guard let enumerator = FileManager.default.enumerator(
    at: url,
    includingPropertiesForKeys: [.fileSizeKey, .isDirectoryKey],
    options: []
  ) else { return 0 }
  var total: Int64 = 0
  for case let file as URL in enumerator {
    let values = try? file.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey])
    if values?.isDirectory == true { continue }
    total += Int64(values?.fileSize ?? 0)
  }
  return total
}

/// Runs the app's row builder and the Models button label for this state.
private func assertDownloadButtonShowsDownload(for state: String) throws {
  let repo = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
  let vitest = repo.appendingPathComponent("node_modules/vitest/vitest.mjs")
  let marker = URL(fileURLWithPath: ProcessInfo.processInfo.environment["POUTINE_LIVE_MLX_ROOT"] ?? "")
    .appendingPathComponent("button-label.txt")
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
  process.arguments = ["node", vitest.path, "run", "--config", "vitest.live.config.ts", "src/domain/liveMlxDownloadButton.live.test.ts"]
  process.currentDirectoryURL = repo
  var env = ProcessInfo.processInfo.environment
  env["POUTINE_LIVE_MLX"] = "1"
  env["POUTINE_LIVE_MLX_OBSERVED_STATE"] = state
  env["POUTINE_LIVE_MLX_BUTTON_OUT"] = marker.path
  process.environment = env
  let pipe = Pipe()
  process.standardOutput = pipe
  process.standardError = pipe
  try process.run()
  process.waitUntilExit()
  let output = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
  let written = (try? String(contentsOf: marker, encoding: .utf8)) ?? ""
  guard process.terminationStatus == 0, written.contains("Download") else {
    throw LiveMLXHarnessError.buttonCheck(output + "\n" + written)
  }
  print("LIVE_MLX_BUTTON=Download")
}
