import Foundation
import Testing
@testable import PoutineMobileCore

// Swift half of shared/contracts/paper-editor: the same fixtures the TS
// contract test (src/platform/poutinePaperEditorContract.test.ts) asserts.

private let contractDirectory = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineMobileCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineMobileCore
  .deletingLastPathComponent() // ios
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/paper-editor")

private func fixture(_ name: String) throws -> [String: Any] {
  let data = try Data(contentsOf: contractDirectory.appendingPathComponent(name))
  return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
}

private func payload(_ name: String) throws -> [String: Any] {
  try #require(try fixture(name)["payload"] as? [String: Any])
}

private func jsonEqual(_ lhs: Any, _ rhs: Any) throws -> Bool {
  let options: JSONSerialization.WritingOptions = [.sortedKeys]
  return try JSONSerialization.data(withJSONObject: lhs, options: options)
    == JSONSerialization.data(withJSONObject: rhs, options: options)
}

private let fixtureDate = Date(timeIntervalSince1970: 1_767_225_600) // 2026-01-01T00:00:00Z

@Test func bridgeContractNamesMatchSharedFixture() throws {
  let contract = try fixture("contract.json")
  #expect(contract["jsName"] as? String == PaperEditorBridgeContract.jsName)
  #expect(contract["webKitHandler"] as? String == PaperEditorBridgeContract.webKitHandlerName)
  #expect(contract["idKey"] as? String == PaperEditorBridgeContract.idKey)
  #expect(contract["legacyIdKey"] == nil)
  #expect(contract["methods"] as? [String] == PaperEditorBridgeContract.methodNames)
  #expect(contract["events"] as? [String] == PaperEditorBridgeContract.eventNames)
  #expect(contract["windowEventPrefix"] as? String == PaperEditorBridgeContract.windowEventPrefix)
  #expect(contract["webKitActions"] as? [String] == PaperEditorBridgeContract.webKitActions)
}

@Test func bridgeDecodesTheJavaScriptPersonAcknowledgements() throws {
  let created = try fixture("request.markPersonCreated.json")
  var createdBody = try payload("request.markPersonCreated.json")
  createdBody["action"] = created["webKitAction"]
  #expect(PaperEditorBridgeContract.WebKitMessage(body: createdBody) == .personCreated(PaperEditorBridgeContract.PersonCreatedAck(
    paperId: "paper_contract_grid",
    rowId: "row_contract_1",
    personId: "person_contract_new"
  )))

  let failed = try fixture("request.markPersonCreateFailed.json")
  var failedBody = try payload("request.markPersonCreateFailed.json")
  failedBody["action"] = failed["webKitAction"]
  #expect(PaperEditorBridgeContract.WebKitMessage(body: failedBody) == .personCreateFailed(PaperEditorBridgeContract.PersonCreateFailedAck(
    paperId: "paper_contract_grid",
    rowId: "row_contract_1",
    personId: "person_contract_new",
    errorMessage: "The vault could not be written."
  )))

  // A person acknowledgement without the person id is refused (the row would name nobody).
  createdBody["personId"] = ""
  #expect(PaperEditorBridgeContract.WebKitMessage(body: createdBody) == nil)
}

@Test func bridgeDecodesTheJavaScriptOpenMessage() throws {
  let body = try payload("request.open.json")
  let message = try #require(PaperEditorBridgeContract.WebKitMessage(body: body))
  #expect(message == .open(PaperEditorBridgeContract.OpenRequest(
    paperId: "paper_contract_grid",
    title: "Contract grid",
    mode: "edit",
    currentUserId: "person_contract_me",
    layout: .grid,
    modelId: "mlx-community/Qwen3.5-2B-4bit"
  )))
  let result = try #require(try fixture("request.open.json")["result"] as? [String: Any])
  #expect(try jsonEqual(PaperEditorBridgeContract.openResult(paperId: "paper_contract_grid", canEdit: true), result))
}

@Test func bridgeDecodesTheJavaScriptRowAcknowledgements() throws {
  let created = try fixture("request.markRowCreated.json")
  var createdBody = try payload("request.markRowCreated.json")
  createdBody["action"] = created["webKitAction"]
  #expect(PaperEditorBridgeContract.WebKitMessage(body: createdBody) == .rowCreated(PaperEditorBridgeContract.RowCreatedAck(
    paperId: "paper_contract_free",
    rowId: "rgroup_contract_1",
    objectId: "task_contract_1",
    fields: ["title": "Ship it"]
  )))

  let failed = try fixture("request.markRowCreateFailed.json")
  var failedBody = try payload("request.markRowCreateFailed.json")
  failedBody["action"] = failed["webKitAction"]
  #expect(PaperEditorBridgeContract.WebKitMessage(body: failedBody) == .rowCreateFailed(PaperEditorBridgeContract.RowCreateFailedAck(
    paperId: "paper_contract_free",
    rowId: "rgroup_contract_1",
    errorMessage: "Title is required."
  )))
}

@Test func bridgeNoLongerAcceptsTheOldPageIdKeyInbound() throws {
  // PROD-2: JS and native ship together; `paperId` is the only key.
  var body = try payload("request.open.json")
  body["pageId"] = body.removeValue(forKey: "paperId")
  #expect(PaperEditorBridgeContract.OpenRequest(body: body) == nil)
  #expect(PaperEditorBridgeContract.OpenRequest(body: ["paperId": ""]) == nil)
}

