import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import PoutineSyncCore

/// PV6: Remote Sync pushes the whole vault history in plaintext, so a hosted remote must be a
/// private repository, checked rather than claimed. On connect and before every push the
/// repository is looked up through its forge's API, with the remote's token, and the push is
/// refused unless the forge answers that the repository is private:
/// - github.com: `GET https://api.github.com/repos/<owner>/<repo>`;
/// - any other host, on that host, in turn until one answers (first at the host's root, then
///   under each leading part of the path, for a forge installed under a sub-path such as
///   `https://host/gitlab/<group>/<project>`): GitLab
///   (`GET /api/v4/projects/<group>%2F<project>`; any project member can read it, no admin
///   rights, with a token that has the `read_api` scope), Gitea or Forgejo
///   (`GET /api/v1/repos/<owner>/<repo>`) and GitHub Enterprise Server
///   (`GET /api/v3/repos/<owner>/<repo>`).
///
/// Only private counts: a public repository and an internal one (every signed-in user of the
/// server can read it) are refused, and so is a host where no forge confirms it (another kind of
/// server, not found, no access, moved, unreachable). Redirects are never followed, so the token
/// only goes to the remote's own host (or api.github.com for github.com). Requests use the
/// system's certificate trust, so a server whose certificate comes from an organization's own
/// certificate authority is checked once this device trusts that authority; certificate checks
/// are never turned off. A local path and a `file://` URL keep the history on this device and are
/// not checked. A loopback HTTP(S) address is checked like any host: it can be a port forward or
/// tunnel to a public forge. `git://` has no forge API to ask and is refused.
/// What the forge said about this token's access to a private repository (decision 1 of
/// docs/shared-vaults-design.md: the server's access is the trust).
public struct RemoteRepositoryAccess: Equatable, Sendable {
  public enum Push: Equatable, Sendable {
    /// GitLab Developer or above, GitHub / Gitea push permission.
    case allowed
    /// Readable but not writable (GitLab Reporter or Guest, GitHub read): the vault is read-only.
    case denied
    /// The forge didn't say, or the remote is on this device: pushing tells.
    case unknown
  }

  public var push: Push
  /// The forge's API address for the repository, kept to ask about its `main` branch.
  var repositoryApi: URL?
  var forge: RemoteRepositoryPrivacyCheck.Forge?

  public init(push: Push) {
    self.push = push
  }

  init(push: Push, repositoryApi: URL?, forge: RemoteRepositoryPrivacyCheck.Forge?) {
    self.push = push
    self.repositoryApi = repositoryApi
    self.forge = forge
  }

  static let onThisDevice = RemoteRepositoryAccess(push: .unknown)
}

public struct RemoteRepositoryPrivacyCheck: Sendable {
  /// One GET: the HTTP status and body, or a thrown transport error.
  public typealias Fetch = @Sendable (URLRequest) async throws -> (status: Int, body: Data)

  public enum Forge: String, Sendable {
    case gitHub = "GitHub"
    case gitLab = "GitLab"
    case gitea = "Gitea"
    case gitHubEnterprise = "GitHub Enterprise"
  }

  /// Where a remote URL keeps the vault history.
  enum Location: Equatable {
    /// A local path or `file://` URL: nothing leaves this device.
    case onThisDevice
    /// An HTTP(S) repository: `scheme://authority/<path...>` with the `.git` suffix dropped.
    case hosted(scheme: String, authority: String, path: [String])
    /// Anything else (an SSH address, an unknown scheme, a hosted URL without a repository path).
    case unsupported
  }

  /// What one forge answered about the repository.
  enum Answer: Equatable {
    case isPrivate(RemoteRepositoryAccess.Push)
    /// `public` or `internal`.
    case visible(String)
    case moved(status: Int)
    case unconfirmed(status: Int)
  }

  private static let maxResponseBytes = 1024 * 1024
  private static let pathComponent = #"^[A-Za-z0-9._-]+$"#
  private static let certificateErrors: Set<URLError.Code> = [
    .serverCertificateUntrusted, .serverCertificateHasUnknownRoot, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
  ]
  private let fetch: Fetch
  /// Tests only (internal): their loopback git servers (`git http-backend`, `git daemon`) have no
  /// forge API, so a loopback remote skips the check. The app never sets it.
  private let trustsLoopbackTestServers: Bool

  /// `fetch` defaults to an ephemeral URLSession with the system's certificate trust that
  /// never follows redirects (the token never travels to another URL).
  public init(fetch: Fetch? = nil) {
    self.init(fetch: fetch, trustsLoopbackTestServers: false)
  }

