import Foundation
import Clibgit2.sys.errors
import PoutineSyncCore
import PoutineFileProtection

/// Remote Sync: a vault's git remote (GitLab, GitHub, Gitea, or a bare repository on a local
/// path) holds one shared `main`, pushed and fetched with standard git (docs/shared-vaults-design.md).
/// Whoever the server lets push may change the vault: the server's access is the trust, so there
/// are no per-device branches and no signatures. Every device fetches `main`, merges it through the
/// EXISTING passive import (see `RemoteRelaySyncService`) and pushes `main` back, never with force
/// except for "Erase a note from remote history" on an unprotected `main`.
///
/// One remote maps to exactly one vault: the `vaultId` in the remote `main`'s
/// `settings/settings.yaml` must be this vault's, and a remote with refs but no such `main` is
/// refused.
public enum RemoteSyncRefPolicy {
  /// The remote's shared branch.
  public static let mainRef = "refs/heads/main"
  /// The peer id the remote's `main` is imported under (tracking ref `refs/remotes/origin/main`).
  public static let remotePeerId = "origin"
  /// "Erase a note from remote history": an annotated tag on the rewritten head per erase, named by
  /// that head, whose message says which note went and which head it replaced.
  public static let erasePrefix = "refs/poutine/erase/"
  /// The scratch repository's refs: the fetched `main`, the fetched erase tags, the head pushed.
  static let fetchedMainRef = "refs/poutine/fetched/main"
  static let fetchedErasePrefix = "refs/poutine/fetched-erase/"
  static let stagedHeadRef = "refs/poutine/push/head"
  static let stagedErasePrefix = "refs/poutine/push/erase/"
  /// A remote on a path: where one push's objects land before `main` moves, deleted after
  /// (RemoteGitRelayTransport.moveMain).
  static let incomingPrefix = "refs/poutine/incoming/"

  /// The tag of the `ordinal`th erase (0 first) that ended at `newHead`: one rewrite that held
  /// several earlier erases moves them all to the same head, so the head alone doesn't name a tag.
  public static func eraseRef(newHead: String, ordinal: Int = 0) -> String { erasePrefix + newHead + (ordinal == 0 ? "" : "-\(ordinal)") }

  /// Each erasure with the name its tag takes on the remote, in the order given.
  static func eraseRefs(_ erasures: [RemoteHistoryErasure]) -> [(ref: String, erasure: RemoteHistoryErasure)] {
    var seen: [String: Int] = [:]
    return erasures.map { erasure in
      let ordinal = seen[erasure.newHead, default: 0]
      seen[erasure.newHead] = ordinal + 1
      return (eraseRef(newHead: erasure.newHead, ordinal: ordinal), erasure)
    }
  }
}

/// One "Erase a note from remote history" another device pushed: `notePath` went from every commit
/// of `oldHead`'s history, which became `newHead`.
public struct RemoteHistoryErasure: Codable, Equatable, Sendable {
  public var notePath: String
  public var oldHead: String
  public var newHead: String

  public init(notePath: String, oldHead: String, newHead: String) {
    self.notePath = notePath
    self.oldHead = oldHead
    self.newHead = newHead
  }

  static let format = "poutine.erase.v1"

  var message: String { "\(Self.format)\nnote: \(notePath)\nold: \(oldHead)\nnew: \(newHead)\n" }

  static func parse(_ text: String) -> RemoteHistoryErasure? {
    var fields: [String: String] = [:]
    let lines = text.split(whereSeparator: \.isNewline).map(String.init)
    guard lines.first == format else { return nil }
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":") else { continue }
      fields[String(line[..<colon])] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
    }
    guard let note = fields["note"], let old = fields["old"], let new = fields["new"],
          [old, new].allSatisfy({ $0.count == 40 && $0.allSatisfy(\.isHexDigit) }) else { return nil }
    return RemoteHistoryErasure(notePath: note, oldHead: old, newHead: new)
  }
}

/// The remote's `main` as one fetch saw it, in the round's scratch repository.
public struct RemoteFetchedMain: Equatable, Sendable {
  public var headCommit: String
  public var erasures: [RemoteHistoryErasure]

  public init(headCommit: String, erasures: [RemoteHistoryErasure] = []) {
    self.headCommit = headCommit
    self.erasures = erasures
  }
}

/// What a push of `main` did.
public enum RemoteMainPushOutcome: Equatable, Sendable {
  case pushed(head: String)
  /// The remote's `main` moved since this round fetched it (someone else pushed): fetch, merge
  /// and push again.
  case behind
}

public struct RemoteGitCredentials: Equatable, Sendable {
  public var username: String
  public var token: String

  public init(username: String = "", token: String) {
    self.username = username
    self.token = token
  }

