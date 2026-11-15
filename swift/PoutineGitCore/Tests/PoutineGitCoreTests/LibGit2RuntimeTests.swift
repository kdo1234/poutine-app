import Clibgit2
import Foundation
import Testing
@testable import PoutineGitCore

/// SEC-6: libgit2 never reads the user's or the machine's git config (system, XDG,
/// global, ProgramData) — only a repository's own — and the vault never commits a
/// `.gitattributes` (libgit2 checkout would honour it; the hardened git CLI ignores it).
@Suite struct LibGit2RuntimeTests {
  @Test func everyConfigSearchPathIsClearedButTheOwnershipAllowance() throws {
    for level in [GIT_CONFIG_LEVEL_SYSTEM, GIT_CONFIG_LEVEL_XDG, GIT_CONFIG_LEVEL_GLOBAL] {
      #expect(LibGit2Runtime.configSearchPath(level: level) == "", "level \(level.rawValue)")
    }
    // The ProgramData level is this process's own allowance folder, whose one file lists only the
    // exact repository paths Poutine opened as safe.directory.
    let allowance = try #require(LibGit2Runtime.configSearchPath(level: GIT_CONFIG_LEVEL_PROGRAMDATA))
    #expect(allowance.contains("poutine-libgit2-\(ProcessInfo.processInfo.processIdentifier)-"))
    let repo = FileManager.default.temporaryDirectory.appendingPathComponent("allowance-\(UUID().uuidString)")
    try LibGit2Runtime.allowOwnership(of: repo)
    let text = try String(contentsOf: URL(fileURLWithPath: allowance).appendingPathComponent("config"), encoding: .utf8)
    let lines = text.split(separator: "\n").map(String.init)
    #expect(lines.first == "[safe]")
    #expect(lines.dropFirst().allSatisfy { $0.hasPrefix("\tdirectory = \"") && $0.hasSuffix("\"") })
    #expect(LibGit2Runtime.ownershipAllowance.contains(repo.standardizedFileURL.path))
  }

  @Test func theDefaultConfigHasNoUserOrSystemLevel() throws {
    LibGit2Runtime.initialize()
    var config: OpaquePointer?
    #expect(git_config_open_default(&config) == 0)
    defer { git_config_free(config) }
    var entry: UnsafeMutablePointer<git_config_entry>?
    // With every search path cleared there is no file to read a user.name from.
    #expect(git_config_get_entry(&entry, config, "user.name") == GIT_ENOTFOUND.rawValue)
    git_config_entry_free(entry)
  }

  @Test func gitattributesIsNeverCommittedOrSynced() {
    #expect(PoutineGitExclusions.defaultExcludedPaths.contains("**/.gitattributes"))
    #expect(VaultGitignore.canonicalLines.contains { $0.contains("[Gg][Ii][Tt][Aa][Tt][Tt][Rr][Ii][Bb][Uu][Tt][Ee][Ss]") })
    #expect(!VaultGitignore.canonicalLines.contains(".gitattributes"))
  }
}