  init(fetch: Fetch?, trustsLoopbackTestServers: Bool, answers: (access: RemoteRepositoryAccess, mainProtected: Bool?)? = nil) {
    self.fetch = fetch ?? Self.sessionFetch()
    self.trustsLoopbackTestServers = trustsLoopbackTestServers
    self.answers = answers
  }

  /// Tests only (internal): a forge that answers `push` about the token and `mainProtected`
  /// about `main`, for a remote the tests serve from a local path.
  private let answers: (access: RemoteRepositoryAccess, mainProtected: Bool?)?

  static func answering(push: RemoteRepositoryAccess.Push, mainProtected: Bool? = false) -> RemoteRepositoryPrivacyCheck {
    RemoteRepositoryPrivacyCheck(fetch: nil, trustsLoopbackTestServers: true, answers: (RemoteRepositoryAccess(push: push), mainProtected))
  }

  /// The check the relay tests run against their loopback git servers.
  static let trustingLoopbackTestServers = RemoteRepositoryPrivacyCheck(fetch: nil, trustsLoopbackTestServers: true)

  private static func sessionFetch() -> Fetch {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    let session = URLSession(configuration: configuration, delegate: NoRedirectsSessionDelegate(), delegateQueue: nil)
    return { request in
      let (data, response) = try await session.data(for: request)
      return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }
  }

  static func location(of remoteUrl: String, trustsLoopback: Bool = false) -> Location {
    let trimmed = remoteUrl.trimmingCharacters(in: .whitespaces)
    guard trimmed.contains("://") else {
      #if os(Windows)
      // `D:\Drive\vault.git` and `D:/Drive/vault.git` are paths on this device, not SSH shorthand.
      if trimmed.range(of: "^[A-Za-z]:[\\\\/]", options: .regularExpression) != nil { return .onThisDevice }
      #endif
      // `user@host:path` is git's SSH shorthand; anything else without a scheme is a path.
      let beforeSlash = trimmed.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
      return beforeSlash.contains(":") ? .unsupported : .onThisDevice
    }
    guard let components = URLComponents(string: trimmed), let scheme = components.scheme?.lowercased() else { return .unsupported }
    if scheme == "file" { return .onThisDevice }
    guard ["https", "http", "git"].contains(scheme), let rawHost = components.host?.lowercased(), !rawHost.isEmpty else { return .unsupported }
    let host = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if trustsLoopback, host == "localhost" || host == "::1" || host.hasPrefix("127.") { return .onThisDevice }
    // git:// has no forge API to ask (and no authentication).
    guard scheme != "git" else { return .unsupported }
    var path = components.path.split(separator: "/").map(String.init)
    if let last = path.last, last.hasSuffix(".git") { path[path.count - 1] = String(last.dropLast(4)) }
    guard path.count >= 2, path.allSatisfy({ $0.range(of: pathComponent, options: .regularExpression) != nil && $0 != "." && $0 != ".." }) else {
      return .unsupported
    }
    let authority = (host.contains(":") ? "[\(host)]" : host) + (components.port.map { ":\($0)" } ?? "")
    return .hosted(scheme: scheme, authority: authority, path: path)
  }

  /// The API lookups that can confirm the repository, in the order they are tried: a forge at
  /// the host's root first, then one installed under each longer leading part of the path (its
  /// relative URL root), all on the remote's own host.
  static func probes(scheme: String, authority: String, path: [String], token: String?) -> [(forge: Forge, request: URLRequest)] {
    var lookups: [(Forge, String, String?)] = []
    if authority == "github.com" || authority == "www.github.com" {
      if path.count == 2 { lookups.append((.gitHub, "https://api.github.com/repos/\(path.joined(separator: "/"))", token.map { "Bearer \($0)" })) }
    } else {
      for rootLength in 0 ... path.count - 2 {
        let base = (["\(scheme)://\(authority)"] + path[..<rootLength]).joined(separator: "/")
        let repository = Array(path[rootLength...])
        lookups.append((.gitLab, "\(base)/api/v4/projects/\(repository.joined(separator: "%2F"))", nil))
        if repository.count == 2 {
          let name = repository.joined(separator: "/")
          lookups.append((.gitea, "\(base)/api/v1/repos/\(name)", token.map { "token \($0)" }))
          lookups.append((.gitHubEnterprise, "\(base)/api/v3/repos/\(name)", token.map { "Bearer \($0)" }))
        }
      }
    }
    return lookups.compactMap { forge, address, authorization in
      guard let url = URL(string: address) else { return nil }
      var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
      request.httpMethod = "GET"
      request.setValue(forge == .gitHub || forge == .gitHubEnterprise ? "application/vnd.github+json" : "application/json", forHTTPHeaderField: "Accept")
      request.setValue("Poutine", forHTTPHeaderField: "User-Agent")
      if forge == .gitLab, let token { request.setValue(token, forHTTPHeaderField: "PRIVATE-TOKEN") }
      if let authorization { request.setValue(authorization, forHTTPHeaderField: "Authorization") }
      return (forge, request)
    }
  }

