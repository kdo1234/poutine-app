import Foundation
import PoutineFileProtection
import PoutineGitCore
import PoutineCapture
import PoutineSyncCore

public enum MobileVaultBootstrapStatus: Equatable, Sendable {
  case ready
  case created
  case createdWithoutGit
}

public struct MobileVaultBootstrapResult: Equatable, Sendable {
  public var status: MobileVaultBootstrapStatus
  public var repoPath: URL
  public var gitBackendAvailable: Bool

  public init(status: MobileVaultBootstrapStatus, repoPath: URL, gitBackendAvailable: Bool = true) {
    self.status = status
    self.repoPath = repoPath
    self.gitBackendAvailable = gitBackendAvailable
  }
}

public struct MobileVaultBootstrapper: Sendable {
  // The canonical vault `.gitignore` content, single-sourced in PoutineGitCore so iOS and
  // desktop write byte-identical files (divergence makes every first sync conflict). See
  // VaultGitignore.
  public static let gitignore = VaultGitignore.canonicalContent

  // Single-sourced in PoutineGitCore so iOS and macOS exclude identical paths.
  public static let gitExcludedPaths = PoutineGitExclusions.defaultExcludedPaths

  /// Every kind's folder from the generated kind registry, plus settings and app state.
  public static let requiredDirectories = VaultObjectDirectories.all + [
    "settings",
    ".poutine",
  ]

  public let fileSystem: MobileVaultFileSystemAdapter
  public let gitDriver: LibGit2RepositoryDriver
  public let allowsDegradedGitBootstrap: Bool

  public init(
    fileSystem: MobileVaultFileSystemAdapter,
    gitDriver: LibGit2RepositoryDriver,
    allowsDegradedGitBootstrap: Bool = true
  ) {
    self.fileSystem = fileSystem
    self.gitDriver = gitDriver
    self.allowsDegradedGitBootstrap = allowsDegradedGitBootstrap
  }

  /// Creates or repairs the vault as one exclusive job of the vault's write queue
  /// (STORE-9), so nothing else writes while it runs. It reports no changed paths.
  public func bootstrapIfNeeded(repoId: String, deviceId: String) async throws -> MobileVaultBootstrapResult {
    try await VaultWriteQueue.forVault(fileSystem.vaultRoot).bootstrap {
      try await bootstrapNow(repoId: repoId, deviceId: deviceId)
    }
  }

  private func bootstrapNow(repoId: String, deviceId: String) async throws -> (MobileVaultBootstrapResult, [String]) {
    try createRequiredDirectories()
    return (try await finishBootstrap(repoId: repoId, deviceId: deviceId), [])
  }

  private func finishBootstrap(repoId: String, deviceId: String) async throws -> MobileVaultBootstrapResult {
    let marker = fileSystem.vaultRoot.appendingPathComponent(".poutine/bootstrap.json")
    try await createInboxProjectIfNeeded()
    // Ensure the canonical .gitignore on EVERY launch (not only first init): a vault made
    // by an older build has a divergent .gitignore that conflicts on every sync. Rewriting
    // it to canonical here makes both devices converge; the next sync's commitLocalChanges
    // commits the change.
    try await ensureCanonicalGitignore()
    if FileManager.default.fileExists(atPath: marker.path) {
      let gitUnavailableMarker = fileSystem.vaultRoot.appendingPathComponent(".poutine/git-unavailable.json")
      return MobileVaultBootstrapResult(
        status: .ready,
        repoPath: fileSystem.vaultRoot,
        gitBackendAvailable: !FileManager.default.fileExists(atPath: gitUnavailableMarker.path)
      )
    }

    // FR67: settings/settings.yaml has one writer, the web layer's vault open (vaultIdentityService
    // stamps the canonical file); the native bootstrap writes none of its own.

    let deviceBranch = GitRefPolicy.mainBranch
    let gitBackendAvailable = try await initializeGitIfAvailable(deviceId: deviceId, deviceBranch: deviceBranch)

    try await writeBootstrapMarker(repoId: repoId, deviceId: deviceId, gitBackendAvailable: gitBackendAvailable)
    return MobileVaultBootstrapResult(
      status: gitBackendAvailable ? .created : .createdWithoutGit,
      repoPath: fileSystem.vaultRoot,
      gitBackendAvailable: gitBackendAvailable
    )
  }

