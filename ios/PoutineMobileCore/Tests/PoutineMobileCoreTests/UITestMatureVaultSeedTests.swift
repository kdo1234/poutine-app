import Foundation
import PoutineSyncCore
import Testing
@testable import PoutineMobileCore

@Suite struct UITestMatureVaultSeedSuite {
  @Test func backdatesTheCreatedAtLineAndKeepsTheRest() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let text = "format: 1\nvaultId: vault_abc\ncreatedAt: \"2027-01-15T08:00:00.000Z\"\nname: Test\n"
    let aged = try #require(UITestMatureVaultSeed.backdatedSettings(text, now: now))
    #expect(aged.contains("vaultId: vault_abc"))
    #expect(aged.contains("name: Test"))
    let line = try #require(aged.components(separatedBy: "\n").first { $0.hasPrefix("createdAt:") })
    let stamp = line.dropFirst("createdAt:".count).trimmingCharacters(in: CharacterSet(charactersIn: " \""))
    let date = try #require(UtcTimestamp.date(from: stamp))
    #expect(now.timeIntervalSince(date) > 7 * 86_400)
  }

  @Test func anUnstampedFileIsLeftAlone() {
    #expect(UITestMatureVaultSeed.backdatedSettings("format: 1\nsystemPrompt: ''\n") == nil)
  }

  @Test func theArgumentIsRecognised() {
    #expect(UITestMatureVaultSeed.isRequested(arguments: ["App", "--poutine-ui-test-mature-vault"]))
    #expect(!UITestMatureVaultSeed.isRequested(arguments: ["App", "--poutine-ui-test"]))
  }
}
