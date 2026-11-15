import Foundation
import Testing
@testable import PoutineMobileCore
import PoutineSyncCore

// Audit P-M1: nothing stopped a build from overwriting paper ink written in a
// format it does not understand. shared/contracts/vault-format.json.

private let sharedContract = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent()
  .appendingPathComponent("shared/contracts/vault-format.json")

private func temporaryVault() throws -> URL {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-vault-format-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  return url
}

private func write(_ text: String, to relativePath: String, in root: URL) throws {
  let url = root.appendingPathComponent(relativePath)
  try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  try text.write(to: url, atomically: true, encoding: .utf8)
}

@Test func vaultFormatConstantsMatchTheSharedContract() throws {
  let json = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: sharedContract)) as? [String: Any])
  #expect(json["path"] as? String == PoutineVaultFormatMarker.relativePath)
  #expect(json["format"] as? String == PoutineVaultFormatMarker.currentFormat)
  #expect(Set(json["understoodFormats"] as? [String] ?? []) == PoutineVaultFormatMarker.understoodFormats)
  #expect(PoutineVaultFormatMarker.understoodFormats == DigitalPaperInkDocument.supportedFormats)
  let example = try JSONSerialization.data(withJSONObject: try #require(json["example"]))
  let marker = PoutineVaultFormatMarker.decode(example)
  #expect(marker.unsupportedRequirements(appVersion: "0.1.0").isEmpty)
}