  /// A forge API's own error answer: a 4xx whose body is a JSON object (`{"message": …}`), not a
  /// web page or a redirect.
  static func isApiRefusal(status: Int, body: Data) -> Bool {
    guard (400 ..< 500).contains(status), body.count <= maxResponseBytes else { return false }
    return (SurfacedSyncFailure.optional("git.remote_repository_privacy_check.decode_188", { try JSONSerialization.jsonObject(with: body) })) is [String: Any]
  }

  /// What `forge` said in its answer: only an explicit private visibility counts.
  static func answer(forge: Forge, status: Int, body: Data) -> Answer {
    if (300 ..< 400).contains(status) { return .moved(status: status) }
    guard (200 ..< 300).contains(status), body.count <= maxResponseBytes,
          let fields = (SurfacedSyncFailure.optional("git.remote_repository_privacy_check.decode_195", { try JSONSerialization.jsonObject(with: body) })) as? [String: Any] else { return .unconfirmed(status: status) }
    let visibility = (fields["visibility"] as? String)?.lowercased()
    let push = pushAccess(forge: forge, fields: fields)
    switch forge {
    case .gitLab:
      guard let visibility else { return .unconfirmed(status: status) }
      return visibility == "private" ? .isPrivate(push) : .visible(visibility)
    case .gitea:
      guard let isPrivate = fields["private"] as? Bool else { return .unconfirmed(status: status) }
      return isPrivate ? .isPrivate(push) : .visible(fields["internal"] as? Bool == true ? "internal" : "public")
    case .gitHub, .gitHubEnterprise:
      // An internal repository answers `"private": true` with `"visibility": "internal"`.
      if let visibility { return visibility == "private" ? .isPrivate(push) : .visible(visibility) }
      guard let isPrivate = fields["private"] as? Bool else { return .unconfirmed(status: status) }
      return isPrivate ? .isPrivate(push) : .visible("public")
    }
  }

  /// GitLab: the higher of `permissions.project_access` and `group_access` access levels, 30
  /// (Developer) or more can push. GitHub, GitHub Enterprise, Gitea: `permissions.push`.
  static func pushAccess(forge: Forge, fields: [String: Any]) -> RemoteRepositoryAccess.Push {
    guard let permissions = fields["permissions"] as? [String: Any] else { return .unknown }
    switch forge {
    case .gitLab:
      let levels = ["project_access", "group_access"].compactMap { (permissions[$0] as? [String: Any])?["access_level"] as? Int }
      guard let level = levels.max() else { return .denied }
      return level >= 30 ? .allowed : .denied
    case .gitea, .gitHub, .gitHubEnterprise:
      guard let push = permissions["push"] as? Bool else { return .unknown }
      return push ? .allowed : .denied
    }
  }