  /// The username/password pair handed to libgit2's userpass credential.
  /// GitHub accepts any non-empty username with a PAT; `x-access-token` is the
  /// conventional placeholder when the caller doesn't supply one.
  public func userpassPair() -> (username: String, password: String) {
    let name = username.trimmingCharacters(in: .whitespaces)
    return (name.isEmpty ? "x-access-token" : name, token)
  }
}

public enum RemoteGitRelayError: Error, Equatable, LocalizedError {
  /// The remote is already bound to a DIFFERENT vault. Refused: one remote maps
  /// to exactly one vault.
  case wrongVault(remoteVaultId: String, localVaultId: String)
  /// The remote has refs but no `main` with a Poutine vault id: it is not a vault's remote, and
  /// pushing to it could clobber an unrelated repository.
  case notAPoutineRelay
  /// The local vault has no stamped vaultId (settings/settings.yaml), so a
  /// remote cannot be bound to it.
  case vaultNotStamped
  case authenticationFailed(String)
  /// The remote accepted the connection but declined one or more ref updates
  /// (branch protection, a pre-receive hook, a read-only mirror). libgit2
  /// reports these per ref while `git_remote_push` itself returns 0.
  case pushRejected(String)
  /// PV6: a github.com remote that GitHub doesn't confirm is private. Nothing is pushed.
  case remoteNotPrivate(String)
  case operationFailed(String)

  public var errorDescription: String? {
    switch self {
    case let .wrongVault(remote, local):
      return "This remote already syncs a different vault (\(remote)); this vault is \(local). Use one remote per vault."
    case .notAPoutineRelay:
      return "The remote repository is not empty and its main branch holds no Poutine vault. Use an empty repository (or the vault's existing remote)."
    case .vaultNotStamped:
      return "This vault has no vault id yet (settings/settings.yaml). Open the vault once on this device, then retry."
    case .authenticationFailed(let message):
      return "Remote authentication failed: \(message)"
    case .pushRejected(let message):
      return "The remote rejected the push: \(message)"
    case .remoteNotPrivate(let message), .operationFailed(let message):
      return message
    }
  }
}

/// Outcome of the connect-time identity check against the remote.
public enum RemoteVaultStatus: Equatable, Sendable {
  /// The remote has no refs at all — the first push initializes it.
  case empty
  /// The remote's `main` holds this vault.
  case matched
}

/// Box passed through libgit2's C callback payload pointer. Also collects
/// per-ref push rejections reported through `push_update_reference`.
private final class RemoteCredentialBox {
  let credentials: RemoteGitCredentials?
  var pushRejections: [(ref: String, status: String)] = []
  /// How often libgit2 asked for credentials on this connection. It re-asks
  /// only when the server rejected what it was given (and would otherwise
  /// replay the same bad token up to its internal limit, then report a generic
  /// "too many authentication replays"), so the handouts are capped.
  var credentialRequests = 0
  static let maxCredentialRequests = 2
  init(_ credentials: RemoteGitCredentials?) { self.credentials = credentials }
}

/// C push-update callback: libgit2 calls it once per pushed ref; a non-nil
/// `status` is the server's rejection reason for that ref.
private func remotePushUpdateReferenceCallback(
  refname: UnsafePointer<CChar>?,
  status: UnsafePointer<CChar>?,
  payload: UnsafeMutableRawPointer?
) -> Int32 {
  guard let payload, let status else { return 0 }
  let box = Unmanaged<RemoteCredentialBox>.fromOpaque(payload).takeUnretainedValue()
  box.pushRejections.append((ref: refname.map { String(cString: $0) } ?? "?", status: String(cString: status)))
  return 0
}

/// C credential callback: hands libgit2 a userpass-plaintext credential built
/// from the boxed `RemoteGitCredentials` (HTTPS + token), or PASSTHROUGH when
/// none were supplied (local-path remotes never ask).
private func remoteCredentialCallback(
  out: UnsafeMutablePointer<UnsafeMutablePointer<git_credential>?>?,
  _: UnsafePointer<CChar>?,
  usernameFromUrl: UnsafePointer<CChar>?,
  _: UInt32,
  payload: UnsafeMutableRawPointer?
) -> Int32 {
  guard let payload else { return GIT_PASSTHROUGH.rawValue }
  let box = Unmanaged<RemoteCredentialBox>.fromOpaque(payload).takeUnretainedValue()
  guard let credentials = box.credentials else { return GIT_PASSTHROUGH.rawValue }
  box.credentialRequests += 1
  if box.credentialRequests > RemoteCredentialBox.maxCredentialRequests {
    // The server keeps rejecting this token: fail now as an AUTH error
    // (surfaced as `authenticationFailed`) instead of replaying it.
    git_error_set_str(Int32(GIT_ERROR_NET.rawValue), "the remote rejected the credentials")
    return GIT_EAUTH.rawValue
  }
  var pair = credentials.userpassPair()
  if let usernameFromUrl, pair.username == "x-access-token" {
    // A username embedded in the URL (https://user@host/...) wins over the placeholder.
    pair.username = String(cString: usernameFromUrl)
  }
  return git_credential_userpass_plaintext_new(out, pair.username, pair.password)
}