@Test func markerRequirementsThisBuildDoesNotUnderstandAreReported() throws {
  let newer = PoutineVaultFormatMarker.decode(Data(#"{"format":"poutine.vaultFormat.v2","requiredFormats":["poutine.paperInk.v2","poutine.paperInk.v3"]}"#.utf8))
  #expect(newer.unsupportedRequirements(appVersion: "0.1.0") == ["poutine.paperInk.v3"])
  let futureMarker = PoutineVaultFormatMarker.decode(Data(#"{"format":"poutine.vaultFormat.v3"}"#.utf8))
  #expect(futureMarker.unsupportedRequirements(appVersion: "0.1.0") == ["poutine.vaultFormat.v3"])
  let newerApp = PoutineVaultFormatMarker.decode(Data(#"{"format":"poutine.vaultFormat.v2","minAppVersion":"0.10.2"}"#.utf8))
  #expect(newerApp.unsupportedRequirements(appVersion: "0.9.9") == ["app 0.10.2"])
  #expect(newerApp.unsupportedRequirements(appVersion: "0.10.2").isEmpty)
}

@Test func saveRefusesToOverwriteASidecarWrittenInANewerFormat() async throws {
  let root = try temporaryVault()
  let future = #"{"format":"poutine.paperInk.v3","paperId":"paper_future","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}"#
  try write(future, to: "paper/paper_future.ink.json", in: root)
  let store = DigitalPaperFileStore(repoPath: root)
  await #expect(throws: DigitalPaperInkDocumentError.unsupportedFormat("poutine.paperInk.v3")) {
    try await store.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_future"))
  }
  #expect(try String(contentsOf: root.appendingPathComponent("paper/paper_future.ink.json"), encoding: .utf8) == future)
}

@Test func saveRefusesWhenTheVaultMarkerRequiresANewerFormat() async throws {
  let root = try temporaryVault()
  try write(#"{"format":"poutine.vaultFormat.v2","requiredFormats":["poutine.paperInk.v3"]}"#, to: PoutineVaultFormatMarker.relativePath, in: root)
  let store = DigitalPaperFileStore(repoPath: root)
  await #expect(throws: VaultFormatUpdateRequired(requirements: ["poutine.paperInk.v3"])) {
    try await store.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_blocked"))
  }
  #expect(!FileManager.default.fileExists(atPath: store.inkURL(paperId: "paper_blocked").path))
}

@Test func writingAPageSidecarStampsTheOneInkFormat() async throws {
  let root = try temporaryVault()
  let store = DigitalPaperFileStore(repoPath: root)
  _ = try await store.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_grid"))
  let gridMarker = try #require(try PoutineVaultFormatMarker.load(repoPath: root))
  #expect(gridMarker.format == PoutineVaultFormatMarker.currentFormat)
  #expect(gridMarker.requiredFormats == [DigitalPaperInkDocument.format])

  _ = try await store.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_free", layout: .freeform))
  let marker = try #require(try PoutineVaultFormatMarker.load(repoPath: root))
  #expect(marker.requiredFormats == [DigitalPaperInkDocument.format])
}

// IN10 (D8): opening a vault. The cases are shared with src/domain/vaultFormat.test.ts.
private struct OpenCases: Decodable {
  struct Case: Decodable {
    var name: String
    var marker: String?
    var appVersion: String?
    var expect: String
    var formats: [String]?
  }

  var readOnlyMessage: String
  var refusedMessage: String
  struct MarkerBytes: Decodable {
    var name: String
    var marker: PoutineVaultFormatMarker
    var text: String
  }

  var stampedMarker: String
  var cases: [Case]
  var markerBytes: [MarkerBytes]
}

private func openCases() throws -> OpenCases {
  let url = sharedContract.deletingLastPathComponent().appendingPathComponent("fixtures/vault-format-open-cases.json")
  return try JSONDecoder().decode(OpenCases.self, from: Data(contentsOf: url))
}

@Test func vaultOpenFormatFollowsEverySharedCase() throws {
  let contract = try openCases()
  #expect(VaultOpenFormat.refusedMessage == contract.refusedMessage)
  #expect(VaultOpenFormat.readOnlyMessage(["a", "b"]) == contract.readOnlyMessage.replacingOccurrences(of: "{formats}", with: "a, b"))
  #expect(String(decoding: VaultOpenFormat.stampedMarkerData, as: UTF8.self) == contract.stampedMarker)
  #expect(contract.cases.count >= 10)
  for entry in contract.cases {
    let state = VaultOpenFormat.of(markerData: entry.marker.map { Data($0.utf8) }, appVersion: entry.appVersion)
    switch entry.expect {
    case "writable": #expect(state == .writable(stamp: entry.marker == nil), "\(entry.name)")
    case "read-only": #expect(state == .readOnly(formats: entry.formats ?? []), "\(entry.name)")
    default: #expect(state == .refused, "\(entry.name)")
    }
  }
}

/// One marker encoding for every writer (the open stamp, VaultFormatGate.stamp, the paper
/// writer's `requiring`), byte for byte what the TS writer writes for the same marker.
@Test func everyMarkerIsWrittenAsTheSharedBytes() throws {
  let contract = try openCases()
  #expect(contract.markerBytes.count >= 4)
  for entry in contract.markerBytes {
    #expect(String(decoding: entry.marker.encodedJSON(), as: UTF8.self) == entry.text, "\(entry.name)")
  }
  #expect(String(decoding: VaultOpenFormat.stampedMarkerData, as: UTF8.self) == contract.markerBytes.first?.text)
}

@Test func aVaultOfANewerFormatOpensReadOnlyAndRefusesEveryFileWrite() async throws {
  let root = try temporaryVault()
  defer { try? FileManager.default.removeItem(at: root) }
  try write(#"{"format":"poutine.vaultFormat.v2","requiredFormats":["poutine.future.v9"]}"#, to: PoutineVaultFormatMarker.relativePath, in: root)

  let banner = try await MobileVaultFormatOpen.open(root: root, appVersion: "0.1.0")

  #expect(banner == VaultOpenFormat.readOnlyMessage(["poutine.future.v9"]))
  await #expect(throws: VaultReadOnlyError(message: banner ?? "")) {
    try await VaultWriteQueue.forVault(root).perform(.write, source: .localNative) { try $0.writeText("x", to: "notes/a.md") }
  }
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("notes/a.md").path))
  #expect(throws: VaultFormatUpdateRequired(requirements: ["poutine.future.v9"])) { try VaultFormatGate.checkWrites(repoPath: root, appVersion: "0.1.0") }
}

@Test func aVaultOfAnOlderFormatDoesNotOpen() async throws {
  let root = try temporaryVault()
  defer { try? FileManager.default.removeItem(at: root) }
  try write(#"{"format":"poutine.vaultFormat.v1"}"#, to: PoutineVaultFormatMarker.relativePath, in: root)
  await #expect(throws: VaultOpenRefusedError()) {
    _ = try await MobileVaultFormatOpen.open(root: root)
  }
}

@Test func aVaultWithoutAMarkerGetsThisBuildsAndStaysWritable() async throws {
  let root = try temporaryVault()
  defer { try? FileManager.default.removeItem(at: root) }
  #expect(try await MobileVaultFormatOpen.open(root: root) == nil)
  #expect(try Data(contentsOf: PoutineVaultFormatMarker.markerURL(repoPath: root)) == VaultOpenFormat.stampedMarkerData)
  #expect(try await MobileVaultFormatOpen.open(root: root) == nil)
  try await VaultWriteQueue.forVault(root).perform(.write, source: .localNative) { _ = try $0.writeText("x", to: "notes/a.md") }
}