  /// Whether the repository's `main` is protected (`access` from `ensurePrivate`): GitLab
  /// `GET …/protected_branches/main` (found or not), GitHub `GET …/branches/main` (`protected`),
  /// Gitea `GET …/branch_protections/main`. nil when the forge doesn't say; false on this device.
  public func mainIsProtected(access: RemoteRepositoryAccess, credentials: RemoteGitCredentials?) async -> Bool? {
    if let answers { return answers.mainProtected }
    guard let api = access.repositoryApi, let forge = access.forge else { return access == .onThisDevice ? false : nil }
    let token = credentials?.userpassPair().password
    let path: String
    switch forge {
    case .gitLab: path = "protected_branches/main"
    case .gitHub, .gitHubEnterprise: path = "branches/main"
    case .gitea: path = "branch_protections/main"
    }
    var request = URLRequest(url: api.appendingPathComponent(path), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
    request.httpMethod = "GET"
    request.setValue("Poutine", forHTTPHeaderField: "User-Agent")
    if let token, !token.isEmpty {
      switch forge {
      case .gitLab: request.setValue(token, forHTTPHeaderField: "PRIVATE-TOKEN")
      case .gitea: request.setValue("token \(token)", forHTTPHeaderField: "Authorization")
      case .gitHub, .gitHubEnterprise: request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      }
    }
    guard let (status, body) = await SurfacedSyncFailure.optional("git.remote_repository_privacy_check.call_251", { try await fetch(request) })else { return nil }
    switch forge {
    case .gitLab, .gitea:
      if status == 404 { return false }
      return (200 ..< 300).contains(status) ? true : nil
    case .gitHub, .gitHubEnterprise:
      guard (200 ..< 300).contains(status), let fields = (SurfacedSyncFailure.optional("git.remote_repository_privacy_check.decode_257", { try JSONSerialization.jsonObject(with: body) })) as? [String: Any] else { return nil }
      return fields["protected"] as? Bool
    }
  }

  /// Throws `RemoteGitRelayError.remoteNotPrivate` unless the remote keeps the history on this
  /// device or its forge confirms the repository is private.
  /// Returns what the forge said about pushing.
  @discardableResult
  public func ensurePrivate(remoteUrl: String, credentials: RemoteGitCredentials?) async throws -> RemoteRepositoryAccess {
    if let answers { return answers.access }
    let location = Self.location(of: remoteUrl, trustsLoopback: trustsLoopbackTestServers)
    guard case let .hosted(scheme, authority, path) = location else {
      if location == .onThisDevice { return .onThisDevice }
      throw Self.refusal("\(redactRemoteUrl(remoteUrl)) isn't a repository Remote Sync can check: use an HTTPS address such as https://<server>/<owner>/<repository>.git, or the path to a bare repository on this device.")
    }
    let repository = path.joined(separator: "/")
    let token = credentials?.userpassPair().password
    let probes = Self.probes(scheme: scheme, authority: authority, path: path, token: token?.isEmpty == false ? token : nil)
    guard let first = probes.first else {
      throw Self.refusal("\(redactRemoteUrl(remoteUrl)) isn't a GitHub repository URL (https://github.com/<owner>/<repository>.git).")
    }
    let server = first.forge == .gitHub ? "GitHub" : authority
    var unanswered: [(forge: Forge, answer: Answer)] = []
    // The first forge whose API refused with an error of its own (GitLab's JSON 404 for a
    // project the token's user can't see). A later forge's redirect is then the server's
    // sign-in page for an API it doesn't have (GitLab sends /api/v1 to /users/sign_in), not a
    // moved repository.
    var refusedBy: Forge?
    for probe in probes {
      let status: Int
      let body: Data
      do {
        (status, body) = try await fetch(probe.request)
      } catch let error as URLError where Self.certificateErrors.contains(error.code) {
        throw Self.refusal("\(server)'s certificate isn't trusted on this device, so Remote Sync couldn't confirm that \(repository) is a private repository. If your organization uses its own certificate authority, install and trust its root certificate on this device, then sync again.")
      } catch {
        throw Self.refusal("\(server) couldn't be reached to confirm that \(repository) is a private repository.")
      }
      let answer = Self.answer(forge: probe.forge, status: status, body: body)
      if refusedBy == nil, Self.isApiRefusal(status: status, body: body) { refusedBy = probe.forge }
      switch answer {
      case let .isPrivate(push):
        return RemoteRepositoryAccess(push: push, repositoryApi: probe.request.url, forge: probe.forge)
      case let .visible(visibility):
        throw Self.refusal(Self.visibleDetail(repository: repository, visibility: visibility, forge: probe.forge, authority: authority))
      case let .moved(status) where refusedBy != nil && refusedBy != probe.forge:
        unanswered.append((probe.forge, .unconfirmed(status: status)))
      case .moved, .unconfirmed:
        unanswered.append((probe.forge, answer))
      }
    }
    for item in unanswered {
      if case let .moved(status) = item.answer {
        throw Self.refusal("\(repository) has moved (\(item.forge.rawValue) answered HTTP \(status)), which happens when a repository is renamed or transferred. Update the Remote Sync URL to the repository's new address, then sync again.")
      }
    }
    let statuses = unanswered.map { item -> String in
      guard case let .unconfirmed(status) = item.answer else { return "" }
      return first.forge == .gitHub ? "HTTP \(status)" : "\(item.forge.rawValue) HTTP \(status)"
    }.joined(separator: ", ")
    let hint = first.forge == .gitHub
      ? "Check the URL and that the token can read the repository."
      : "Remote Sync can check GitHub, GitHub Enterprise, GitLab, Gitea and Forgejo servers. Check the URL, that you are a member of the repository, and that the token can read it (on GitLab, a token with the read_api scope)."
    throw Self.refusal("\(server) didn't confirm that \(repository) is a private repository (\(statuses)). \(hint)")
  }

  private static func visibleDetail(repository: String, visibility: String, forge: Forge, authority: String) -> String {
    let what = visibility == "internal"
      ? "an internal \(forge.rawValue) repository, which everyone signed in to \(authority) can read"
      : "a \(visibility) \(forge.rawValue) repository"
    return "\(repository) is \(what). Remote Sync sends the whole vault history unencrypted, so it only pushes to a private repository. Make it private on \(forge.rawValue), then sync again."
  }

  private static func refusal(_ detail: String) -> RemoteGitRelayError {
    .remoteNotPrivate("Nothing was pushed: \(detail)")
  }
}
