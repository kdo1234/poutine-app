import CFNetwork
import Foundation
import Testing
@testable import PoutineGitCore

@Suite struct SystemProxyTests {
  private func http(_ host: String, _ port: Int) -> [String: Any] {
    [kCFProxyTypeKey as String: kCFProxyTypeHTTPS as String, kCFProxyHostNameKey as String: host, kCFProxyPortNumberKey as String: NSNumber(value: port)]
  }

  private let none: [String: Any] = [kCFProxyTypeKey as String: kCFProxyTypeNone as String]
  private let pac: [String: Any] = [kCFProxyTypeKey as String: kCFProxyTypeAutoConfigurationURL as String]
  private let socks: [String: Any] = [kCFProxyTypeKey as String: kCFProxyTypeSOCKS as String, kCFProxyHostNameKey as String: "socks.corp.test", kCFProxyPortNumberKey as String: NSNumber(value: 1080)]

  @Test func takesTheFirstHttpProxyAndSkipsSocks() {
    #expect(SystemProxy.firstProxy(in: [socks, http("proxy.corp.test", 8080)], expandPac: { _ in [] }) == "http://proxy.corp.test:8080")
    #expect(SystemProxy.firstProxy(in: [http("fd00::5", 3128)], expandPac: { _ in [] }) == "http://[fd00::5]:3128")
  }

  @Test func directBeforeAnyProxyIsDirect() {
    #expect(SystemProxy.firstProxy(in: [none, http("proxy.corp.test", 8080)], expandPac: { _ in [] }) == nil)
    #expect(SystemProxy.firstProxy(in: [], expandPac: { _ in [] }) == nil)
    #expect(SystemProxy.firstProxy(in: [http("", 8080), http("proxy.corp.test", 0)], expandPac: { _ in [] }) == nil)
  }

  @Test func expandsAPacEntryOnceAndFallsBackWhenItAnswersNothing() {
    var expanded = 0
    let found = SystemProxy.firstProxy(in: [pac], expandPac: { _ in
      expanded += 1
      return [pac, http("pac.corp.test", 8080)]
    })
    #expect(found == "http://pac.corp.test:8080")
    #expect(expanded == 1)
    #expect(SystemProxy.firstProxy(in: [pac, http("fallback.corp.test", 3128)], expandPac: { _ in [] }) == "http://fallback.corp.test:3128")
  }

  @Test func aLocalOrSshRemoteNeverGetsAProxy() {
    #expect(SystemProxy.proxyUrl(for: "/Volumes/Share/vault.git") == nil)
    #expect(SystemProxy.proxyUrl(for: "file:///tmp/vault.git") == nil)
  }
}
