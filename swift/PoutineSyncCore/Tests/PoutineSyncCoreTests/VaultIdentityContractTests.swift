import Foundation
import Testing
@testable import PoutineSyncCore

// Swift half of shared/contracts/vault-identity/parser-cases.json. These calls go through the
// TypeScript bundle (VaultIdentity), so a Swift-only copy of the reader fails here. The TS reader
// asserts the same cases (electron/knownVaultTrust.test.ts). Also the Swift half of
// shared/contracts/vault-text/line-cases.json (TS: src/domain/markdownStructure.test.ts).

private func sharedContractURL(_ path: String) -> URL {
  URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent() // PoutineSyncCoreTests
    .deletingLastPathComponent() // Tests
    .deletingLastPathComponent() // PoutineSyncCore
    .deletingLastPathComponent() // swift
    .deletingLastPathComponent() // repo root
    .appendingPathComponent(path)
}

private let identityContractURL = sharedContractURL("shared/contracts/vault-identity/parser-cases.json")

private struct IdentityContract: Decodable {
  struct Case: Decodable {
    var name: String
    var yaml: String
    var vaultId: String?
  }

  var cases: [Case]
}

private func identityCases() throws -> [IdentityContract.Case] {
  try JSONDecoder().decode(IdentityContract.self, from: Data(contentsOf: identityContractURL)).cases
}

@Test func vaultIdentityReadsEveryContractCase() throws {
  installVaultIdentityRuntimeForTests()
  let cases = try identityCases()
  #expect(cases.count >= 80)
  for entry in cases {
    #expect(VaultIdentity.parseVaultId(fromYaml: entry.yaml) == entry.vaultId, "\(entry.name)")
  }
}

