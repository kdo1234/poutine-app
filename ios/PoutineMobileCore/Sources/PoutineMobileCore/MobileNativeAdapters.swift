import Foundation
import PoutineFileProtection
import PoutineGitCore
import PoutineSyncCore

public enum MobileNativeAdapterError: Error, Equatable, LocalizedError {
  case unsafePath(String)
  case nonAtomicWriteRequired

  public var errorDescription: String? {
    switch self {
    case .unsafePath(let path):
      "The path is outside the mobile vault sandbox: \(path)"
    case .nonAtomicWriteRequired:
      "Mobile vault writes must be atomic."
    }
  }
}

public protocol MobileVaultFileSystemAdapter: Sendable {
  var vaultRoot: URL { get }
  func assertInsideVault(_ url: URL) throws
  func writeFileAtomically(_ data: Data, to relativePath: String) async throws -> URL
  func removeFileIfExists(at relativePath: String) async throws
  func openInFilesURL(for relativePath: String) throws -> URL
}

public struct SandboxedMobileVaultFileSystemAdapter: MobileVaultFileSystemAdapter {
  public let vaultRoot: URL

  public init(vaultRoot: URL) {
    self.vaultRoot = vaultRoot.standardizedFileURL
  }

  public func assertInsideVault(_ url: URL) throws {
    do {
      try VaultPathContainment.assertInside(url, root: vaultRoot)
    } catch {
      throw MobileNativeAdapterError.unsafePath(url.standardizedFileURL.path)
    }
  }

  /// A vault-relative path from an untrusted caller (the WebView), validated by
  /// `VaultPathContainment` (no `..`, absolute path, `.git` segment or symlink escape).
  private func containedURL(_ relativePath: String) throws -> URL {
    do {
      return try VaultPathContainment.resolve(relativePath, in: vaultRoot)
    } catch {
      throw MobileNativeAdapterError.unsafePath(relativePath)
    }
  }

  public func writeFileAtomically(_ data: Data, to relativePath: String) async throws -> URL {
    let url: URL
    do {
      // Lexical join only. A symlink is refused here, the same rule as Electron's writer.
      url = try VaultPathContainment.lexicalURL(relativePath, in: vaultRoot)
    } catch {
      throw MobileNativeAdapterError.unsafePath(relativePath)
    }
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(),
      withIntermediateDirectories: true,
      attributes: VaultFileProtection.creationAttributes
    )
    do {
      try VaultPathContainment.writeAtomically(data, to: url, follow: .refuse, root: vaultRoot)
    } catch is VaultPathContainmentError {
      throw MobileNativeAdapterError.unsafePath(relativePath)
    } catch {
      throw error
    }
    // Atomic writes replace the file, so the Data Protection class must be
    // re-applied to the final item (vault encryption at rest v1; no-op on macOS).
    try VaultFileProtection.apply(to: url)
    return url
  }

  public func removeFileIfExists(at relativePath: String) async throws {
    let url = try containedURL(relativePath)
    if FileManager.default.fileExists(atPath: url.path) {
      try FileManager.default.removeItem(at: url)
    }
  }

  public func openInFilesURL(for relativePath: String) throws -> URL {
    try containedURL(relativePath)
  }
}

public struct MobileKeyboardAvoidancePolicy: Equatable, Sendable {
  public var pinsComposerAboveKeyboard: Bool
  public var keepsPickersVisible: Bool
  public var keepsMarkdownEditorSelectionVisible: Bool

  public init(pinsComposerAboveKeyboard: Bool = true, keepsPickersVisible: Bool = true, keepsMarkdownEditorSelectionVisible: Bool = true) {
    self.pinsComposerAboveKeyboard = pinsComposerAboveKeyboard
    self.keepsPickersVisible = keepsPickersVisible
    self.keepsMarkdownEditorSelectionVisible = keepsMarkdownEditorSelectionVisible
  }
}

public struct MobilePaperEditingCapabilities: Equatable, Sendable {
  public var supportsPencilInput: Bool
  public var supportsUndo: Bool
  public var supportsEraser: Bool
  public var prefersPencilOnlyDrawing: Bool
  public var showsRecognitionFailureState: Bool
  public var autosavesAtomically: Bool

  public init(policy: PoutineMobilePlatformPolicy) {
    self.supportsPencilInput = policy.canEditPaperInk
    self.supportsUndo = policy.canEditPaperInk
    self.supportsEraser = policy.canEditPaperInk
    self.prefersPencilOnlyDrawing = policy.canEditPaperInk
    self.showsRecognitionFailureState = true
    self.autosavesAtomically = true
  }
}
