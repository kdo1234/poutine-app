#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Synchronization
import XCTest
@testable import PoutineGitCore
import PoutineSyncCore

/// PV6: a hosted remote is pushed to only when its forge confirms the repository is private.
final class RemoteRepositoryPrivacyCheckTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private final class Requests: Sendable {
    private let stored = Mutex<[URLRequest]>([])
    func append(_ request: URLRequest) { stored.withLock { $0.append(request) } }
    var all: [URLRequest] { stored.withLock { $0 } }
  }

  /// A server answering `answers[path]` (status, body) and 404 for any other API path.
  private func server(_ answers: [String: (Int, String)], requests: Requests = Requests()) -> RemoteRepositoryPrivacyCheck {
    RemoteRepositoryPrivacyCheck { request in
      requests.append(request)
      let path = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.percentEncodedPath } ?? ""
      let answer = answers[path] ?? (404, #"{"message":"Not Found"}"#)
      return (answer.0, Data(answer.1.utf8))
    }
  }

  private func check(status: Int, body: String, requests: Requests = Requests()) -> RemoteRepositoryPrivacyCheck {
    RemoteRepositoryPrivacyCheck { request in
      requests.append(request)
      return (status, Data(body.utf8))
    }
  }

  private func refusal(_ check: RemoteRepositoryPrivacyCheck, _ url: String = "https://github.com/example/vault.git") async -> String? {
    do {
      try await check.ensurePrivate(remoteUrl: url, credentials: RemoteGitCredentials(token: "tok"))
      return nil
    } catch let error as RemoteGitRelayError {
      guard case let .remoteNotPrivate(message) = error else { return "unexpected \(error)" }
      return message
    } catch {
      return "unexpected \(error)"
    }
  }

  private func assertRefusal(_ message: String?, _ expected: String?, _ label: String, file: StaticString = #filePath, line: UInt = #line) {
    if let expected {
      XCTAssertTrue(message?.contains(expected) == true && message?.hasPrefix("Nothing was pushed") == true, "\(label): \(message ?? "allowed")", file: file, line: line)
    } else {
      XCTAssertNil(message, label, file: file, line: line)
    }
  }

  func testGitHubAnswersDecideThePush() async {
    let cases: [(status: Int, body: String, refusal: String?)] = [
      (200, #"{"full_name":"example/vault","private":true}"#, nil),
      (200, #"{"full_name":"example/vault","private":true,"visibility":"private"}"#, nil),
      (200, #"{"full_name":"example/vault","private":false}"#, "is a public GitHub repository"),
      (200, #"{"full_name":"example/vault","private":true,"visibility":"internal"}"#, "is an internal GitHub repository, which everyone signed in to github.com can read"),
      (200, #"{"full_name":"example/vault"}"#, "didn't confirm"),
      (404, #"{"message":"Not Found"}"#, "didn't confirm that example/vault is a private repository (HTTP 404)"),
      (401, #"{"message":"Bad credentials"}"#, "HTTP 401"),
    ]
    for item in cases {
      assertRefusal(await refusal(check(status: item.status, body: item.body)), item.refusal, "\(item.status) \(item.body)")
    }
  }

  /// A renamed or transferred repository answers a redirect, which is never followed: the
  /// refusal says the repository moved and to update the URL, not just the status.
  func testAMovedRepositoryAsksForTheNewUrl() async {
    for status in [301, 307, 308] {
      let message = await refusal(check(status: status, body: #"{"message":"Moved Permanently","url":"https://api.github.com/repositories/1"}"#))
      assertRefusal(message, "example/vault has moved (GitHub answered HTTP \(status))", "\(status)")
      XCTAssertTrue(message?.contains("Update the Remote Sync URL to the repository's new address") == true, message ?? "allowed")
    }
    let gitLabMoved = await refusal(server(["/api/v4/projects/team%2Fvault": (301, "")]), "https://gitlab.example.invalid/team/vault.git")
    assertRefusal(gitLabMoved, "team/vault has moved (GitLab answered HTTP 301)", "GitLab 301")
  }

  /// A GitLab project the token's user isn't a member of: GitLab's API answers 404, then sends
  /// the Gitea probe to its sign-in page. That redirect is not a moved repository.
  func testASignInRedirectAfterAnotherForgesRefusalIsNotAMove() async {
    let message = await refusal(server([
      "/api/v4/projects/team%2Fvault": (404, #"{"message":"404 Project Not Found"}"#),
      "/api/v1/repos/team/vault": (302, #"<html><body>You are being <a href="/users/sign_in">redirected</a>.</body></html>"#),
    ]), "https://gitlab.example.invalid/team/vault.git")
    assertRefusal(message, "didn't confirm that team/vault is a private repository (GitLab HTTP 404, Gitea HTTP 302", "non-member")
    XCTAssertFalse(message?.contains("has moved") == true, message ?? "allowed")
    XCTAssertTrue(message?.contains("that you are a member of the repository") == true, message ?? "allowed")
  }

  func testRequestNamesTheRepositoryAndCarriesTheToken() async {
    let requests = Requests()
    _ = await refusal(check(status: 200, body: #"{"private":true}"#, requests: requests), "https://GitHub.com/example/vault.git")
    let request = requests.all.first
    XCTAssertEqual(request?.url?.absoluteString, "https://api.github.com/repos/example/vault")
    XCTAssertEqual(request?.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
  }

  /// Self-hosted forges are checked on the remote's own host: GitLab (nested groups, a
  /// project member's read_api token, no admin rights), Gitea/Forgejo and GitHub Enterprise.
  func testSelfHostedForgesAreCheckedOnTheirOwnHost() async {
    let gitLab = "/api/v4/projects/eng%2Fplatform%2Fvault"
    let gitea = "/api/v1/repos/example/vault"
    let enterprise = "/api/v3/repos/example/vault"
    let cases: [(url: String, answers: [String: (Int, String)], refusal: String?)] = [
      ("https://gitlab.example.invalid/eng/platform/vault.git", [gitLab: (200, #"{"path_with_namespace":"eng/platform/vault","visibility":"private"}"#)], nil),
      ("https://gitlab.example.invalid/eng/platform/vault.git", [gitLab: (200, #"{"visibility":"internal"}"#)], "eng/platform/vault is an internal GitLab repository, which everyone signed in to gitlab.example.invalid can read"),
      ("https://gitlab.example.invalid/eng/platform/vault.git", [gitLab: (200, #"{"visibility":"public"}"#)], "is a public GitLab repository"),
      ("https://gitlab.example.invalid/eng/platform/vault.git", [gitLab: (403, #"{"error":"insufficient_scope"}"#)], "(GitLab HTTP 403, GitLab HTTP 404, Gitea HTTP 404, GitHub Enterprise HTTP 404)"),
      ("https://git.example.invalid/example/vault.git", [gitea: (200, #"{"full_name":"example/vault","private":true,"internal":false}"#)], nil),
      ("https://git.example.invalid/example/vault.git", [gitea: (200, #"{"private":false,"internal":false}"#)], "is a public Gitea repository"),
      ("https://git.example.invalid/example/vault.git", [gitea: (200, #"{"private":false,"internal":true}"#)], "is an internal Gitea repository"),
      ("https://ghe.example.invalid/example/vault.git", [enterprise: (200, #"{"private":true,"visibility":"private"}"#)], nil),
      ("https://ghe.example.invalid/example/vault.git", [enterprise: (200, #"{"private":true,"visibility":"internal"}"#)], "is an internal GitHub Enterprise repository"),
      ("https://ghe.example.invalid/example/vault.git", [enterprise: (200, #"{"private":false}"#)], "is a public GitHub Enterprise repository"),
      ("https://plain.example.invalid/example/vault.git", [:], "plain.example.invalid didn't confirm that example/vault is a private repository (GitLab HTTP 404, Gitea HTTP 404, GitHub Enterprise HTTP 404)"),
      ("https://plain.example.invalid/example/vault.git", ["/api/v4/projects/example%2Fvault": (200, "<html>sign in</html>")], "read_api scope"),
    ]
    for item in cases {
      assertRefusal(await refusal(server(item.answers), item.url), item.refusal, "\(item.url) \(item.answers.values.map(\.1))")
    }
  }

  func testEachForgeGetsItsOwnTokenHeaderAndNothingLeavesTheHost() async {
    let requests = Requests()
    _ = await refusal(server([:], requests: requests), "https://git.example.invalid:8443/example/vault.git")
    let sent = requests.all
    XCTAssertEqual(sent.map { $0.url?.absoluteString ?? "" }, [
      "https://git.example.invalid:8443/api/v4/projects/example%2Fvault",
      "https://git.example.invalid:8443/api/v1/repos/example/vault",
      "https://git.example.invalid:8443/api/v3/repos/example/vault",
    ])
    XCTAssertEqual(sent.first?.value(forHTTPHeaderField: "PRIVATE-TOKEN"), "tok")
    XCTAssertNil(sent.first?.value(forHTTPHeaderField: "Authorization"))
    XCTAssertEqual(sent.dropFirst().map { $0.value(forHTTPHeaderField: "Authorization") }, ["token tok", "Bearer tok"])
    // A nested path is a GitLab project at the root, or a repository of a forge installed under
    // the leading part of the path; every lookup stays on the remote's host.
    let nested = Requests()
    _ = await refusal(server([:], requests: nested), "https://gitlab.example.invalid/a/b/c.git")
    XCTAssertEqual(nested.all.map { $0.url?.absoluteString ?? "" }, [
      "https://gitlab.example.invalid/api/v4/projects/a%2Fb%2Fc",
      "https://gitlab.example.invalid/a/api/v4/projects/b%2Fc",
      "https://gitlab.example.invalid/a/api/v1/repos/b/c",
      "https://gitlab.example.invalid/a/api/v3/repos/b/c",
    ])
  }

  /// A forge under a relative URL root (`https://host/gitlab/<group>/<project>`) is asked under
  /// that root, and only its answer about that repository counts.
  func testAForgeInstalledUnderASubPathIsChecked() async {
    let cases: [(url: String, answers: [String: (Int, String)], refusal: String?)] = [
      ("https://corp.example.invalid/gitlab/team/vault.git", ["/gitlab/api/v4/projects/team%2Fvault": (200, #"{"visibility":"private"}"#)], nil),
      ("https://corp.example.invalid/gitlab/eng/platform/vault.git", ["/gitlab/api/v4/projects/eng%2Fplatform%2Fvault": (200, #"{"visibility":"private"}"#)], nil),
      ("https://corp.example.invalid/gitlab/team/vault.git", ["/gitlab/api/v4/projects/team%2Fvault": (200, #"{"visibility":"public"}"#)], "is a public GitLab repository"),
      ("https://corp.example.invalid/tools/gitea/example/vault.git", ["/tools/gitea/api/v1/repos/example/vault": (200, #"{"private":true}"#)], nil),
      ("https://corp.example.invalid/tools/gitea/example/vault.git", ["/tools/gitea/api/v1/repos/example/vault": (200, #"{"private":false}"#)], "is a public Gitea repository"),
      ("https://corp.example.invalid/gitlab/team/vault.git", [:], "corp.example.invalid didn't confirm that gitlab/team/vault is a private repository"),
    ]
    for item in cases {
      assertRefusal(await refusal(server(item.answers), item.url), item.refusal, "\(item.url) \(item.answers.values.map(\.1))")
    }
  }

  /// PV6: a loopback address can be a port forward or tunnel to a public forge, so it is checked
  /// like any host (on the loopback address itself); `git://` has no forge API and is refused.
  func testALoopbackRemoteIsCheckedLikeAnyHost() async {
    let requests = Requests()
    let public_ = check(status: 200, body: #"{"private":false,"visibility":"public"}"#, requests: requests)
    for url in ["http://127.0.0.1:9418/example/relay.git", "http://localhost:8080/example/relay.git", "https://[::1]:8443/example/relay.git"] {
      assertRefusal(await refusal(public_, url), "is a public", url)
    }
    XCTAssertEqual(requests.all.map { $0.url?.host ?? "" }, ["127.0.0.1", "localhost", "::1"])
    for url in ["git://127.0.0.1:9418/relay.git", "http://127.0.0.1:9418/relay.git"] {
      assertRefusal(await refusal(public_, url), "isn't a repository Remote Sync can check", url)
    }
    let tunnel = server(["/api/v1/repos/example/relay": (200, #"{"private":true}"#)])
    assertRefusal(await refusal(tunnel, "http://127.0.0.1:3000/example/relay.git"), nil, "a private repository through a loopback forward")
  }

  func testUnreachableOrUntrustedServersRefuse() async {
    let offline = RemoteRepositoryPrivacyCheck { _ in throw URLError(.notConnectedToInternet) }
    assertRefusal(await refusal(offline), "GitHub couldn't be reached", "offline github.com")
    let requests = Requests()
    let untrusted = RemoteRepositoryPrivacyCheck { request in
      requests.append(request)
      throw URLError(.serverCertificateUntrusted)
    }
    let message = await refusal(untrusted, "https://gitlab.corp.example.invalid/team/vault.git")
    assertRefusal(message, "gitlab.corp.example.invalid's certificate isn't trusted on this device", "private CA")
    XCTAssertTrue(message?.contains("install and trust its root certificate") == true, message ?? "allowed")
    XCTAssertEqual(requests.all.count, 1, "an unreachable host is not asked again for every forge")
  }

  // platform: darwin (config/swift-test-platforms.json)
  #if canImport(ObjectiveC)
  /// The privacy check keeps the system's certificate trust: its session delegate answers no
  /// authentication challenge, so nothing can accept a certificate the device doesn't trust.
  func testTheSessionDelegateNeverOverridesCertificateTrust() {
    let delegate = NoRedirectsSessionDelegate()
    XCTAssertFalse(delegate.responds(to: #selector(URLSessionDelegate.urlSession(_:didReceive:completionHandler:))))
    XCTAssertFalse(delegate.responds(to: #selector(URLSessionTaskDelegate.urlSession(_:task:didReceive:completionHandler:))))
  }
  #endif

  func testOnlyRemotesOnThisDeviceSkipTheCheck() async {
    let requests = Requests()
    let public_ = check(status: 200, body: #"{"private":false,"visibility":"public"}"#, requests: requests)
    for url in ["/Users/example/relay.git", "/Volumes/My Drive/relay.git", "file:///srv/relay.git"] {
      assertRefusal(await refusal(public_, url), nil, url)
    }
    XCTAssertTrue(requests.all.isEmpty)
    // Only the tests' own loopback git servers skip it, through the internal test check.
    for url in ["http://127.0.0.1:9418/relay.git", "http://localhost/relay.git", "http://[::1]:8080/relay.git", "git://127.0.0.1:9418/relay.git"] {
      assertRefusal(await refusal(.trustingLoopbackTestServers, url), nil, url)
    }
    for url in ["https://gitea.example.invalid/example/vault.git", "https://gitlab.example.invalid/group/vault.git"] {
      assertRefusal(await refusal(public_, url), "is a public", url)
    }
    for url in ["https://github.com/example", "https://github.com/../vault.git", "git@github.com:example/vault.git", "ssh://git@github.com/example/vault.git", "git://git.example.invalid/example/vault.git"] {
      assertRefusal(await refusal(public_, url), "isn't a repository Remote Sync can check", url)
    }
    assertRefusal(await refusal(public_, "https://github.com/example/vault/tree/main"), "isn't a GitHub repository URL", "tree URL")
  }

  /// On connect and before every push: a public repository is refused before any git traffic,
  /// so nothing leaves the device.
  func testRelayServiceRefusesAPublicRepositoryOnConnectAndPush() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-public-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    try FileManager.default.createDirectory(at: tmp.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: vault_public01\n".write(to: tmp.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try await BundledLibGit2RepositoryDriver().ensureRepository(at: tmp, mainBranch: "main", deviceBranch: "main")
    let service = RemoteRelaySyncService(
      repoPath: tmp, repoId: "relay-public", deviceId: "a", writeLock: NoopRepoWriteLock(),
      privacyCheck: server(["/api/v4/projects/team%2Fvault": (200, #"{"visibility":"public"}"#)])
    )
    let url = "https://gitlab.example.invalid/team/vault.git"
    do {
      _ = try await service.verifyRemote(remoteUrl: url, credentials: RemoteGitCredentials(token: "tok"))
      XCTFail("connect must refuse a public repository")
    } catch let error as RemoteGitRelayError {
      XCTAssertTrue(error.errorDescription?.contains("public GitLab repository") == true, "\(error)")
    }
    let summary = await service.sync(remoteUrl: url, credentials: RemoteGitCredentials(token: "tok"))
    XCTAssertEqual(summary.status, .error)
    XCTAssertNil(summary.pushedHead)
    XCTAssertTrue(summary.message.contains("public GitLab repository"), summary.message)
  }
}