@Test func vaultIdentityStampRewritesACRLFFileWithLF() throws {
  installVaultIdentityRuntimeForTests()
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("vault-identity-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let settings = root.appendingPathComponent(VaultIdentity.settingsRelativePath)
  try FileManager.default.createDirectory(at: settings.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("format: poutine.settings.v1\r\nvaultId: vault_old\r\nname: Work\r\n".utf8).write(to: settings)
  try VaultIdentity.stamp(vaultRoot: root, vaultId: "vault_new")
  #expect(try String(contentsOf: settings, encoding: .utf8) == "format: poutine.settings.v1\nvaultId: vault_new\nname: Work\n")
  #expect(VaultIdentity.readVaultId(vaultRoot: root) == "vault_new")
}

@Test func vaultIdentityStampIntoAVaultWithoutSettingsWritesTheFormat() throws {
  installVaultIdentityRuntimeForTests()
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("vault-identity-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  try VaultIdentity.stamp(vaultRoot: root, vaultId: "vault_joined")
  let settings = root.appendingPathComponent(VaultIdentity.settingsRelativePath)
  #expect(try String(contentsOf: settings, encoding: .utf8) == "format: poutine.settings.v1\nvaultId: vault_joined\n")
  #expect(VaultIdentity.readVaultId(vaultRoot: root) == "vault_joined")
  // An id that would not read back as itself is never written.
  #expect(throws: (any Error).self) { try VaultIdentity.stamp(vaultRoot: root, vaultId: "vault a") }
  #expect(VaultIdentity.readVaultId(vaultRoot: root) == "vault_joined")
}

/// The durable copy of each adoption (src/services/vaultIdAdoptionRecord.ts carries it at the next open):
/// appended in order, nothing for a vault that had no id or kept its own, and a record that does not
/// decode is replaced rather than blocking the join.
@Test func vaultIdentityRecordsEachAdoptionInOrder() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("vault-identity-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let first = VaultIdAdoption(previousVaultId: "vault_a", vaultId: "vault_b")
  let second = VaultIdAdoption(previousVaultId: "vault_b", vaultId: "vault_c")
  try VaultIdentity.recordAdoption(VaultIdAdoption(previousVaultId: nil, vaultId: "vault_b"), vaultRoot: root)
  try VaultIdentity.recordAdoption(VaultIdAdoption(previousVaultId: "vault_b", vaultId: "vault_b"), vaultRoot: root)
  #expect(VaultIdentity.recordedAdoptions(vaultRoot: root) == nil)
  try VaultIdentity.recordAdoption(first, vaultRoot: root)
  try VaultIdentity.recordAdoption(second, vaultRoot: root)
  #expect(VaultIdentity.recordedAdoptions(vaultRoot: root)?.adoptions == [first, second])
  try Data("{".utf8).write(to: root.appendingPathComponent(SyncSidecarPaths.vaultIdAdoptions))
  try VaultIdentity.recordAdoption(second, vaultRoot: root)
  #expect(VaultIdentity.recordedAdoptions(vaultRoot: root)?.adoptions == [second])
}

@Test func vaultIdentityStampRefusesASettingsFileItCannotRead() throws {
  installVaultIdentityRuntimeForTests()
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("vault-identity-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let settings = root.appendingPathComponent(VaultIdentity.settingsRelativePath)
  try FileManager.default.createDirectory(at: settings.deletingLastPathComponent(), withIntermediateDirectories: true)
  // An alias with no anchor: the TypeScript reader refuses the file, so it may already hold an id.
  let text = "format: poutine.settings.v1\nvaultId: vault_a\nname: *nothing\n"
  try Data(text.utf8).write(to: settings)
  #expect(VaultIdentity.readVaultId(vaultRoot: root) == nil)
  #expect(VaultIdentity.settingsUnreadable(vaultRoot: root))
  #expect(throws: SyncProtocolError.vaultSettingsUnreadable) { try VaultIdentity.stamp(vaultRoot: root, vaultId: "vault_peer") }
  #expect(try String(contentsOf: settings, encoding: .utf8) == text)
  // No file, or a readable one without an id, is unstamped: a join stamps it.
  try Data("format: poutine.settings.v1\nname: Work\n".utf8).write(to: settings)
  #expect(!VaultIdentity.settingsUnreadable(vaultRoot: root))
  try FileManager.default.removeItem(at: settings)
  #expect(!VaultIdentity.settingsUnreadable(vaultRoot: root))
  // A resolved anchor is the TypeScript reader's id, not an unreadable file.
  let anchored = "format: poutine.settings.v1\nbase: &b vault_own\nvaultId: *b\n"
  try Data(anchored.utf8).write(to: settings)
  #expect(VaultIdentity.readVaultId(vaultRoot: root) == "vault_own")
  #expect(!VaultIdentity.settingsUnreadable(vaultRoot: root))
}

private struct LineCases: Decodable {
  struct Case: Decodable {
    var name: String
    var text: String
    var lines: [String]
  }

  var cases: [Case]
}

@Test func vaultTextLinesReadEveryContractCase() throws {
  let url = sharedContractURL("shared/contracts/vault-text/line-cases.json")
  let cases = try JSONDecoder().decode(LineCases.self, from: Data(contentsOf: url)).cases
  #expect(cases.count >= 10)
  for entry in cases {
    #expect(VaultText.lines(entry.text) == entry.lines, "\(entry.name)")
  }
}

@Test func sharedVaultIsReadFromTheSettingsFlagOnly() throws {
  installVaultIdentityRuntimeForTests()
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("vault-identity-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let settings = root.appendingPathComponent(VaultIdentity.settingsRelativePath)
  try FileManager.default.createDirectory(at: settings.deletingLastPathComponent(), withIntermediateDirectories: true)
  #expect(!VaultIdentity.isSharedVault(vaultRoot: root))
  for (text, shared) in [
    ("format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: true\n", true),
    ("format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: false\n", false),
    ("format: poutine.settings.v1\nvaultId: vault_a\n", false),
    // A flag of the wrong type makes the file unreadable here, as in the TS reader: not marked.
    ("format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: yes please\n", false),
  ] {
    try Data(text.utf8).write(to: settings)
    #expect(VaultIdentity.isSharedVault(vaultRoot: root) == shared, "\(text)")
  }
}