/// libgit2-backed transport for the remote relay: connect/verify, push the
/// local device branch, fetch peer device branches. Pure transport — importing
/// and merging fetched branches is `RemoteRelaySyncService`'s job so the
/// existing passive-import machinery stays the single merge path.
public actor RemoteGitRelayTransport {
  public init() {
    LibGit2Runtime.initialize()
  }

  /// Create a bare repository suitable as a self-hosted relay (also the test
  /// vehicle: a local bare path stands in for GitHub in every integration test).
  public static func createLocalBareRepository(at url: URL) throws {
    LibGit2Runtime.initialize()
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    var repo: OpaquePointer?
    try checkRemote(git_repository_init(&repo, url.path, 1), "Unable to initialize the bare repository for Remote Sync.")
    git_repository_free(repo)
  }

  /// Connect and classify the remote against `localVaultId`: `.empty` (no refs, the first push
  /// creates `main`) or `.matched` (its `main` holds this vault), or throws `.wrongVault` /
  /// `.notAPoutineRelay`. Fetches `main` into a scratch repository to read its vault id.
  public func verifyRemote(repoPath: URL, remoteUrl: String, localVaultId: String, credentials: RemoteGitCredentials?) async throws -> RemoteVaultStatus {
    let staging = FileManager.default.temporaryDirectory
      .appendingPathComponent("poutine-remote-verify-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: staging) } // best-effort: a temp file the next sweep removes
    let fetched = try await fetchMain(stagingRepoPath: staging, vaultRepoPath: repoPath, haves: [], remoteUrl: remoteUrl, localVaultId: localVaultId, credentials: credentials)
    return fetched == nil ? .empty : .matched
  }

  /// Fetch the remote's `main` (and its erase tags) into `stagingRepoPath`, a scratch bare
  /// repository made here that borrows the vault's objects (`objects/info/alternates`) and offers
  /// `haves` (commits the vault has) so only new objects are downloaded. The vault's `.git` is only
  /// read: the network fetch runs without the repo write lock, and the fetched objects reach the
  /// vault through the passive import, under it (SYNC-3). Returns nil for an empty remote. Throws
  /// `.notAPoutineRelay` for a remote with refs but no Poutine `main`, `.wrongVault` for another
  /// vault's.
  public func fetchMain(
    stagingRepoPath: URL,
    vaultRepoPath: URL,
    haves: [String],
    remoteUrl: String,
    localVaultId: String,
    credentials: RemoteGitCredentials?
  ) async throws -> RemoteFetchedMain? {
    try Self.makeStagingRepository(at: stagingRepoPath, borrowingObjectsOf: vaultRepoPath, haves: haves)
    let advertised = try withConnectedRemote(repoPath: stagingRepoPath, remoteUrl: remoteUrl, direction: GIT_DIRECTION_FETCH, credentials: credentials) { (remote: OpaquePointer, link: RemoteLink) -> String? in
      let refs = try Self.advertisedRefs(remote)
      guard let main = refs[RemoteSyncRefPolicy.mainRef] else {
        if refs.isEmpty { return nil }
        throw RemoteGitRelayError.notAPoutineRelay
      }
      var fetchOptions = git_fetch_options()
      try checkRemote(git_fetch_options_init(&fetchOptions, UInt32(GIT_FETCH_OPTIONS_VERSION)), "Unable to initialize fetch options.")
      fetchOptions.callbacks = link.callbacks
      fetchOptions.proxy_opts = link.proxy
      let refspecs = [
        "+\(RemoteSyncRefPolicy.mainRef):\(RemoteSyncRefPolicy.fetchedMainRef)",
        "+\(RemoteSyncRefPolicy.erasePrefix)*:\(RemoteSyncRefPolicy.fetchedErasePrefix)*",
      ]
      try withGitStrarray(refspecs) { strarray in
        var refspecArray = strarray
        try checkRemote(git_remote_fetch(remote, &refspecArray, &fetchOptions, "poutine remote sync fetch"), "Unable to fetch main from the remote.")
      }
      return main
    }
    guard let advertised else { return nil }
    let staged = try openRepo(stagingRepoPath)
    defer { git_repository_free(staged) }
    var headOid = git_oid()
    let head = git_reference_name_to_id(&headOid, staged, RemoteSyncRefPolicy.fetchedMainRef) == 0 ? oidHex(headOid) : advertised
    guard let settings = Self.blobText(in: staged, commit: head, path: VaultIdentity.settingsRelativePath),
          let remoteVaultId = VaultIdentity.parseVaultId(fromYaml: settings), !remoteVaultId.isEmpty else {
      throw RemoteGitRelayError.notAPoutineRelay
    }
    guard remoteVaultId == localVaultId else {
      throw RemoteGitRelayError.wrongVault(remoteVaultId: remoteVaultId, localVaultId: localVaultId)
    }
    return RemoteFetchedMain(headCommit: head, erasures: Self.fetchedErasures(in: staged))
  }

  /// Open shared vault: clone the remote's `main` into `target` (which must not exist yet),
  /// with the credentials, as an ordinary repository on `main` whose `refs/remotes/origin/main`
  /// is the tracking ref every later round uses. Returns the cloned head. A remote without a
  /// `main` throws `.notAPoutineRelay`; the folder is removed again on any failure.
  public func cloneMain(into target: URL, remoteUrl: String, credentials: RemoteGitCredentials?) async throws -> String {
    let box = RemoteCredentialBox(credentials)
    let unmanaged = Unmanaged.passRetained(box)
    defer { unmanaged.release() }
    var options = git_clone_options()
    try checkRemote(git_clone_options_init(&options, UInt32(GIT_CLONE_OPTIONS_VERSION)), "Unable to initialize clone options.")
    options.fetch_opts.callbacks.credentials = remoteCredentialCallback
    options.fetch_opts.callbacks.payload = unmanaged.toOpaque()
    var repo: OpaquePointer?
    let code: Int32 = "main".withCString { branch in
      options.checkout_branch = branch
      return git_clone(&repo, remoteUrl, target.path, &options)
    }
    guard code == 0, let repo else {
      let detail = lastGitErrorMessage() ?? "error \(code)"
      try? FileManager.default.removeItem(at: target) // best-effort: a partial fetch is removed and the thrown error is the result
      if Self.isAuthenticationFailure(code, detail: detail) { throw RemoteGitRelayError.authenticationFailed(credentials != nil ? "the token was rejected (\(detail))." : "the remote requires a token (\(detail)).") }
      if detail.contains("main") || code == GIT_ENOTFOUND.rawValue { throw RemoteGitRelayError.notAPoutineRelay }
      throw RemoteGitRelayError.operationFailed("Unable to clone \(redactRemoteUrl(remoteUrl)): \(detail)")
    }
    defer { git_repository_free(repo) }
    var head = git_oid()
    guard git_reference_name_to_id(&head, repo, RemoteSyncRefPolicy.mainRef) == 0 else {
      try? FileManager.default.removeItem(at: target) // best-effort: a partial fetch is removed and the thrown error is the result
      throw RemoteGitRelayError.notAPoutineRelay
    }
    return oidHex(head)
  }

  /// Push the vault's local `main` to the remote's `main` from `stagingRepoPath` (a scratch
  /// repository that borrows the vault's objects: the round's fetch repository, so the remote head
  /// it fetched is known). Without `force` a remote `main` that moved since that fetch answers
  /// `.behind`; libgit2 checks it before sending, and the server checks it again. `erasure` also
  /// pushes one erase tag per `erasures` entry (only with `force`, for "Erase a note from remote
  /// history"): the new erase and every earlier one, each at the head this rewrite moved it to, and
  /// every other erase tag the remote holds is deleted (its head still holds the notes erased
  /// since, and no peer could count it in the history it fetches). Ref updates
  /// the server declines for another reason (a protected branch, a pre-receive hook) throw
  /// `.pushRejected`.
  public func pushMain(
    stagingRepoPath: URL,
    vaultRepoPath: URL,
    remoteUrl: String,
    credentials: RemoteGitCredentials?,
    force: Bool = false,
    erasures: [RemoteHistoryErasure] = []
  ) async throws -> RemoteMainPushOutcome {
    let head = try readHead(repoPath: vaultRepoPath, branch: GitRefPolicy.mainBranch)
    if !FileManager.default.fileExists(atPath: stagingRepoPath.appendingPathComponent("objects/info/alternates").path) {
      try Self.makeStagingRepository(at: stagingRepoPath, borrowingObjectsOf: vaultRepoPath, haves: [])
    }
    try stage(head: head, erasures: erasures, in: stagingRepoPath)
    // A remote on a path: libgit2's local transport writes the ref with force once its own
    // fast-forward check passed, so two pushes racing from the same fetched head would both
    // land and the second would drop the first's commits. The objects go to a scratch ref and
    // `main` moves here only if it still is the head this round fetched.
    let localRemote = force ? nil : Self.localRepositoryPath(remoteUrl)
    let incomingRef = "\(RemoteSyncRefPolicy.incomingPrefix)\(UUID().uuidString.lowercased())"
    let expectedMain = localRemote == nil ? nil : try readRef(repoPath: stagingRepoPath, name: RemoteSyncRefPolicy.fetchedMainRef)
    return try withConnectedRemote(repoPath: stagingRepoPath, remoteUrl: remoteUrl, direction: GIT_DIRECTION_PUSH, credentials: credentials) { remote, link, box in
      var refspecs = ["\(force ? "+" : "")\(RemoteSyncRefPolicy.stagedHeadRef):\(localRemote == nil ? RemoteSyncRefPolicy.mainRef : incomingRef)"]
      if !erasures.isEmpty {
        let named = RemoteSyncRefPolicy.eraseRefs(erasures)
        let kept = Set(named.map(\.ref))
        for (ref, _) in named {
          refspecs.append("+\(RemoteSyncRefPolicy.stagedErasePrefix)\(ref.dropFirst(RemoteSyncRefPolicy.erasePrefix.count)):\(ref)")
        }
        for name in try Self.advertisedRefs(remote).keys.sorted() where name.hasPrefix(RemoteSyncRefPolicy.erasePrefix) && !kept.contains(name) {
          refspecs.append(":\(name)")
        }
      }
      var pushOptions = git_push_options()
      try checkRemote(git_push_options_init(&pushOptions, UInt32(GIT_PUSH_OPTIONS_VERSION)), "Unable to initialize push options.")
      pushOptions.callbacks = link.callbacks
      pushOptions.proxy_opts = link.proxy
      let code: Int32 = withGitStrarray(refspecs) { strarray in
        var refspecArray = strarray
        return git_remote_push(remote, &refspecArray, &pushOptions)
      }
      // A ref lock another push holds (GIT_ELOCKED: a remote on a path) means that push is
      // landing: this one is behind it.
      if code == GIT_ENONFASTFORWARD.rawValue || code == GIT_ELOCKED.rawValue { return .behind }
      try checkRemote(code, "Unable to push main to the remote.")
      // Per-ref server rejections do not fail git_remote_push: they arrive through
      // push_update_reference. A server that refuses a non-fast-forward says so in the status.
      if !box.pushRejections.isEmpty {
        if !force, box.pushRejections.allSatisfy({ Self.isBehind($0.status) }) { return .behind }
        let detail = box.pushRejections.map { "\($0.ref): \($0.status)" }.joined(separator: "; ")
        throw RemoteGitRelayError.pushRejected(detail)
      }
      if let localRemote { return try Self.moveMain(in: localRemote, from: incomingRef, to: head, expected: expectedMain) }
      return .pushed(head: head)
    }
  }

  /// The repository a remote on this device names (a path or a `file://` URL), else nil.
  static func localRepositoryPath(_ remoteUrl: String) -> URL? {
    let trimmed = remoteUrl.trimmingCharacters(in: .whitespaces)
    if trimmed.lowercased().hasPrefix("file://") { return URL(string: trimmed).flatMap { $0.isFileURL ? $0 : nil } }
    guard !trimmed.contains("://"), RemoteRepositoryPrivacyCheck.location(of: trimmed) == .onThisDevice else { return nil }
    return URL(fileURLWithPath: (trimmed as NSString).expandingTildeInPath)
  }

  /// Moves a local remote's `main` from `expected` (nil: it has none yet) to `head`, whose objects
  /// the push just sent under `incomingRef`, which goes either way. A `main` that moved meanwhile
  /// (or one that appeared) is `.behind`, like a server's non-fast-forward refusal.
  static func moveMain(in remotePath: URL, from incomingRef: String, to head: String, expected: String?) throws -> RemoteMainPushOutcome {
    var repo: OpaquePointer?
    try checkRemote(git_repository_open_ext(&repo, remotePath.path, UInt32(GIT_REPOSITORY_OPEN_NO_SEARCH.rawValue), nil), "Unable to open the remote repository at \(remotePath.path).")
    defer { git_repository_free(repo) }
    defer {
      var incoming: OpaquePointer?
      if git_reference_lookup(&incoming, repo, incomingRef) == 0 {
        git_reference_delete(incoming)
        git_reference_free(incoming)
      }
    }
    var target = git_oid()
    try checkRemote(git_oid_fromstr(&target, head), "Invalid head commit \(head).")
    var moved: OpaquePointer?
    let code: Int32
    if let expected {
      var current = git_oid()
      try checkRemote(git_oid_fromstr(&current, expected), "Invalid remote head \(expected).")
      code = git_reference_create_matching(&moved, repo, RemoteSyncRefPolicy.mainRef, &target, 1, &current, "push")
    } else {
      code = git_reference_create(&moved, repo, RemoteSyncRefPolicy.mainRef, &target, 0, "push")
    }
    git_reference_free(moved)
    if code == GIT_EMODIFIED.rawValue || code == GIT_EEXISTS.rawValue || code == GIT_ELOCKED.rawValue { return .behind }
    try checkRemote(code, "Unable to move the remote's main.")
    return .pushed(head: head)
  }

  // MARK: - Internals

  /// A bare repository whose object store falls back to the vault's and whose refs name the
  /// `haves` (so fetch negotiation sends them and thin packs resolve against the vault).
  static func makeStagingRepository(at staging: URL, borrowingObjectsOf vaultRepoPath: URL, haves: [String]) throws {
    let vaultObjects = vaultRepoPath.appendingPathComponent(".git/objects", isDirectory: true)
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: vaultObjects.path, isDirectory: &isDirectory), isDirectory.boolValue else {
      throw RemoteGitRelayError.operationFailed("The vault has no git object store to fetch against.")
    }
    try createLocalBareRepository(at: staging)
    let info = staging.appendingPathComponent("objects/info", isDirectory: true)
    try FileManager.default.createDirectory(at: info, withIntermediateDirectories: true)
    try VaultFileAccess.replace(Data((vaultObjects.standardizedFileURL.path + "\n").utf8), at: info.appendingPathComponent("alternates"), options: [])
    let havesFolder = staging.appendingPathComponent("refs/poutine/haves", isDirectory: true)
    try FileManager.default.createDirectory(at: havesFolder, withIntermediateDirectories: true)
    let commits = Set(haves.filter { $0.count == 40 && $0.allSatisfy(\.isHexDigit) }).sorted()
    for (index, commit) in commits.enumerated() {
      try VaultFileAccess.replace(Data((commit + "\n").utf8), at: havesFolder.appendingPathComponent("h\(index)"), options: [])
    }
  }

  private func withConnectedRemote<T>(
    repoPath: URL,
    remoteUrl: String,
    direction: git_direction,
    credentials: RemoteGitCredentials?,
    _ body: (OpaquePointer, RemoteLink) throws -> T
  ) throws -> T {
    try withConnectedRemote(repoPath: repoPath, remoteUrl: remoteUrl, direction: direction, credentials: credentials) { remote, link, _ in
      try body(remote, link)
    }
  }

  private func withConnectedRemote<T>(
    repoPath: URL,
    remoteUrl: String,
    direction: git_direction,
    credentials: RemoteGitCredentials?,
    _ body: (OpaquePointer, RemoteLink, RemoteCredentialBox) throws -> T
  ) throws -> T {
    let repo = try openRepo(repoPath)
    defer { git_repository_free(repo) }

    var remotePtr: OpaquePointer?
    try checkRemote(git_remote_create_anonymous(&remotePtr, repo, remoteUrl), "Unable to open remote \(redactRemoteUrl(remoteUrl)).")
    guard let remote = remotePtr else {
      throw RemoteGitRelayError.operationFailed("No remote handle was created.")
    }
    defer { git_remote_free(remote) }

    let box = RemoteCredentialBox(credentials)
    let unmanaged = Unmanaged.passRetained(box)
    defer { unmanaged.release() }

    var callbacks = git_remote_callbacks()
    try checkRemote(git_remote_init_callbacks(&callbacks, UInt32(GIT_REMOTE_CALLBACKS_VERSION)), "Unable to initialize remote callbacks.")
    callbacks.credentials = remoteCredentialCallback
    callbacks.push_update_reference = remotePushUpdateReferenceCallback
    callbacks.payload = unmanaged.toOpaque()

    // The system proxy for this remote, if any (SystemProxy.swift); the C string lives
    // until the push or fetch that reconnects with these options is done.
    var proxy = git_proxy_options()
    try checkRemote(git_proxy_options_init(&proxy, UInt32(GIT_PROXY_OPTIONS_VERSION)), "Unable to initialize proxy options.")
    let proxyUrl = SystemProxy.proxyUrl(for: remoteUrl).map { strdup($0) } ?? nil
    defer { free(proxyUrl) }
    if let proxyUrl {
      proxy.type = GIT_PROXY_SPECIFIED
      proxy.url = UnsafePointer(proxyUrl)
    }

    var connectCallbacks = callbacks
    var connectCode = git_remote_connect(remote, direction, &connectCallbacks, &proxy, nil)
    // A remote on a path lists its refs, then reads each: another push's scratch ref deleted in
    // between (moveMain) fails the listing. It is gone for good, so listing again succeeds.
    var relists = 0
    while connectCode != 0, relists < 5, lastGitErrorMessage()?.contains(RemoteSyncRefPolicy.incomingPrefix) == true {
      relists += 1
      connectCode = git_remote_connect(remote, direction, &connectCallbacks, &proxy, nil)
    }
    if connectCode != 0 {
      throw Self.connectError(connectCode, remoteUrl: remoteUrl, hasCredentials: credentials != nil)
    }
    defer { git_remote_disconnect(remote) }
    return try body(remote, RemoteLink(callbacks: callbacks, proxy: proxy), box)
  }

  /// WinHTTP (the Windows transport) reports a 401 that no credential answers as a plain HTTP failure,
  /// where libgit2's own client reports an authentication error.
  private static func isAuthenticationFailure(_ code: Int32, detail: String) -> Bool {
    code == GIT_EAUTH.rawValue || detail.hasSuffix("request failed with status code: 401")
  }

  private static func connectError(_ code: Int32, remoteUrl: String, hasCredentials: Bool) -> RemoteGitRelayError {
    let detail = lastGitErrorMessage() ?? "error \(code)"
    if isAuthenticationFailure(code, detail: detail) {
      return .authenticationFailed(hasCredentials ? "the token was rejected (\(detail))." : "the remote requires a token (\(detail)).")
    }
    return .operationFailed("Unable to reach remote \(redactRemoteUrl(remoteUrl)): \(detail)")
  }

  /// The refs a CONNECTED remote advertises, by name (HEAD left out).
  private static func advertisedRefs(_ remote: OpaquePointer) throws -> [String: String] {
    var headsPtr: UnsafeMutablePointer<UnsafePointer<git_remote_head>?>?
    var headCount = 0
    try checkRemote(git_remote_ls(&headsPtr, &headCount, remote), "Unable to list remote references.")
    var refs: [String: String] = [:]
    if let headsPtr {
      for index in 0..<headCount {
        guard let head = headsPtr[index] else { continue }
        let name = String(cString: head.pointee.name)
        if name == "HEAD" { continue }
        refs[name] = oidHex(head.pointee.oid)
      }
    }
    return refs
  }

  /// A per-ref refusal that a fetch, merge and push again resolves: a non-fast-forward, or the
  /// ref locked by another push landing at the same moment (git's "cannot lock ref", libgit2's
  /// "failed to lock file" and "failed to create locked file").
  static func isBehind(_ status: String) -> Bool {
    let text = status.lowercased()
    return text.contains("non-fast-forward") || text.contains("fetch first") || text.contains("not a fast-forward")
      || text.contains("cannot lock ref") || text.contains("failed to lock") || text.contains("locked file")
  }

  /// A ref's commit, or nil when the repository has no such ref.
  private func readRef(repoPath: URL, name: String) throws -> String? {
    let repo = try openRepo(repoPath)
    defer { git_repository_free(repo) }
    var oid = git_oid()
    return git_reference_name_to_id(&oid, repo, name) == 0 ? oidHex(oid) : nil
  }

  private func readHead(repoPath: URL, branch: String) throws -> String {
    let repo = try openRepo(repoPath)
    defer { git_repository_free(repo) }
    var headOid = git_oid()
    try checkRemote(git_reference_name_to_id(&headOid, repo, "refs/heads/\(branch)"), "No local \(branch) branch to push.")
    return oidHex(headOid)
  }

  /// Point the scratch push repository's head ref at `head`, and each erase ref at a new annotated
  /// tag on `head` carrying its erasure (written into the scratch object store).
  private func stage(head: String, erasures: [RemoteHistoryErasure], in staging: URL) throws {
    let repo = try openRepo(staging)
    defer { git_repository_free(repo) }
    var headOid = git_oid()
    try checkRemote(git_oid_fromstr(&headOid, head), "Invalid head commit \(head).")
    var refs: [(String, git_oid)] = [(RemoteSyncRefPolicy.stagedHeadRef, headOid)]
    for (ref, erasure) in RemoteSyncRefPolicy.eraseRefs(erasures) {
      var target: OpaquePointer?
      try checkRemote(git_object_lookup(&target, repo, &headOid, GIT_OBJECT_COMMIT), "The head commit isn't in the vault's object store.")
      defer { git_object_free(target) }
      var tagger: UnsafeMutablePointer<git_signature>?
      try checkRemote(git_signature_now(&tagger, "Poutine", "erase@poutine.invalid"), "Unable to create the erase tagger.")
      defer { git_signature_free(tagger) }
      var tagOid = git_oid()
      try checkRemote(git_tag_annotation_create(&tagOid, repo, "erase", target, tagger, erasure.message), "Unable to create the erase tag.")
      refs.append((RemoteSyncRefPolicy.stagedErasePrefix + ref.dropFirst(RemoteSyncRefPolicy.erasePrefix.count), tagOid))
    }
    for (name, oid) in refs {
      var oid = oid
      var ref: OpaquePointer?
      try checkRemote(git_reference_create(&ref, repo, name, &oid, 1, nil), "Unable to stage \(name).")
      git_reference_free(ref)
    }
  }

  /// The text of `path` in `commit`'s tree, nil when it isn't there.
  private static func blobText(in repo: OpaquePointer, commit: String, path: String) -> String? {
    var oid = git_oid()
    guard git_oid_fromstr(&oid, commit) == 0 else { return nil }
    var commitPtr: OpaquePointer?
    guard git_commit_lookup(&commitPtr, repo, &oid) == 0, let commitPtr else { return nil }
    defer { git_commit_free(commitPtr) }
    var tree: OpaquePointer?
    guard git_commit_tree(&tree, commitPtr) == 0, let tree else { return nil }
    defer { git_tree_free(tree) }
    var entry: OpaquePointer?
    guard git_tree_entry_bypath(&entry, tree, path) == 0, let entry else { return nil }
    defer { git_tree_entry_free(entry) }
    var blob: OpaquePointer?
    guard git_blob_lookup(&blob, repo, git_tree_entry_id(entry)) == 0, let blob else { return nil }
    defer { git_blob_free(blob) }
    guard let raw = git_blob_rawcontent(blob) else { return "" }
    return String(decoding: Data(bytes: raw, count: Int(git_blob_rawsize(blob))), as: UTF8.self)
  }

  /// Every erase tag the fetch brought, parsed; tags that aren't one are left out.
  private static func fetchedErasures(in repo: OpaquePointer) -> [RemoteHistoryErasure] {
    var names = git_strarray()
    guard git_reference_list(&names, repo) == 0 else { return [] }
    defer { git_strarray_dispose(&names) }
    var erasures: [RemoteHistoryErasure] = []
    for index in 0..<names.count {
      guard let raw = names.strings[index] else { continue }
      let name = String(cString: raw)
      guard name.hasPrefix(RemoteSyncRefPolicy.fetchedErasePrefix) else { continue }
      var tagOid = git_oid()
      guard git_reference_name_to_id(&tagOid, repo, name) == 0 else { continue }
      var tag: OpaquePointer?
      guard git_tag_lookup(&tag, repo, &tagOid) == 0, let tag else { continue }
      defer { git_tag_free(tag) }
      if let message = git_tag_message(tag).map({ String(cString: $0) }), let erasure = RemoteHistoryErasure.parse(message) {
        erasures.append(erasure)
      }
    }
    return erasures.sorted { $0.newHead < $1.newHead }
  }

  private func openRepo(_ repoPath: URL) throws -> OpaquePointer {
    var repo: OpaquePointer?
    try checkRemote(LibGit2Runtime.openRepository(&repo, at: repoPath), "Unable to open the local vault repository.")
    guard let repo else { throw RemoteGitRelayError.operationFailed("libgit2 returned no repository.") }
    return repo
  }
}

