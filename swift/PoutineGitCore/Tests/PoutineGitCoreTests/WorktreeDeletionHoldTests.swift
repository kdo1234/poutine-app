import Foundation
import PoutineSyncTestSupport
import Synchronization
@testable import PoutineGitCore
import PoutineSyncCore
import Testing

/// SD2 (STORE-12): the shared cloud-folder cases (shared/contracts/cloud-vault-folders/cases.json,
/// the desktop guard reads them too) and the commit's deletion hold on iOS and the LAN helper.
struct WorktreeDeletionHoldTests {
  struct Vector: Decodable {
    struct Folder: Decodable { var root: String; var icloudHomeFolders: [String]?; var provider: String? }
    struct Placeholder: Decodable { var path: String; var placeholder: String }
    struct Question: Decodable { var provider: String; var paths: [String]; var message: String; var detail: String }
    struct SharedFolder: Decodable { var root: String; var appHome: String; var provider: String? }
    var folders: [Folder]
    var placeholders: [Placeholder]
    var questions: [Question]
    var sharedFolders: [SharedFolder]
  }

  static func vector() throws -> Vector {
    // PoutineGitCoreTests → Tests → PoutineGitCore → swift → <repo root>.
    let repoRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent()
    return try JSONDecoder().decode(Vector.self, from: Data(contentsOf: repoRoot.appendingPathComponent("shared/contracts/cloud-vault-folders/cases.json")))
  }

  @Test func namesTheCloudProviderOfEverySharedCase() throws {
    let home = URL(fileURLWithPath: "/Users/example", isDirectory: true)
    let vector = try Self.vector()
    for folder in vector.folders {
      let root = folder.root.hasPrefix("/") ? URL(fileURLWithPath: folder.root) : home.appendingPathComponent(folder.root)
      #expect(CloudVaultFolders.provider(root: root, home: home, icloudHomeFolders: folder.icloudHomeFolders ?? []) == folder.provider, "\(folder.root)")
    }
    for placeholder in vector.placeholders {
      #expect(CloudVaultFolders.icloudPlaceholderPath(placeholder.path) == placeholder.placeholder)
    }
  }

  /// iOS: a vault outside the app's container is in a folder other apps change; the question
  /// about its missing files is the desktop's.
  @Test func namesTheSharedFolderOfEveryIOSVaultAndAsksTheDesktopsQuestion() throws {
    let vector = try Self.vector()
    for folder in vector.sharedFolders {
      let provider = CloudVaultFolders.sharedFolderProvider(root: URL(fileURLWithPath: folder.root), appHome: URL(fileURLWithPath: folder.appHome))
      #expect(provider == folder.provider, "\(folder.root)")
    }
    for question in vector.questions {
      let asked = CloudDeletionQuestion(root: "/vault", provider: question.provider, paths: question.paths)
      #expect(asked.message == question.message)
      #expect(asked.detail == question.detail)
    }
  }

