import Foundation
import Testing
import PoutineMobileTestSupport
@testable import PoutineMobileCore

// Phase-0 S3 data-safety regressions for freeform paper (audit
// voice-drawing-paper.md P-H1, P-M12, capture/winding/layout findings).

private func titleRegion(_ id: String, group: String, text: String) -> DigitalInkRegion {
  DigitalInkRegion(
    id: id,
    groupId: group,
    groupType: .task,
    attribute: .title,
    strokeIds: ["s_\(id)"],
    extractedText: text,
    recognitionStatus: .recognized,
    updatedAt: Date(timeIntervalSince1970: 1_000)
  )
}

// MARK: - Linked rows survive their regions (P-H1)

@Test func linkedRowWhoseRegionsVanishedIsKept() {
  let linked = DigitalPaperRow(
    id: "rgroup_linked",
    type: .task,
    objectId: "task_linked",
    cells: [.title: HandwritingCell(recognizedText: "Keep me", status: .recognized)],
    savedObjectFields: ["title": "Keep me"]
  )
  let unlinked = DigitalPaperRow(id: "rgroup_draft", type: .task)
  let rows = digitalPageFreeformProjectedRows(
    regions: [titleRegion("r1", group: "rgroup_live", text: "Live")],
    existingRows: [linked, unlinked]
  )

  #expect(rows.map(\.id) == ["rgroup_live", "rgroup_linked"])
  #expect(rows[1] == linked)
}

@Test func duplicateExistingRowIdsDoNotCrashTheProjection() {
  let first = DigitalPaperRow(id: "rgroup_dup", type: .task, objectId: "task_first")
  let second = DigitalPaperRow(id: "rgroup_dup", type: .task, objectId: "task_second")
  let rows = digitalPageFreeformProjectedRows(
    regions: [titleRegion("r1", group: "rgroup_dup", text: "Dup")],
    existingRows: [first, second]
  )
  #expect(rows.map(\.id) == ["rgroup_dup"])
  #expect(rows[0].objectId == "task_first")
}

// MARK: - Lasso membership uses the non-zero winding rule

private func points(_ pairs: [(Double, Double)]) -> [DigitalInkPoint] {
  pairs.map { DigitalInkPoint(x: $0.0, y: $0.1, timestamp: Date(timeIntervalSince1970: 0)) }
}

@Test func lassoThatCirclesInkTwiceStillContainsIt() {
  // A natural "circle it twice" lasso: the same loop traced two times.
  // Even-odd counts two crossings and calls the ink outside.
  let square = [(0.0, 0.0), (100, 0), (100, 100), (0, 100)]
  let twice = points(square + square)
  #expect(digitalPagePointInsideBoundingPath(x: 50, y: 50, path: twice))
  #expect(!digitalPagePointInsideBoundingPath(x: 150, y: 50, path: twice))
}

@Test func selfOverlappingLassoKeepsTheOverlapInside() {
  // Two overlapping loops drawn in one direction: the overlap (60..100) has
  // winding number 2 and must stay inside.
  let path = points([(0, 0), (100, 0), (100, 100), (0, 100), (0, 0), (60, 0), (160, 0), (160, 100), (60, 100), (60, 0)])
  #expect(digitalPagePointInsideBoundingPath(x: 80, y: 50, path: path))
  #expect(digitalPagePointInsideBoundingPath(x: 30, y: 50, path: path))
  #expect(digitalPagePointInsideBoundingPath(x: 130, y: 50, path: path))
  #expect(!digitalPagePointInsideBoundingPath(x: 200, y: 50, path: path))
  let captured = digitalPageStrokeIdsInsideBoundingPath(
    boundingPath: path,
    strokes: [DigitalInkStroke(strokeId: "s_overlap", points: points([(70, 40), (80, 50), (90, 60)]))]
  )
  #expect(captured == ["s_overlap"])
}

// MARK: - Stable stroke ids (fingerprint ids broke on move / recolor)

private func observation(_ key: String) -> DigitalPaperStrokeObservation {
  DigitalPaperStrokeObservation(identityKey: key)
}

private func counter(prefix: String = "stroke_") -> () -> String {
  var next = 0
  return {
    next += 1
    return "\(prefix)\(next)"
  }
}

