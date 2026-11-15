import CoreGraphics
import Foundation
import Testing
@testable import PoutineMobileCore

// P1: dirty-flag autosave, thumbnail sizing, measured compact sidecar writes.

private func squarePath(_ x: Double, _ y: Double, _ size: Double) -> [DigitalInkPoint] {
  [
    DigitalInkPoint(x: x, y: y),
    DigitalInkPoint(x: x + size, y: y),
    DigitalInkPoint(x: x + size, y: y + size),
    DigitalInkPoint(x: x, y: y + size),
  ]
}

private func line(_ id: String, fromX x: Double, y: Double, count: Int = 10) -> DigitalInkStroke {
  DigitalInkStroke(strokeId: id, points: (0..<count).map { DigitalInkPoint(x: x + Double($0) * 2, y: y) })
}

private func region(_ id: String, group: String = "g1", attribute: DigitalRegionAttribute = .title, status: HandwritingRecognitionStatus = .idle, text: String = "") -> DigitalInkRegion {
  DigitalInkRegion(
    id: id,
    groupId: group,
    attribute: attribute,
    strokeIds: ["s_\(id)"],
    boundingPath: squarePath(0, 0, 50),
    extractedText: text,
    recognitionStatus: status
  )
}

// MARK: - Dirty-flag autosave

@Test func autosaveWritesOnlyWhenSomethingChanged() {
  var state = DigitalPaperAutosaveState(thumbnailExists: true)
  #expect(state.pendingSave(final: false) == nil)
  #expect(state.pendingSave(final: true) == nil)
  state.markDirty(ink: true)
  let save = try? #require(state.pendingSave(final: false))
  #expect(save?.writeThumbnail == false)
  // An edit lands while the save is in flight: still dirty afterwards.
  state.markDirty(ink: false)
  if let save { state.didSave(save) }
  #expect(state.isDirty)
  let final = state.pendingSave(final: true)
  #expect(final?.writeThumbnail == true)
  if let final { state.didSave(final) }
  #expect(!state.isDirty)
  #expect(state.pendingSave(final: true) == nil)
}

@Test func autosaveWritesAMissingThumbnailOnTheFinalSaveOnly() {
  var state = DigitalPaperAutosaveState(thumbnailExists: false)
  #expect(state.pendingSave(final: false) == nil)
  let final = state.pendingSave(final: true)
  #expect(final?.writeThumbnail == true)
  #expect(final?.writeSidecar == false)
  if let final { state.didSave(final) }
  #expect(state.pendingSave(final: true) == nil)
  // Region-only edits never re-render the thumbnail.
  state.markDirty(ink: false)
  #expect(state.pendingSave(final: true)?.writeThumbnail == false)
}

@Test func thumbnailRenderRectCapsTheLongSide() {
  let plan = try? #require(digitalPageThumbnailRenderPlan(inkBounds: CGRect(x: 100, y: 50, width: 2984, height: 984)))
  #expect(plan?.rect == CGRect(x: 92, y: 42, width: 3000, height: 1000))
  #expect(plan?.scale == 512.0 / 3000.0)
  #expect(digitalPageThumbnailRenderPlan(inkBounds: CGRect(x: 0, y: 0, width: 100, height: 40))?.scale == 1)
  #expect(digitalPageThumbnailRenderPlan(inkBounds: .null) == nil)
}

// MARK: - Sidecar write measures the bytes it wrote

@Test func measuredSaveReportsTheWrittenSizeAndWritesFreeformCompactly() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("p1-measured-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: root) }
  let store = DigitalPaperFileStore(repoPath: root)
  let document = DigitalPaperInkDocument(
    paperId: "paper_measured",
    layout: .freeform,
    strokes: [line("s1", fromX: 0, y: 0, count: 40)],
    regions: [region("r1")]
  )
  let saved = try await store.saveInkDocumentMeasured(document)
  let written = try Data(contentsOf: saved.url)
  #expect(saved.byteCount == written.count)
  #expect(saved.sizeWarning == nil)
  #expect(!written.contains(UInt8(ascii: "\n")))
  #expect(try DigitalPaperInkDocument.decodeJSON(written).encodedJSON() == written)
  #expect(store.existingSidecarFormat(at: saved.url) == DigitalPaperInkDocument.format)
  // Grid sidecars keep their pretty, pre-freeform bytes.
  let grid = DigitalPaperInkDocument(paperId: "paper_grid")
  #expect(try grid.encodedJSON().contains(UInt8(ascii: "\n")))
}

@Test func idleInkPageHasNothingToSave() {
  let rows = [DigitalPaperRow(id: "g2", type: .note, objectId: "note_1")]
  let idle = digitalPageHasUnsavedInk(drawing: 1, baseDrawing: 1, headerDrawing: 2, baseHeaderDrawing: 2, rows: rows, baseRows: rows, headerCells: [:], baseHeaderCells: [:])
  #expect(!idle)
  #expect(digitalPageHasUnsavedInk(drawing: 3, baseDrawing: 1, headerDrawing: 2, baseHeaderDrawing: 2, rows: rows, baseRows: rows, headerCells: [:], baseHeaderCells: [:]))
  #expect(digitalPageHasUnsavedInk(drawing: 1, baseDrawing: 1, headerDrawing: 3, baseHeaderDrawing: 2, rows: rows, baseRows: rows, headerCells: [:], baseHeaderCells: [:]))
  #expect(digitalPageHasUnsavedInk(drawing: 1, baseDrawing: 1, headerDrawing: 2, baseHeaderDrawing: 2, rows: [], baseRows: rows, headerCells: [:], baseHeaderCells: [:]))
  // Recognition-only change: the ink is the same but a header cell gained recognized text.
  var recognized = HandwritingCell()
  recognized.recognizedText = "Monday"
  #expect(digitalPageHasUnsavedInk(drawing: 1, baseDrawing: 1, headerDrawing: 2, baseHeaderDrawing: 2, rows: rows, baseRows: rows, headerCells: [.date: recognized], baseHeaderCells: [:]))
}