  @Test func findsTheHomeFoldersICloudDriveSyncs() {
    let home = URL(fileURLWithPath: "/Users/example", isDirectory: true)
    let drive = "/Users/example/Library/Mobile Documents/com~apple~CloudDocs"
    func links(_ resolved: [String: String]) -> (URL) -> String? { { url in resolved[url.path] } }
    #expect(CloudVaultFolders.icloudSyncedHomeFolders(home: home, resolve: links([:])).isEmpty)
    #expect(CloudVaultFolders.icloudSyncedHomeFolders(home: home, resolve: links([
      drive: drive, "\(drive)/Documents": "/Users/example/Documents", "/Users/example/Documents": "/Users/example/Documents",
      "/Users/example/Desktop": "/Users/example/Desktop",
    ])) == ["Documents"])
    #expect(CloudVaultFolders.icloudSyncedHomeFolders(home: home, resolve: links([
      drive: drive, "/Users/example/Desktop": "\(drive)/Desktop",
    ])) == ["Desktop"])
  }

  /// A commit leaves an evicted file's deletion out (iOS and the helper alike) and commits a
  /// real deletion; the helper leaves every deletion of a cloud vault to the desktop app.
  @Test(arguments: [false, true])
  func aLocalCommitLeavesTheCloudsDeletionsOut(helper: Bool) async throws {
    let (home, root, driver, repo) = try await cloudVault(helper ? { .cloudVaultDeletions(home: $0) } : { _ in .evictedFiles })
    defer { try? FileManager.default.removeItem(at: home) }
    let task = root.appendingPathComponent("task", isDirectory: true)
    for name in ["task_evicted", "task_removed", "task_kept"] {
      try Data("name = \"\(name)\"\n".utf8).write(to: task.appendingPathComponent("\(name).toml"))
    }
    try await repo.commitLocalChanges(deviceId: "dev-1")

    try FileManager.default.removeItem(at: task.appendingPathComponent("task_evicted.toml"))
    try Data().write(to: task.appendingPathComponent(".task_evicted.toml.icloud"))
    try FileManager.default.removeItem(at: task.appendingPathComponent("task_removed.toml"))
    try Data("name = \"edited\"\n".utf8).write(to: task.appendingPathComponent("task_kept.toml"))
    #expect(try await driver.worktreeDeletedPaths(repoPath: root) == ["task/task_evicted.toml", "task/task_removed.toml"])
    try await repo.commitLocalChanges(deviceId: "dev-1")

    let committed = try gitOutput(["ls-tree", "-r", "--name-only", "HEAD"], in: root).split(separator: "\n").map(String.init)
    #expect(committed.contains("task/task_evicted.toml"))
    #expect(committed.contains("task/task_removed.toml") == helper)
    #expect(try gitOutput(["show", "HEAD:task/task_kept.toml"], in: root) == "name = \"edited\"\n")
  }

  final class Calls: Sendable {
    private let value = Mutex(0)
    var count: Int { value.withLock { $0 } }
    func add() { value.withLock { $0 += 1 } }
  }

  /// iOS, a vault in a shared folder (STORE-12): the app's own deletion commits; any other
  /// missing file waits for the user's answer, asked once per set, and "Keep in History" is
  /// remembered across launches; "Save as Deleted" lets the next commit record it; an evicted
  /// file is never asked about. Before S10 every non-evicted missing file was committed deleted.
  @Test func aSharedFolderVaultAsksBeforeItSavesADeletionTheAppDidNotMake() async throws {
    let base = FileManager.default.temporaryDirectory.appendingPathComponent("shared-folder-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: base) }
    let root = base.appendingPathComponent("Vault", isDirectory: true)
    let task = root.appendingPathComponent("task", isDirectory: true)
    try FileManager.default.createDirectory(at: task, withIntermediateDirectories: true)
    let driver = BundledLibGit2RepositoryDriver()
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    let asked = Calls()
    func launch(kept: String) -> (CloudDeletionQuestions, LibGit2VaultRepository) {
      let questions = CloudDeletionQuestions(
        root: root, provider: "Files", kept: KeptCloudDeletionsFile(url: base.appendingPathComponent(kept)),
        appMade: { ["task/task_app.toml"] }, onPending: { asked.add() }
      )
      return (questions, LibGit2VaultRepository(repoPath: root, repoId: "vault", deviceId: "dev-1", driver: driver, deletionHold: .sharedFolder(questions)))
    }
    func committed() throws -> [String] {
      // (iCloud's `.name.icloud` placeholder is committed too; only the objects matter here)
      try gitOutput(["ls-tree", "-r", "--name-only", "HEAD", "task"], in: root).split(separator: "\n").map(String.init).filter { !$0.hasSuffix(".icloud") }
    }
    var (questions, repo) = launch(kept: "kept.json")
    for name in ["task_app", "task_gone", "task_evicted"] {
      try Data("name = \"\(name)\"\n".utf8).write(to: task.appendingPathComponent("\(name).toml"))
    }
    try await repo.commitLocalChanges(deviceId: "dev-1")
    for name in ["task_app", "task_gone", "task_evicted"] { try FileManager.default.removeItem(at: task.appendingPathComponent("\(name).toml")) }
    try Data().write(to: task.appendingPathComponent(".task_evicted.toml.icloud"))

    try await repo.commitLocalChanges(deviceId: "dev-1")
    #expect(try committed() == ["task/task_evicted.toml", "task/task_gone.toml"])
    #expect(asked.count == 1)
    // No window could ask: a later commit asks again.
    #expect(await questions.askPending { _ in nil } == nil)
    try await repo.commitLocalChanges(deviceId: "dev-1")
    #expect(asked.count == 2)
    var question: CloudDeletionQuestion?
    #expect(await questions.askPending { asking in question = asking; return false } == false)
    #expect(question?.paths == ["task/task_gone.toml"])
    #expect(question?.message == "1 file is missing from this vault in Files.")
    try await repo.commitLocalChanges(deviceId: "dev-1")
    #expect(asked.count == 2)
    #expect(await questions.askPending { _ in true } == nil)

    // A relaunch remembers "Keep in History"; a new answer of "Save as Deleted" commits it.
    (questions, repo) = launch(kept: "kept.json")
    try await repo.commitLocalChanges(deviceId: "dev-1")
    #expect(asked.count == 2)
    (questions, repo) = launch(kept: "other-kept.json")
    try await repo.commitLocalChanges(deviceId: "dev-1")
    #expect(asked.count == 3)
    #expect(await questions.askPending { _ in true } == true)
    try await repo.commitLocalChanges(deviceId: "dev-1")
    #expect(try committed() == ["task/task_evicted.toml"])

    // S16: a kept file that comes back is forgotten by the next commit, even of a clean tree,
    // so it is asked about again when it goes missing again.
    let comeBack = task.appendingPathComponent("task_back.toml")
    try Data("name = \"back\"\n".utf8).write(to: comeBack)
    try await repo.commitLocalChanges(deviceId: "dev-1")
    try FileManager.default.removeItem(at: comeBack)
    try await repo.commitLocalChanges(deviceId: "dev-1")
    #expect(asked.count == 4)
    #expect(await questions.askPending { _ in false } == false)
    try Data("name = \"back\"\n".utf8).write(to: comeBack)
    try await repo.commitLocalChanges(deviceId: "dev-1")
    try FileManager.default.removeItem(at: comeBack)
    try await repo.commitLocalChanges(deviceId: "dev-1")
    #expect(asked.count == 5)
  }

  /// A held deletion is not a local change a sync must wait for: a peer's edit of that file
  /// merges, and the file comes back with it (the edit wins over a deletion nobody confirmed).
  /// It stopped every sync with localChangesDuringSync until the desktop app asked (S10).
  @Test(arguments: [false, true])
  func aPeersEditOfAHeldDeletionMergesAndBringsTheFileBack(helper: Bool) async throws {
    let (home, root, driver, repo) = try await cloudVault(helper ? { .cloudVaultDeletions(home: $0) } : { _ in .evictedFiles })
    defer { try? FileManager.default.removeItem(at: home) }
    let peer = home.appendingPathComponent("peer", isDirectory: true)
    let bundles = home.appendingPathComponent("bundles", isDirectory: true)
    for folder in [peer, bundles] { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
    try await driver.ensureRepository(at: peer, mainBranch: "main", deviceBranch: "main")
    let file = "task/task_shared.toml"
    try Data("name = \"shared\"\n".utf8).write(to: root.appendingPathComponent(file))
    try await repo.commitLocalChanges(deviceId: "dev-1")
    let first = try #require(try await driver.refs(repoPath: root, names: ["main"])["main"])
    let toPeer = bundles.appendingPathComponent("to-peer.bundle")
    try await driver.createBundle(repoPath: root, baseCommit: nil, headCommit: first, branch: "main", destination: toPeer)
    let atPeer = try await driver.importBundle(toPeer, repoPath: peer, remoteDeviceId: "dev-1", branch: "main")
    _ = try await driver.merge(repoPath: peer, branch: atPeer.branch, into: "main", conflictResolver: DefaultPoutineGitConflictResolver(), excluding: PoutineGitExclusions.defaultExcludedPaths)

    // The cloud takes the local copy (evicted on iOS; on the helper, any missing file is held)...
    try FileManager.default.removeItem(at: root.appendingPathComponent(file))
    if !helper { try Data().write(to: root.appendingPathComponent("task/.task_shared.toml.icloud")) }
    try await repo.commitLocalChanges(deviceId: "dev-1")
    // ...while the peer edits it.
    try Data("name = \"edited on the peer\"\n".utf8).write(to: peer.appendingPathComponent(file))
    try await driver.stageAllVaultFiles(repoPath: peer, excluding: PoutineGitExclusions.defaultExcludedPaths)
    let edit = try #require(try await driver.commit(repoPath: peer, message: "edit", identity: GitCommitIdentity(name: "Peer", email: "peer@poutine.app"), branch: "main"))
    let fromPeer = bundles.appendingPathComponent("from-peer.bundle")
    try await driver.createBundle(repoPath: peer, baseCommit: first, headCommit: edit, branch: "main", destination: fromPeer)
    let imported = try await driver.importBundle(fromPeer, repoPath: root, remoteDeviceId: "dev-2", branch: "main")

    #expect(try await repo.mergeImportedDeviceBranch(imported.branch, from: PairedDevice(id: "dev-2", name: "Peer")).isEmpty)
    #expect(try String(contentsOf: root.appendingPathComponent(file), encoding: .utf8) == "name = \"edited on the peer\"\n")
    #expect(try gitOutput(["show", "HEAD:\(file)"], in: root) == "name = \"edited on the peer\"\n")
    #expect(try await driver.worktreeDeletedPaths(repoPath: root).isEmpty)
  }

  /// A vault with a `task/` folder in a Dropbox folder under a temporary home, committed through
  /// a repository whose hold `hold` makes from that home.
  private func cloudVault(_ hold: (URL) -> WorktreeDeletionHold) async throws -> (home: URL, root: URL, driver: BundledLibGit2RepositoryDriver, repo: LibGit2VaultRepository) {
    let home = FileManager.default.temporaryDirectory.appendingPathComponent("deletion-hold-\(UUID().uuidString)", isDirectory: true)
    let root = home.appendingPathComponent("Library/CloudStorage/Dropbox/Vault", isDirectory: true)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("task", isDirectory: true), withIntermediateDirectories: true)
    let driver = BundledLibGit2RepositoryDriver()
    let repo = LibGit2VaultRepository(repoPath: root, repoId: "vault", deviceId: "dev-1", driver: driver, deletionHold: hold(home))
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return (home, root, driver, repo)
  }

  private func gitOutput(_ args: [String], in directory: URL) throws -> String {
    let process = Process()
    let processProgram = testProgram("git", ["-C", directory.path] + args)
    process.executableURL = processProgram.url
    process.arguments = processProgram.arguments
    let out = Pipe()
    process.standardOutput = out
    try process.run()
    process.waitUntilExit()
    return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
  }
}