@Test func strokeIdsSurviveALassoMoveAndRecolor() {
  var table = DigitalPaperStrokeIdentityTable()
  let makeId = counter()
  let drawn = table.resolve([observation("k1"), observation("k2")], makeId: makeId)
  #expect(drawn.ids == ["stroke_1", "stroke_2"])
  #expect(drawn.newlyMintedIndices == [0, 1])

  // Lasso move / recolor: PencilKit changes transform and ink, so the old
  // fingerprint changes, but the transform-invariant identity key does not.
  let moved = table.resolve([observation("k1"), observation("k2")], makeId: makeId)
  #expect(moved.ids == ["stroke_1", "stroke_2"])
  #expect(moved.newlyMintedIndices.isEmpty)

  let region = DigitalInkRegion(id: "region_1", groupId: "rgroup_1", strokeIds: ["stroke_1", "stroke_2"])
  let pruned = digitalPageRegionsPruningMissingStrokes([region], liveStrokeIds: Set(moved.ids))
  #expect(pruned == [region])
}

@Test func strokeIdsFromASidecarWithoutIdentityKeysAreNotAdopted() {
  let persisted = [
    DigitalInkStroke(strokeId: "stroke_saved", identityKey: "k_saved"),
    DigitalInkStroke(strokeId: "legacy|fingerprint|id"),
  ]
  var table = DigitalPaperStrokeIdentityTable(persisted: persisted)
  let resolved = table.resolve(
    [observation("k_saved"), observation("k_legacy"), observation("k_new")],
    makeId: counter()
  )
  #expect(resolved.ids == ["stroke_saved", "stroke_1", "stroke_2"])
  #expect(!resolved.ids.contains("legacy|fingerprint|id"))
  #expect(resolved.newlyMintedIndices == [1, 2])
  #expect(table.resolve([observation("k_legacy")], makeId: counter()).ids == ["stroke_1"])
}

@Test func undoRestoringAnErasedStrokeReusesItsId() {
  var table = DigitalPaperStrokeIdentityTable()
  let makeId = counter()
  _ = table.resolve([observation("k1"), observation("k2")], makeId: makeId)
  _ = table.resolve([observation("k1")], makeId: makeId) // erase k2
  let restored = table.resolve([observation("k1"), observation("k2")], makeId: makeId)
  #expect(restored.ids == ["stroke_1", "stroke_2"])
  #expect(restored.newlyMintedIndices.isEmpty)
}

@Test func duplicatedStrokesGetDistinctIds() {
  var table = DigitalPaperStrokeIdentityTable()
  let makeId = counter()
  _ = table.resolve([observation("k1")], makeId: makeId)
  let pasted = table.resolve([observation("k1"), observation("k1")], makeId: makeId)
  #expect(pasted.ids == ["stroke_1", "stroke_2"])
  #expect(pasted.newlyMintedIndices == [1])
}

@Test func exportedStrokesCarryTheirIdentityKey() throws {
  let stroke = DigitalInkStroke(strokeId: "stroke_1", identityKey: "k1")
  let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(stroke)) as? [String: Any]
  #expect(json?["identityKey"] as? String == "k1")
  let legacy = try JSONSerialization.jsonObject(with: JSONEncoder().encode(DigitalInkStroke(strokeId: "s"))) as? [String: Any]
  #expect(legacy?["identityKey"] == nil)
}

// MARK: - Armed region capture consumes only a freshly drawn stroke

@Test func armedCaptureConsumesOnlyANewlyDrawnPencilStroke() {
  var table = DigitalPaperStrokeIdentityTable()
  let makeId = counter()
  let start = table.resolve([observation("k1"), observation("k2")], makeId: makeId)

  // Pencil draws the lasso outline: one new stroke, touch seen.
  let drawn = table.resolve([observation("k1"), observation("k2"), observation("k_outline")], makeId: makeId)
  #expect(digitalPageCaptureOutlineIndex(previousStrokeCount: start.ids.count, resolution: drawn, inkTouchSinceLastChange: true) == 2)

  // Lasso-moving existing ink while armed: nothing new, nothing consumed.
  let moved = table.resolve([observation("k1"), observation("k2")], makeId: makeId)
  #expect(digitalPageCaptureOutlineIndex(previousStrokeCount: 2, resolution: moved, inkTouchSinceLastChange: true) == nil)

  // Undo bringing an erased stroke back: count grows but the id is known.
  _ = table.resolve([observation("k1")], makeId: makeId)
  let undone = table.resolve([observation("k1"), observation("k2")], makeId: makeId)
  #expect(digitalPageCaptureOutlineIndex(previousStrokeCount: 1, resolution: undone, inkTouchSinceLastChange: true) == nil)

  // Paste from the edit menu: new stroke but no pencil touch.
  let pasted = table.resolve([observation("k1"), observation("k2"), observation("k2")], makeId: makeId)
  #expect(digitalPageCaptureOutlineIndex(previousStrokeCount: 2, resolution: pasted, inkTouchSinceLastChange: false) == nil)

  // Pixel eraser splitting a stroke in two: two new strokes, not a lasso.
  let split = table.resolve([observation("k1"), observation("k_left"), observation("k_right")], makeId: makeId)
  #expect(digitalPageCaptureOutlineIndex(previousStrokeCount: 2, resolution: split, inkTouchSinceLastChange: true) == nil)
}

