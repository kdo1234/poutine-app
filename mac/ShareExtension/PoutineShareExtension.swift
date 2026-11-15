import AppKit
import Foundation
import os
import PoutineLogging
import PoutineLoggingOSLog
import PoutineShareStagingApple
import UniformTypeIdentifiers
import PoutineFileProtection

/// Share → Poutine on the Mac (SM3, the same path as iOS): every shared image or file is copied
/// with `loadFileRepresentation` into the app group's `incoming/<share>.files/` folder (never
/// read into memory or base64'd), its MIME type comes from `UTType.preferredMIMEType`, and
/// `incoming/<share>.json` lists the text, the link, every staged file and every failure. The
/// app (electron/macShareQueue.ts) opens it in Quick Entry and shows each failure in its notice
/// tray on the next consume. Nothing is dropped without a log line and a manifest entry.
@objc(PoutineShareExtensionHandler)
class PoutineShareExtensionHandler: NSObject, NSExtensionRequestHandling {
  /// The team-prefixed app group the host reads: Info.plist's `PoutineAppGroupIdentifier`, which
  /// scripts/build-mac-share-extension.mjs fills from the builder's team. Nil when it was built with no team.
  private static let appGroupId: String? = {
    guard let value = Bundle.main.object(forInfoDictionaryKey: "PoutineAppGroupIdentifier") as? String,
          !value.contains("$(") else { return nil }
    return value
  }()
  private static let incomingDirectory = "incoming"
  private static let wakeURL = URL(string: "poutine://share")
  private static let logger = PoutineNativeLogger(category: "share-extension")
  /// Info.plist's NSExtensionActivationSupportsAttachmentsWithMaxCount: the most files one share keeps.
  static let maxFiles = 4

  func beginRequest(with context: NSExtensionContext) {
    PoutineOSLog.install()
    let request = ShareRequest(context: context)
    Task {
      await Self.share(request.items)
      request.complete()
    }
  }

  private static func share(_ items: [NSExtensionItem]) async {
    guard let appGroupId,
          let containerURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) else {
      // No shared folder: the app can't be told, so the log is the only record.
      logger.error("native.share.container_missing", .safe(["itemCount": .int(items.count), "hasAppGroup": .bool(appGroupId != nil)]))
      return
    }
    let incomingURL = containerURL.appendingPathComponent(incomingDirectory, isDirectory: true)
    let shareId = "\(Int(Date().timeIntervalSince1970 * 1_000))-\(UUID().uuidString)"
    let staging = ShareStaging(parent: incomingURL, folderName: "\(shareId).files")
    let manifest = ShareManifest()
    for item in items {
      if let text = item.attributedContentText?.string { manifest.addText(text) }
      for provider in item.attachments ?? [] {
        await collect(provider, into: manifest, staging: staging)
      }
    }
    guard !manifest.isEmpty else {
      logger.warn("native.share.empty", .safe(["itemCount": .int(items.count)]))
      staging.discard()
      return
    }
    do {
      try FileManager.default.createDirectory(at: incomingURL, withIntermediateDirectories: true)
      let data = try JSONSerialization.data(withJSONObject: manifest.json(), options: [])
      // Written last: the app reads a share only once its files are in place.
      try VaultFileAccess.replace(data, at: incomingURL.appendingPathComponent("\(shareId).json"))
      if let wakeURL { NSWorkspace.shared.open(wakeURL) }
    } catch {
      staging.discard()
      logger.exception("native.share.queue_failed", error, .safe([
        "fileCount": .int(manifest.fileCount),
        "failureCount": .int(manifest.failureCount),
      ]))
    }
  }

  /// One provider: a web link, an image or file (staged), or text/HTML.
  private static func collect(_ provider: NSItemProvider, into manifest: ShareManifest, staging: ShareStaging) async {
    let isFile = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
    if !isFile, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier), let url = await loadURL(provider) {
      manifest.addURL(url)
      return
    }
    if let type = fileType(of: provider, isFile: isFile) {
      await stage(provider, type: type, into: manifest, staging: staging)
      return
    }
    var loadedText = false
    if provider.hasItemConformingToTypeIdentifier(UTType.html.identifier), let html = await loadString(provider, type: .html) {
      manifest.addHTML(html)
      loadedText = true
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), let text = await loadString(provider, type: .plainText) {
      manifest.addText(text)
      loadedText = true
    }
    if !loadedText {
      logger.error("native.share.item_unreadable", .safe(["typeIdentifiers": .stringArray(provider.registeredContentTypes.map(\.identifier))]))
      manifest.addFailure("\(provider.suggestedName ?? "A shared item") could not be read.")
    }
  }

  /// The type to copy as a file: an image's own type (HEIC stays HEIC), or a file's or other
  /// data's first type. Plain text and HTML that are not files are read as text instead.
  private static func fileType(of provider: NSItemProvider, isFile: Bool) -> UTType? {
    let types = provider.registeredContentTypes
    if let image = types.first(where: { $0.conforms(to: .image) }) { return image }
    if !isFile, types.contains(where: { $0.conforms(to: .plainText) || $0.conforms(to: .html) }) { return nil }
    return types.first(where: { $0.conforms(to: .data) || $0.conforms(to: .content) })
  }

  private static func stage(_ provider: NSItemProvider, type: UTType, into manifest: ShareManifest, staging: ShareStaging) async {
    let name = provider.suggestedName ?? "A shared file"
    guard manifest.fileCount < maxFiles else {
      logger.error("native.share.too_many_files", .safe(["maxFiles": .int(maxFiles)]))
      manifest.addFailure("\(name) was not saved: one share keeps at most \(maxFiles) files.")
      return
    }
    let outcome = await staging.stageFile(provider, type: type, errorText: { $0.localizedDescription })
    guard let url = outcome.url else {
      logger.error("native.share.copy_failed", .safe(["typeIdentifier": .string(type.identifier)]))
      manifest.addFailure("\(name) could not be copied. \(outcome.error ?? ShareStaging.missingFileMessage)")
      return
    }
    let mimeType = type.preferredMIMEType ?? UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    let byteSize: Int
    do {
      byteSize = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    } catch {
      logger.exception("native.share.file_size", error)
      byteSize = 0
    }
    // Relative to `incoming/`: `<share>.files/<copy>/<name>`.
    let relativePath = ([staging.directory.lastPathComponent] + url.pathComponents.suffix(2)).joined(separator: "/")
    manifest.addFile(path: relativePath, name: url.lastPathComponent, mimeType: mimeType, byteSize: byteSize)
  }

  private static func loadURL(_ provider: NSItemProvider) async -> String? {
    let item: Any
    do {
      item = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier)
    } catch {
      logger.exception("native.share.load_url", error)
      return nil
    }
    if let url = item as? URL { return url.absoluteString }
    if let text = item as? String { return text }
    if let data = item as? Data { return String(data: data, encoding: .utf8) }
    return nil
  }

  private static func loadString(_ provider: NSItemProvider, type: UTType) async -> String? {
    let item: Any
    do {
      item = try await provider.loadItem(forTypeIdentifier: type.identifier)
    } catch {
      logger.exception("native.share.load_text", error)
      return nil
    }
    if let text = item as? String { return text }
    if let data = item as? Data { return String(data: data, encoding: .utf8) }
    if let text = item as? NSAttributedString { return text.string }
    return nil
  }
}