/// Strip userinfo from a remote URL so tokens embedded as `https://user:pat@host`
/// never reach logs or error events.
func redactRemoteUrl(_ url: String) -> String {
  guard let schemeRange = url.range(of: "://"), let atIndex = url.firstIndex(of: "@"),
        atIndex > schemeRange.upperBound else { return url }
  return String(url[..<schemeRange.upperBound] + url[url.index(after: atIndex)...])
}

/// What a push or fetch on a connected remote reuses: the callbacks, and the proxy it connected through.
private struct RemoteLink {
  let callbacks: git_remote_callbacks
  let proxy: git_proxy_options
}

private func withGitStrarray<T>(_ strings: [String], _ body: (git_strarray) throws -> T) rethrows -> T {
  let cStrings = strings.map { strdup($0) }
  defer { cStrings.forEach { free($0) } }
  var mutable = cStrings
  return try mutable.withUnsafeMutableBufferPointer { buffer in
    try body(git_strarray(strings: buffer.baseAddress, count: strings.count))
  }
}

private func lastGitErrorMessage() -> String? {
  guard let error = git_error_last(), let message = error.pointee.message else { return nil }
  return String(cString: message)
}

private func checkRemote(_ code: Int32, _ message: String) throws {
  guard code != 0 else { return }
  if code == GIT_EAUTH.rawValue {
    throw RemoteGitRelayError.authenticationFailed(lastGitErrorMessage() ?? "error \(code)")
  }
  let detail = lastGitErrorMessage().map { " (\($0))" } ?? " (git error \(code))"
  throw RemoteGitRelayError.operationFailed(message + detail)
}

private func oidHex(_ oid: git_oid) -> String {
  var oid = oid
  var buffer = [UInt8](repeating: 0, count: Int(GIT_OID_SHA1_HEXSIZE) + 1)
  buffer.withUnsafeMutableBytes { raw in
    _ = git_oid_fmt(raw.baseAddress?.assumingMemoryBound(to: CChar.self), &oid)
  }
  return String(decoding: buffer.prefix(Int(GIT_OID_SHA1_HEXSIZE)), as: UTF8.self)
}