@Test func strokesResolvedByOtherPassesStayNewUntilTheDrawingChangeAcknowledgesThem() {
  var table = DigitalPaperStrokeIdentityTable()
  let makeId = counter()
  _ = table.resolve([observation("k1")], makeId: makeId)
  // Recognition / autosave resolve the drawing before the delegate fires.
  let peek = table.resolve([observation("k1"), observation("k_outline")], acknowledgingNewStrokes: false, makeId: makeId)
  #expect(peek.newlyMintedIndices == [1])
  let change = table.resolve([observation("k1"), observation("k_outline")], makeId: makeId)
  #expect(change.newlyMintedIndices == [1])
  #expect(digitalPageCaptureOutlineIndex(previousStrokeCount: 1, resolution: change, inkTouchSinceLastChange: true) == 1)
  #expect(table.resolve([observation("k1"), observation("k_outline")], makeId: makeId).newlyMintedIndices.isEmpty)
}

// MARK: - Layout is locked once a sidecar exists (P-H5)

private func inkedGridSidecar(_ paperId: String) -> DigitalPaperInkDocument {
  DigitalPaperInkDocument(
    paperId: paperId,
    rows: [DigitalInkRow(id: "row_1", type: .task, startOffset: 0, endOffset: 88, height: 88, cells: [
      DigitalInkCell(key: .title, strokes: [DigitalInkStroke(strokeId: "s1", points: [DigitalInkPoint(x: 1, y: 1)])]),
    ])]
  )
}

@Test func editorLayoutFollowsTheRequestAndTomlUntilTheSidecarHasInk() {
  let emptyGrid = DigitalPaperInkDocument(paperId: "paper_x")
  let emptyFreeform = DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform)
  // Device report: new paper, Layout -> Freeform, Edit: the grid editor opened.
  #expect(digitalPaperEditorLayout(requestedLayout: .freeform, metadataLayout: "grid", sidecar: nil) == .freeform)
  #expect(digitalPaperEditorLayout(requestedLayout: .freeform, metadataLayout: nil, sidecar: nil) == .freeform)
  #expect(digitalPaperEditorLayout(requestedLayout: nil, metadataLayout: "freeform", sidecar: nil) == .freeform)
  // An empty sidecar inconsistent with the TOML (the stuck state) does not lock.
  #expect(digitalPaperEditorLayout(requestedLayout: nil, metadataLayout: "freeform", sidecar: emptyGrid) == .freeform)
  #expect(digitalPaperEditorLayout(requestedLayout: nil, metadataLayout: nil, sidecar: emptyFreeform) == .freeform)
  #expect(digitalPaperEditorLayout(requestedLayout: nil, metadataLayout: nil, sidecar: nil) == .grid)
  #expect(digitalPaperEditorLayout(requestedLayout: nil, metadataLayout: "bogus", sidecar: nil) == .grid)
  // Ink fixes the layout: never convert an inked sidecar.
  #expect(digitalPaperEditorLayout(requestedLayout: .freeform, metadataLayout: "freeform", sidecar: inkedGridSidecar("paper_x")) == .grid)
  #expect(!emptyGrid.hasContent)
  #expect(inkedGridSidecar("paper_x").hasContent)
  #expect(DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform, strokes: [DigitalInkStroke(strokeId: "s")]).hasContent)
}

private func paperVault(toml layout: String?, sidecar: DigitalPaperInkDocument?) throws -> DigitalPaperFileStore {
  PoutineMobileJSRuntime.install()
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-paper-layout-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: root.appendingPathComponent("paper"), withIntermediateDirectories: true)
  if let layout {
    try "format = \"poutine.paper.v1\"\nid = \"paper_x\"\nlayout = \"\(layout)\"\nrows = []\n"
      .write(to: root.appendingPathComponent("paper/paper_x.toml"), atomically: true, encoding: .utf8)
  }
  if let sidecar {
    try sidecar.encodedJSON().write(to: root.appendingPathComponent("paper/paper_x.ink.json"))
  }
  return DigitalPaperFileStore(repoPath: root)
}

