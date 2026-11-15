import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore

private final class MemorySecretBytes: ProviderSecretBytes, Sendable {

  private struct State {
    var items: [String: Data] = [:]
    var failLoad = false
  }
  private let state = Mutex(State())
  var failLoad: Bool {
    get { state.withLock { $0.failLoad } }
    set { state.withLock { s in s.failLoad = newValue } }
  }
  func load(account: String) throws -> Data? {
    try state.withLock { s in
      if s.failLoad { throw ProviderSecretError.unreadable }
      return s.items[account]
    }
  }

  func save(account: String, data: Data) throws {
    state.withLock { s in s.items[account] = data }
  }

  func delete(account: String) {
    state.withLock { s in _ = s.items.removeValue(forKey: account) }
  }

  func contains(_ account: String) -> Bool {
    state.withLock { s in s.items[account] != nil }
  }
}

@Suite struct ReinstallProviderKeysSuite {
  private func defaults() throws -> UserDefaults {
    let suite = "poutine-reinstall-keys-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defaults.removePersistentDomain(forName: suite)
    return defaults
  }

  private func keys(_ bytes: MemorySecretBytes, defaults store: UserDefaults) -> ReinstallProviderKeys {
    ReinstallProviderKeys(defaults: store, bytes: bytes)
  }

  @Test func aFirstInstallWritesTheMarkerAndLaterKeysDoNotPrompt() throws {
    let bytes = MemorySecretBytes()
    let store = try defaults()
    let first = keys(bytes, defaults: store)
    #expect(try first.list() == ReinstallProviderKeys.Answer(prompt: false, accounts: []))
    #expect(store.string(forKey: MobileInstallMarker.defaultsKey) != nil)
    try ProviderSecretStore(bytes: bytes).save(id: .anthropic, secret: "sk-later", destination: nil)
    #expect(try first.list() == ReinstallProviderKeys.Answer(prompt: false, accounts: []))
    #expect(bytes.contains(ProviderSecretStore.account(.anthropic)))
  }

  @Test func aReinstallListsProviderKeysAndLeavesTheHuggingFaceTokenAndDeviceId() throws {
    let bytes = MemorySecretBytes()
    let secrets = ProviderSecretStore(bytes: bytes)
    try secrets.save(id: .openai, secret: "sk-live-secret", destination: nil)
    try secrets.save(id: .anthropic, secret: "sk-ant-secret", destination: nil)
    try bytes.save(account: MobileHuggingFaceSourceStore.secretAccount, data: Data("hf-token".utf8))
    try bytes.save(account: "poutine.deviceId", data: Data("IDFV-1".utf8))
    try bytes.save(account: ProviderSecretStore.account(.azure), data: Data("not-json".utf8))
    let store = try defaults()
    let reinstall = keys(bytes, defaults: store)
    let answer = try reinstall.list()
    #expect(answer.prompt)
    #expect(answer.accounts == ["apiKey_anthropic", "apiKey_openai", "apiKey_azure"])
    #expect(!String(describing: answer).contains("sk-live-secret"))
    #expect(!answer.accounts.contains(MobileHuggingFaceSourceStore.secretAccount))
    #expect(!answer.accounts.contains("poutine.deviceId"))
    #expect(store.string(forKey: MobileInstallMarker.defaultsKey) == nil)
    #expect(try reinstall.list() == answer)
  }

  @Test func keepingEveryKeyRemovesNothingAndSettles() throws {
    let bytes = MemorySecretBytes()
    try ProviderSecretStore(bytes: bytes).save(id: .anthropic, secret: "sk-live", destination: nil)
    try bytes.save(account: MobileHuggingFaceSourceStore.secretAccount, data: Data("hf-token".utf8))
    let store = try defaults()
    let reinstall = keys(bytes, defaults: store)
    try reinstall.resolve(removing: [])
    #expect(bytes.contains(ProviderSecretStore.account(.anthropic)))
    #expect(bytes.contains(MobileHuggingFaceSourceStore.secretAccount))
    #expect(store.string(forKey: MobileInstallMarker.defaultsKey) != nil)
    #expect(try reinstall.list() == ReinstallProviderKeys.Answer(prompt: false, accounts: []))
  }

  @Test func removingDeletesOnlyTheNamedProviderKeys() throws {
    let bytes = MemorySecretBytes()
    let secrets = ProviderSecretStore(bytes: bytes)
    try secrets.save(id: .anthropic, secret: "sk-ant", destination: nil)
    try secrets.save(id: .openai, secret: "sk-oai", destination: nil)
    try bytes.save(account: MobileHuggingFaceSourceStore.secretAccount, data: Data("hf-token".utf8))
    try bytes.save(account: "poutine.deviceId", data: Data("IDFV-1".utf8))
    let store = try defaults()
    let reinstall = keys(bytes, defaults: store)
    try reinstall.resolve(removing: ["apiKey_anthropic"])
    #expect(!bytes.contains("apiKey_anthropic"))
    #expect(bytes.contains("apiKey_openai"))
    #expect(bytes.contains(MobileHuggingFaceSourceStore.secretAccount))
    #expect(bytes.contains("poutine.deviceId"))
    #expect(try reinstall.list().prompt == false)
    #expect(throws: ReinstallProviderKeysError.notPending) { try reinstall.resolve(removing: ["apiKey_openai"]) }
    #expect(bytes.contains("apiKey_openai"))
  }

  @Test func aNonProviderAccountIsRefusedAndTheMarkerStaysUnset() throws {
    let bytes = MemorySecretBytes()
    try ProviderSecretStore(bytes: bytes).save(id: .anthropic, secret: "sk-ant", destination: nil)
    try bytes.save(account: MobileHuggingFaceSourceStore.secretAccount, data: Data("hf-token".utf8))
    try bytes.save(account: "poutine.deviceId", data: Data("IDFV-1".utf8))
    let store = try defaults()
    let reinstall = keys(bytes, defaults: store)
    #expect(throws: ReinstallProviderKeysError.unknownAccount) {
      try reinstall.resolve(removing: [MobileHuggingFaceSourceStore.secretAccount, "poutine.deviceId"])
    }
    #expect(store.string(forKey: MobileInstallMarker.defaultsKey) == nil)
    #expect(bytes.contains(MobileHuggingFaceSourceStore.secretAccount))
    #expect(bytes.contains("poutine.deviceId"))
    #expect(bytes.contains("apiKey_anthropic"))
    #expect(try reinstall.list().prompt)
  }

  @Test func aKeychainReadFailureDoesNotWriteTheMarker() throws {
    let bytes = MemorySecretBytes()
    bytes.failLoad = true
    let store = try defaults()
    let reinstall = keys(bytes, defaults: store)
    #expect(throws: ProviderSecretError.unreadable) { try reinstall.list() }
    #expect(store.string(forKey: MobileInstallMarker.defaultsKey) == nil)
  }
}