  private func createRequiredDirectories() throws {
    // Vault encryption at rest v1: the vault root and every required directory
    // carry an explicit Data Protection class on iOS (no-op on macOS).
    // A first launch has no vault folder yet: it exists before its class is set.
    try FileManager.default.createDirectory(at: fileSystem.vaultRoot, withIntermediateDirectories: true, attributes: VaultFileProtection.creationAttributes)
    try VaultFileProtection.apply(to: fileSystem.vaultRoot)
    for directory in Self.requiredDirectories {
      let url = fileSystem.vaultRoot.appendingPathComponent(directory, isDirectory: true)
      try fileSystem.assertInsideVault(url)
      try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: VaultFileProtection.creationAttributes)
      try VaultFileProtection.apply(to: url)
    }
  }

  /// Rewrite `.gitignore` to the canonical content whenever it differs (or is missing), so
  /// every device converges to a byte-identical file. Replaces the old append-missing logic
  /// (which let iOS and desktop keep different files that conflicted on every sync).
  private func ensureCanonicalGitignore() async throws {
    let gitignoreURL = fileSystem.vaultRoot.appendingPathComponent(".gitignore")
    try fileSystem.assertInsideVault(gitignoreURL)
    let canonical = VaultGitignore.canonicalContent
    if let current = SurfacedMobileFailure.optional("mobile.mobile_vault_bootstrap.string", absentIfMissing: true, { try String(contentsOf: gitignoreURL, encoding: .utf8) }), current == canonical { return }
    _ = try await fileSystem.writeFileAtomically(Data(canonical.utf8), to: ".gitignore")
  }

  private func createInboxProjectIfNeeded() async throws {
    try await InboxProject.ensureExists(fileSystem: fileSystem)
  }

  private func initializeGitIfAvailable(deviceId: String, deviceBranch: String) async throws -> Bool {
    do {
      try await gitDriver.ensureRepository(at: fileSystem.vaultRoot, mainBranch: GitRefPolicy.mainBranch, deviceBranch: deviceBranch)
      try await gitDriver.stageAllVaultFiles(repoPath: fileSystem.vaultRoot, excluding: Self.gitExcludedPaths)
      _ = try await gitDriver.commit(
        repoPath: fileSystem.vaultRoot,
        message: poutineSaveCommitMessage(osName: "ios", user: deviceId),
        identity: poutineGitCommitIdentity(deviceId: deviceId, deviceName: ""),
        branch: deviceBranch
      )
      return true
    } catch LibGit2RepositoryError.backendUnavailable where allowsDegradedGitBootstrap {
      try await writeGitUnavailableMarker(deviceId: deviceId)
      return false
    }
  }

  private func writeBootstrapMarker(repoId: String, deviceId: String, gitBackendAvailable: Bool) async throws {
    let payload = """
    {
      "format": "poutine.mobileBootstrap.v1",
      "repoId": "\(repoId)",
      "deviceId": "\(deviceId)",
      "gitBackendAvailable": \(gitBackendAvailable)
    }
    """
    _ = try await fileSystem.writeFileAtomically(Data(payload.utf8), to: ".poutine/bootstrap.json")
  }

  private func writeGitUnavailableMarker(deviceId: String) async throws {
    let payload = """
    {
      "format": "poutine.mobileGitUnavailable.v1",
      "deviceId": "\(deviceId)",
      "reason": "libgit2 backend unavailable",
      "syncDisabled": true
    }
    """
    _ = try await fileSystem.writeFileAtomically(Data(payload.utf8), to: ".poutine/git-unavailable.json")
  }
}