@Test func pluginOpensTheFreeformEditorWhenTheTomlLayoutIsFreeform() throws {
  // Exactly the on-disk state from the device report: TOML freeform, empty v1 grid sidecar.
  let store = try paperVault(toml: "freeform", sidecar: DigitalPaperInkDocument(paperId: "paper_x"))
  #expect(store.editorLayout(paperId: "paper_x", requestedLayout: nil) == .freeform)
  #expect(try paperVault(toml: "grid", sidecar: nil).editorLayout(paperId: "paper_x", requestedLayout: .freeform) == .freeform)
  #expect(try paperVault(toml: "freeform", sidecar: inkedGridSidecar("paper_x")).editorLayout(paperId: "paper_x", requestedLayout: .freeform) == .grid)
}

@Test func gridEditorRefusesToWriteASidecarForAFreeformPage() async throws {
  let freeformPaper = try paperVault(toml: "freeform", sidecar: nil)
  await #expect(throws: DigitalPaperInkDocumentError.layoutMismatch(expected: .freeform, actual: .grid)) {
    try await freeformPaper.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x"))
  }
  #expect(!FileManager.default.fileExists(atPath: freeformPaper.inkURL(paperId: "paper_x").path))
  _ = try await freeformPaper.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform))

  let gridPaper = try paperVault(toml: "grid", sidecar: nil)
  await #expect(throws: DigitalPaperInkDocumentError.layoutMismatch(expected: .grid, actual: .freeform)) {
    try await gridPaper.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform))
  }

  // Inked grid sidecar under a freeform TOML: grid stays writable, freeform may not convert it.
  let inked = try paperVault(toml: "freeform", sidecar: inkedGridSidecar("paper_x"))
  _ = try await inked.saveInkDocument(inkedGridSidecar("paper_x"))
  await #expect(throws: DigitalPaperInkDocumentError.layoutMismatch(expected: .grid, actual: .freeform)) {
    try await inked.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform))
  }

  // Stuck state: an empty grid sidecar is replaced by the freeform editor.
  let stuck = try paperVault(toml: "freeform", sidecar: DigitalPaperInkDocument(paperId: "paper_x"))
  _ = try await stuck.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform))
  #expect(try stuck.loadInkDocument(paperId: "paper_x").layout == .freeform)
}

@Test func anEmptyInkSnapshotDoesNotReplaceStrokes() async throws {
  let inked = try paperVault(toml: "grid", sidecar: inkedGridSidecar("paper_x"))
  let before = try Data(contentsOf: inked.inkURL(paperId: "paper_x"))
  await #expect(throws: DigitalPaperInkDocumentError.emptyWouldEraseStrokes) {
    try await inked.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x"))
  }
  #expect(try Data(contentsOf: inked.inkURL(paperId: "paper_x")) == before)
  _ = try await inked.saveInkDocument(inkedGridSidecar("paper_x"))
  #expect(try inked.loadInkDocument(paperId: "paper_x").hasStrokes)

  let freeform = try paperVault(toml: "freeform", sidecar: DigitalPaperInkDocument(
    paperId: "paper_x",
    layout: .freeform,
    strokes: [DigitalInkStroke(strokeId: "s")]
  ))
  await #expect(throws: DigitalPaperInkDocumentError.emptyWouldEraseStrokes) {
    try await freeform.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform))
  }
  #expect(try freeform.loadInkDocument(paperId: "paper_x").strokes.map(\.strokeId) == ["s"])

  let region = try paperVault(toml: "freeform", sidecar: DigitalPaperInkDocument(
    paperId: "paper_x",
    layout: .freeform,
    regions: [DigitalInkRegion(id: "r", groupId: "g", strokeIds: ["s"])]
  ))
  await #expect(throws: DigitalPaperInkDocumentError.emptyWouldEraseStrokes) {
    try await region.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform))
  }
  #expect(try region.loadInkDocument(paperId: "paper_x").regions.map(\.strokeIds) == [["s"]])

  let linked = try paperVault(toml: "grid", sidecar: DigitalPaperInkDocument(
    paperId: "paper_x",
    rows: [DigitalInkRow(id: "r1", type: .task, objectId: "task_1", startOffset: 0, endOffset: 100, height: 88)]
  ))
  #expect(try linked.loadInkDocument(paperId: "paper_x").hasStrokes == false)
  let linkedBytes = try Data(contentsOf: linked.inkURL(paperId: "paper_x"))
  await #expect(throws: DigitalPaperInkDocumentError.emptyWouldEraseStrokes) {
    try await linked.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x"))
  }
  #expect(try Data(contentsOf: linked.inkURL(paperId: "paper_x")) == linkedBytes)

  // A sidecar that already exists is left alone, even when it has no strokes.
  let existingEmpty = try paperVault(toml: "grid", sidecar: DigitalPaperInkDocument(paperId: "paper_x"))
  let emptyBytes = try Data(contentsOf: existingEmpty.inkURL(paperId: "paper_x"))
  #expect(try await existingEmpty.saveInitialInkDocument(DigitalPaperInkDocument(paperId: "paper_x")) == nil)
  #expect(try Data(contentsOf: existingEmpty.inkURL(paperId: "paper_x")) == emptyBytes)

  // A new page with no sidecar still gets its empty document.
  let fresh = try paperVault(toml: nil, sidecar: nil)
  let created = try await fresh.saveInitialInkDocument(DigitalPaperInkDocument(paperId: "paper_x"))
  #expect(created == fresh.inkURL(paperId: "paper_x"))
  #expect(try fresh.loadInkDocument(paperId: "paper_x").hasContent == false)

  // The format-version check still wins over the empty-snapshot refusal.
  let future = try paperVault(toml: "grid", sidecar: nil)
  let futureURL = future.inkURL(paperId: "paper_x")
  try #"{"format":"poutine.paperInk.v3","paperId":"paper_x","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","strokes":[{"strokeId":"s"}]}"#
    .write(to: futureURL, atomically: true, encoding: .utf8)
  await #expect(throws: DigitalPaperInkDocumentError.unsupportedFormat("poutine.paperInk.v3")) {
    try await future.saveInkDocument(DigitalPaperInkDocument(paperId: "paper_x"))
  }
  #expect(try String(contentsOf: futureURL, encoding: .utf8).contains("poutine.paperInk.v3"))
}