@Test func bridgeKeepsTheVaultRootACallNames() throws {
  var openBody = try payload("request.open.json")
  openBody["root"] = "/vaults/other"
  #expect(PaperEditorBridgeContract.OpenRequest(body: openBody)?.root == "/vaults/other")
  #expect(PaperEditorBridgeContract.OpenRequest(body: ["paperId": "paper_contract_grid", "root": ""])?.root == nil)
  var createBody = try payload("request.createPage.json")
  createBody["root"] = "/vaults/other"
  #expect(PaperEditorBridgeContract.CreatePageRequest(body: createBody)?.root == "/vaults/other")
}

@Test func bridgeDecodesCreatePageAndThumbnailRequests() throws {
  let create = try #require(PaperEditorBridgeContract.CreatePageRequest(body: try payload("request.createPage.json")))
  #expect(create == PaperEditorBridgeContract.CreatePageRequest(paperId: "paper_contract_free", date: "2026-01-01", name: "Contract freeform", layout: .freeform))
  let createResult = try #require(try fixture("request.createPage.json")["result"] as? [String: Any])
  #expect(try jsonEqual(PaperEditorBridgeContract.createPageResult(paperId: "paper_contract_free", updatedAt: fixtureDate), createResult))
  #expect(PaperEditorBridgeContract.paperId(in: try payload("request.exportThumbnail.json")) == "paper_contract_grid")
}

@Test func bridgeEventsMatchSharedFixtures() throws {
  let warning = try #require(DigitalPaperSizeWarning(byteCount: DigitalPaperInkDocument.warningByteThreshold))
  #expect(try jsonEqual(
    PaperEditorBridgeContract.paperSavedEvent(paperId: "paper_contract_free", updatedAt: fixtureDate, relatedTaskIds: ["task_contract_1"], relatedNoteIds: [], sizeWarning: warning, inkDocument: nil),
    try payload("event.paperSaved.json")
  ))
  #expect(try jsonEqual(
    PaperEditorBridgeContract.recognitionUpdatedEvent(paperId: "paper_contract_free", rowId: "rgroup_contract_1", cellKey: "title", status: .recognizing, phase: .htr, text: "Ship it", errorMessage: "Vision failed."),
    try payload("event.recognitionUpdated.json")
  ))
  #expect(try jsonEqual(
    PaperEditorBridgeContract.rowCreateRequestedEvent(paperId: "paper_contract_free", rowId: "rgroup_contract_1", rowType: .task, objectId: "task_contract_1", fields: ["title": "Ship it"]),
    try payload("event.paperRowCreateRequested.json")
  ))
  #expect(try jsonEqual(
    PaperEditorBridgeContract.personCreatedEvent(paperId: "paper_contract_grid", rowId: "row_contract_1", personId: "person_contract_new", firstName: "Contract", lastName: "Person"),
    try payload("event.paperPersonCreated.json")
  ))
  #expect(try jsonEqual(PaperEditorBridgeContract.paperClosedEvent(paperId: "paper_contract_grid"), try payload("event.paperClosed.json")))
}

@Test func paperSavedEventEmbedsTheSidecarEncoding() throws {
  let sidecar = try Data(contentsOf: contractDirectory.appendingPathComponent("sidecar.freeform-v2.json"))
  let document = try DigitalPaperInkDocument.decodeJSON(sidecar)
  let event = PaperEditorBridgeContract.paperSavedEvent(paperId: document.paperId, updatedAt: fixtureDate, relatedTaskIds: [], relatedNoteIds: [], sizeWarning: nil, inkDocument: document)
  #expect(try jsonEqual(try #require(event["inkDocument"]), try JSONSerialization.jsonObject(with: sidecar)))
}

@Test func sidecarFixturesAreTheSwiftEncoding() throws {
  for name in ["sidecar.grid-v1.json", "sidecar.freeform-v2.json"] {
    let data = try Data(contentsOf: contractDirectory.appendingPathComponent(name))
    let document = try DigitalPaperInkDocument.decodeJSON(data)
    #expect(try jsonEqual(try JSONSerialization.jsonObject(with: document.encodedJSON()), try JSONSerialization.jsonObject(with: data)))
  }
}

@Test func sidecarDecoderRefusesPaperIdAndRowIdSpellings() throws {
  var json = try fixture("sidecar.freeform-v2.json")
  json["paperId"] = json.removeValue(forKey: "pageId")
  var rows = try #require(json["rows"] as? [[String: Any]])
  rows[0]["rowId"] = rows[0].removeValue(forKey: "id")
  json["rows"] = rows
  #expect(throws: DecodingError.self) {
    try DigitalPaperInkDocument.decodeJSON(JSONSerialization.data(withJSONObject: json))
  }
}

@Test func bridgeContractRefusesPaperIdsThatAreNotSafePathComponents() {
  // The id names files (paper/<id>.toml, .pkdrawing): the WebView is untrusted.
  for bad in ["../../etc/passwd", "a/b", "paper_1.toml", ".."] {
    #expect(PaperEditorBridgeContract.paperId(in: ["paperId": bad]) == nil, "\(bad)")
    #expect(PaperEditorBridgeContract.OpenRequest(body: ["paperId": bad]) == nil, "\(bad)")
    #expect(PaperEditorBridgeContract.hasUnsafePaperId(in: { ["paperId": bad][$0] }), "\(bad)")
  }
  #expect(PaperEditorBridgeContract.paperId(in: ["paperId": "paper_abc123"]) == "paper_abc123")
  #expect(!PaperEditorBridgeContract.hasUnsafePaperId(in: { ["paperId": "paper_abc123"][$0] }))
  #expect(!PaperEditorBridgeContract.hasUnsafePaperId(in: { _ in nil }))
}