/// The extension context, handed to the share task and completed after it.
private final class ShareRequest: Sendable {
  private struct State {
    var context: NSExtensionContext
    var items: [NSExtensionItem]
  }

  // NSExtensionContext and NSExtensionItem are not Sendable. The one share task reads them under the lock.
  private let state: OSAllocatedUnfairLock<State>

  init(context: NSExtensionContext) {
    let items = context.inputItems.compactMap { $0 as? NSExtensionItem }
    state = OSAllocatedUnfairLock(uncheckedState: State(context: context, items: items))
  }

  var items: [NSExtensionItem] { state.withLockUnchecked { $0.items } }

  func complete() {
    state.withLockUnchecked { $0.context.completeRequest(returningItems: nil, completionHandler: nil) }
  }
}

/// What one share holds: every text (joined), the first web link (later ones join the text), the
/// first HTML, each staged file and each failure. Filled by one task, one provider at a time.
private struct ShareStagedFile: Sendable {
  var path: String
  var name: String
  var mimeType: String
  var byteSize: Int
}

private final class ShareManifest: Sendable {
  private struct State: Sendable {
    var texts: [String] = []
    var url: String?
    var html: String?
    var files: [ShareStagedFile] = []
    var failures: [String] = []
  }

  private let state = OSAllocatedUnfairLock(initialState: State())

  var fileCount: Int { state.withLock { $0.files.count } }
  var failureCount: Int { state.withLock { $0.failures.count } }
  var isEmpty: Bool {
    state.withLock { $0.texts.isEmpty && $0.url == nil && $0.html == nil && $0.files.isEmpty && $0.failures.isEmpty }
  }

  func addText(_ value: String) {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    state.withLock { state in
      if !state.texts.contains(trimmed) { state.texts.append(trimmed) }
    }
  }

  func addURL(_ value: String) {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    state.withLock { state in
      if state.url == nil { state.url = trimmed }
      else if state.url != trimmed, !state.texts.contains(trimmed) { state.texts.append(trimmed) }
    }
  }

  func addHTML(_ value: String) {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    state.withLock { state in
      if state.html == nil { state.html = trimmed }
    }
  }

  func addFile(path: String, name: String, mimeType: String, byteSize: Int) {
    state.withLock { $0.files.append(ShareStagedFile(path: path, name: name, mimeType: mimeType, byteSize: byteSize)) }
  }

  func addFailure(_ reason: String) {
    state.withLock { $0.failures.append(reason) }
  }

  func json() -> [String: Any] {
    state.withLockUnchecked { state in
      var result: [String: Any] = [
        "type": "share",
        "capturedAt": UtcTimestamp.string(from: Date()),
        "files": state.files.map { ["path": $0.path, "name": $0.name, "mimeType": $0.mimeType, "byteSize": $0.byteSize] },
        "failures": state.failures,
      ]
      if !state.texts.isEmpty { result["text"] = state.texts.joined(separator: "\n\n") }
      if let url = state.url { result["url"] = url }
      if let html = state.html { result["html"] = html }
      return result
    }
  }
}