@Test func aSidecarWithRowsThatAppearsAfterTheExistsCheckIsNotReplaced() async throws {
  let paper = try paperVault(toml: "grid", sidecar: nil)
  defer { try? FileManager.default.removeItem(at: paper.repoPath) }
  let linked = DigitalPaperInkDocument(
    paperId: "paper_x",
    rows: [DigitalInkRow(id: "r1", type: .task, objectId: "task_1", startOffset: 0, endOffset: 100, height: 88)]
  )
  let bytes = try linked.encodedJSON()
  let entered = OnceGate()
  let release = OnceGate()
  let blocker = paper.writeQueue.enqueue(.batch, source: .external) { _ in
    entered.open()
    await release.wait()
  }
  await entered.wait()
  _ = paper.writeQueue.enqueue(.batch, source: .external) { session in
    _ = try session.write(bytes, to: DigitalPaperInkDocument.sidecarPath(paperId: "paper_x"))
  }
  let initial = try paper.queuedSaveInitial(DigitalPaperInkDocument(paperId: "paper_x"))
  release.open()
  #expect(try await initial.value == nil)
  #expect(try await blocker.value == ())
  #expect(try paper.loadInkDocument(paperId: "paper_x").rows.first?.objectId == "task_1")
  #expect(try paper.loadInkDocument(paperId: "paper_x").hasStrokes == false)
}

@Test func layoutMismatchAutosaveRecoversOnceTheTomlMatches() async throws {
  PoutineMobileJSRuntime.install()
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-layout-recover-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: root.appendingPathComponent("paper"), withIntermediateDirectories: true)
  let toml = root.appendingPathComponent("paper/paper_x.toml")
  try "id = \"paper_x\"\nlayout = \"grid\"\n".write(to: toml, atomically: true, encoding: .utf8)
  let store = DigitalPaperFileStore(repoPath: root)
  let freeform = DigitalPaperInkDocument(paperId: "paper_x", layout: .freeform)
  do {
    _ = try await store.saveInkDocument(freeform)
    Issue.record("expected a layout mismatch while the TOML still says grid")
  } catch {
    #expect(digitalPageSaveFailureStatus(error) == "Waiting for layout…")
  }
  try "id = \"paper_x\"\nlayout = \"freeform\"\n".write(to: toml, atomically: true, encoding: .utf8)
  _ = try await store.saveInkDocument(freeform)
  #expect(digitalPageSaveFailureStatus(CocoaError(.fileWriteUnknown)) == "Save failed")
}
