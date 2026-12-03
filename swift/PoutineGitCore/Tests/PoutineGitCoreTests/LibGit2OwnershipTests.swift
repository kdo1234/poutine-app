import Clibgit2
import Foundation
import PoutineSyncTestSupport
import PoutineChaosTestSupport
@testable import PoutineGitCore
import Testing

#if os(macOS)
/// libgit2 >= 1.4.3 refuses a repository whose folder another account owns (GIT_EOWNER, git's
/// "dubious ownership"). A vault the user chose there (a shared folder another account created, a
/// drive whose root another uid owns) must still open, through the driver's exact-path allowance,
/// while ownership validation stays on for every path the app did not open by name. The folder is
/// the root of a disk image owned by uid 0 and writable by everyone, mounted in a temp folder.
@Suite(.serialized) struct LibGit2OwnershipTests {
  private static var canMountImages: Bool { FileManager.default.isExecutableFile(atPath: "/usr/bin/hdiutil") }

  /// A mounted volume whose root folder uid 0 owns (mode 777), and its detach.
  private func otherOwnedFolder() throws -> (root: URL, mount: URL, detach: () -> Void) {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("eowner-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let image = root.appendingPathComponent("other.dmg")
    let mount = root.appendingPathComponent("mnt")
    let created = runTestProcess(["hdiutil", "create", "-size", "16m", "-fs", "HFS+", "-uid", "0", "-gid", "0", "-mode", "777",
                                  "-volname", "PoutineOtherOwner", "-quiet", image.path])
    try #require(created.status == 0, "hdiutil create: \(created.err)")
    let attached = runTestProcess(["hdiutil", "attach", "-nobrowse", "-owners", "on", "-mountpoint", mount.path, image.path])
    try #require(attached.status == 0, "hdiutil attach: \(attached.err)")
    return (root, mount, {
      _ = runTestProcess(["hdiutil", "detach", "-force", mount.path])
      try? FileManager.default.removeItem(at: root)
    })
  }

  private func rawOpen(_ path: URL) -> Int32 {
    LibGit2Runtime.initialize()
    var repo: OpaquePointer?
    let code = git_repository_open(&repo, path.path)
    git_repository_free(repo)
    return code
  }

  @Test(.enabled(if: canMountImages))
  func aVaultInAFolderAnotherAccountOwnsOpensThroughTheDriver() async throws {
    let (_, mount, detach) = try otherOwnedFolder()
    defer { detach() }
    let owner = try FileManager.default.attributesOfItem(atPath: mount.path)[.ownerAccountID] as? NSNumber
    #expect(owner?.intValue == 0)
    let initialized = runTestProcess(["git", "-C", mount.path, "init", "-q"])
    try #require(initialized.status == 0, "git init: \(initialized.err)")
    // Validation is on: the repository nobody opened by name is refused.
    #expect(rawOpen(mount) == GIT_EOWNER.rawValue)

    let driver = BundledLibGit2RepositoryDriver()
    try await driver.ensureRepository(at: mount, mainBranch: "main", deviceBranch: "main")
    try Data("task\n".utf8).write(to: mount.appendingPathComponent("note.md"))
    #expect(try await driver.hasWorkingTreeChanges(repoPath: mount))
    let commit = try await driver.commit(repoPath: mount, message: "first", identity: GitCommitIdentity(name: "Poutine", email: "poutine@local"), branch: "main")
    #expect(commit != nil)
  }

  /// The allowance folder goes when its process ends: at exit, and for a process killed before
  /// it could, at the next process's set-up. A live process's folder and other folders stay.
  @Test func allowanceFoldersOfEndedProcessesAreRemoved() throws {
    let temp = FileManager.default.temporaryDirectory.appendingPathComponent("allowance-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: temp) }
    let ended = Process()
    let endedProgram = testProgram("node", ["-e", ""])
    ended.executableURL = endedProgram.url
    ended.arguments = endedProgram.arguments
    try ended.run()
    ended.waitUntilExit()
    let names = ["poutine-libgit2-\(ended.processIdentifier)-A", "poutine-libgit2-\(getpid())-B", "poutine-libgit2-1-C", "poutine-libgit2-x-D", "other-\(ended.processIdentifier)"]
    for name in names { try FileManager.default.createDirectory(at: temp.appendingPathComponent(name), withIntermediateDirectories: true) }

    LibGit2Runtime.removeAllowanceFolders(ofEndedProcessesIn: temp)
    #expect(Set(try FileManager.default.contentsOfDirectory(atPath: temp.path)) == Set(names.dropFirst()))

    // Removal of a folder the test owns: other suites recreate the process-global one at any time.
    let owned = temp.appendingPathComponent("poutine-libgit2-\(getpid())-owned", isDirectory: true)
    try FileManager.default.createDirectory(at: owned, withIntermediateDirectories: true)
    try Data("[safe]\n".utf8).write(to: owned.appendingPathComponent("config"))
    LibGit2Runtime.removeAllowanceFolder(owned)
    #expect(!FileManager.default.fileExists(atPath: owned.path))
  }
}
#endif
