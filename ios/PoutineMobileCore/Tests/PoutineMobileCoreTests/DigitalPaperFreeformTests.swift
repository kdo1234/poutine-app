import Foundation
import Testing
@testable import PoutineMobileCore

private func inkPoints(_ pairs: [(Double, Double)]) -> [DigitalInkPoint] {
  pairs.map { DigitalInkPoint(x: $0.0, y: $0.1, timestamp: Date(timeIntervalSince1970: 0)) }
}

private func stroke(_ id: String, _ pairs: [(Double, Double)]) -> DigitalInkStroke {
  DigitalInkStroke(strokeId: id, points: inkPoints(pairs))
}

private let squarePath = inkPoints([(0, 0), (100, 0), (100, 100), (0, 100)])

// MARK: - Lasso → region stroke-set capture

@Test func pointInPolygonMatchesSquareBounds() {
  #expect(digitalPagePointInsideBoundingPath(x: 50, y: 50, path: squarePath))
  #expect(!digitalPagePointInsideBoundingPath(x: 150, y: 50, path: squarePath))
  #expect(!digitalPagePointInsideBoundingPath(x: 50, y: -1, path: squarePath))
}

@Test func lassoCapturesStrokesWithMajorityOfPointsInside() {
  let inside = stroke("s_inside", [(10, 10), (20, 20), (30, 30)])
  let outside = stroke("s_outside", [(200, 200), (210, 210)])
  let straddlingMajorityIn = stroke("s_straddle_in", [(90, 50), (95, 50), (120, 50)])
  let straddlingMajorityOut = stroke("s_straddle_out", [(90, 50), (120, 50), (130, 50)])

  let captured = digitalPageStrokeIdsInsideBoundingPath(
    boundingPath: squarePath,
    strokes: [inside, outside, straddlingMajorityIn, straddlingMajorityOut]
  )

  #expect(captured == ["s_inside", "s_straddle_in"])
}

@Test func lassoWithDegeneratePathCapturesNothing() {
  let path = inkPoints([(0, 0), (10, 10)])
  #expect(digitalPageStrokeIdsInsideBoundingPath(boundingPath: path, strokes: [stroke("s", [(5, 5)])]).isEmpty)
}

@Test func boundingPathSimplificationDropsNearDuplicatePoints() {
  let dense = inkPoints((0...400).map { (Double($0) * 0.5, 0.0) })
  let simplified = digitalPageSimplifiedBoundingPath(dense, minimumPointDistance: 3, maximumPointCount: 128)
  #expect(simplified.count < dense.count)
  #expect(simplified.count <= 128)
  #expect(simplified.first == dense.first)
  #expect(simplified.last == dense.last)
}

@Test func boundingPathRectSpansAllPoints() {
  let rect = digitalPageBoundingPathRect(inkPoints([(10, 20), (110, 40), (60, 220)]))
  #expect(rect?.x == 10)
  #expect(rect?.y == 20)
  #expect(rect?.width == 100)
  #expect(rect?.height == 200)
}

// MARK: - Region membership maintenance

@Test func erasingStrokesRemovesThemFromRegionMembership() {
  let region = DigitalInkRegion(id: "region_a", groupId: "rgroup_a", strokeIds: ["s1", "s2", "s3"])
  let next = region.removingStrokeIds(["s2"])
  #expect(next.strokeIds == ["s1", "s3"])
  #expect(region.removingStrokeIds(["s9"]).strokeIds == ["s1", "s2", "s3"])
}

@Test func addingStrokeIdsDeduplicatesMembership() {
  let region = DigitalInkRegion(id: "region_a", groupId: "rgroup_a", strokeIds: ["s1"])
  let next = region.addingStrokeIds(["s1", "s2"])
  #expect(next.strokeIds == ["s1", "s2"])
}

// MARK: - HTR-target mapping for regions

@Test func regionRecognitionDecisionMatchesCellSemantics() {
  let fingerprintById = ["s1": "fp1", "s2": "fp2"]
  let region = DigitalInkRegion(id: "region_a", groupId: "rgroup_a", strokeIds: ["s1", "s2"])
  let fingerprint = region.textStrokeFingerprint(strokeFingerprintById: fingerprintById)
  #expect(fingerprint == digitalPageTextStrokeFingerprint(["fp1", "fp2"]))

  // New ink → run OCR, exactly like a dirty grid cell.
  let run = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(textFingerprints: ["fp2"]),
    currentTextFingerprints: ["fp1", "fp2"],
    lastRecognizedTextStrokeFingerprint: nil
  )
  #expect(run.shouldRunOCR)
  #expect(run.textStrokeFingerprint == fingerprint)

  // Same strokes already recognized → no re-run (stale-result rejection).
  let recognized = region.applyingRecognition(text: "hello", generatedText: "Hello", textStrokeFingerprint: fingerprint)
  let skip = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(textFingerprints: ["fp1"]),
    currentTextFingerprints: ["fp1", "fp2"],
    lastRecognizedTextStrokeFingerprint: recognized.lastRecognizedTextStrokeFingerprint
  )
  #expect(!skip.shouldRunOCR)
  #expect(!skip.shouldClearCell)

  // All member strokes erased → clear, like an emptied cell.
  let clear = digitalPageRecognitionDecision(
    change: DigitalPaperDirtyCellChange(removedFingerprints: ["fp1", "fp2"]),
    currentTextFingerprints: [],
    lastRecognizedTextStrokeFingerprint: recognized.lastRecognizedTextStrokeFingerprint
  )
  #expect(clear.shouldClearCell)
}

// MARK: - Group → row projection

private func region(
  _ id: String,
  group: String,
  type: DigitalPaperRowType = .task,
  attribute: DigitalRegionAttribute,
  text: String,
  generated: String? = nil
) -> DigitalInkRegion {
  DigitalInkRegion(
    id: id,
    groupId: group,
    groupType: type,
    attribute: attribute,
    strokeIds: ["s_\(id)"],
    extractedText: text,
    generatedText: generated,
    recognitionStatus: .recognized,
    updatedAt: Date(timeIntervalSince1970: 1_000)
  )
}

@Test func taskGroupProjectsAllAttributesOntoOneRow() throws {
  let calendar = Calendar(identifier: .gregorian)
  let anchor = try #require(calendar.date(from: DateComponents(year: 2026, month: 7, day: 6))) // a Monday
  let rows = digitalPageFreeformProjectedRows(
    regions: [
      region("r1", group: "rgroup_1", attribute: .title, text: "Ship freeform", generated: "Ship freeform."),
      region("r2", group: "rgroup_1", attribute: .assignee, text: "riley"),
      region("r3", group: "rgroup_1", attribute: .dueDate, text: "tomorrow"),
      region("r4", group: "rgroup_1", attribute: .urgent, text: "Y"),
    ],
    assigneeResolver: { $0 == "riley" ? "person_riley" : nil },
    currentDate: anchor,
    calendar: calendar
  )

  #expect(rows.count == 1)
  let row = rows[0]
  #expect(row.id == "rgroup_1")
  #expect(row.type == .task)
  #expect(row.cells[.title]?.recognizedText == "Ship freeform")
  #expect(row.cells[.title]?.generatedText == "Ship freeform.")
  #expect(row.assigneeId == "person_riley")
  #expect(row.dueDate == "2026-07-07")
  #expect(row.urgent)
}

@Test func noteGroupProjectsOnlyTitleBody() {
  let rows = digitalPageFreeformProjectedRows(regions: [
    region("r1", group: "rgroup_n", type: .note, attribute: .title, text: "Standup notes"),
    region("r2", group: "rgroup_n", type: .note, attribute: .body, text: "Discussed sync."),
    region("r3", group: "rgroup_n", type: .note, attribute: .urgent, text: "Y"),
  ])

  #expect(rows.count == 1)
  let row = rows[0]
  #expect(row.type == .note)
  #expect(row.cells[.title]?.recognizedText == "Standup notes")
  #expect(row.cells[.body]?.recognizedText == "Discussed sync.")
  #expect(row.cells[.urgent] == nil)
  #expect(!row.urgent)
}

@Test func sketchRegionsAndEmptyGroupsNeverProject() {
  let rows = digitalPageFreeformProjectedRows(regions: [
    region("r1", group: "rgroup_sketch", attribute: .sketch, text: ""),
  ])
  #expect(rows.isEmpty)
}

@Test func projectionPreservesGroupOrderAndObjectLinkage() {
  let existing = [
    DigitalPaperRow(id: "rgroup_b", type: .task, objectId: "task_123", savedObjectFields: ["title": "Old"]),
  ]
  let rows = digitalPageFreeformProjectedRows(
    regions: [
      region("r1", group: "rgroup_a", attribute: .title, text: "First"),
      region("r2", group: "rgroup_b", attribute: .title, text: "Second"),
    ],
    existingRows: existing
  )

  #expect(rows.map(\.id) == ["rgroup_a", "rgroup_b"])
  #expect(rows[0].objectId == nil)
  #expect(rows[1].objectId == "task_123")
  #expect(rows[1].savedObjectFields == ["title": "Old"])
}

@Test func multipleRegionsWithSameAttributeConcatenateText() {
  let rows = digitalPageFreeformProjectedRows(regions: [
    region("r1", group: "rgroup_a", type: .note, attribute: .body, text: "line one"),
    region("r2", group: "rgroup_a", type: .note, attribute: .body, text: "line two"),
    region("rt", group: "rgroup_a", type: .note, attribute: .title, text: "t"),
  ])
  #expect(rows[0].cells[.body]?.recognizedText == "line one\nline two")
}

@Test func createPayloadFlowsFromProjectedRowThroughExistingPipeline() {
  let rows = digitalPageFreeformProjectedRows(regions: [
    region("r1", group: "rgroup_a", attribute: .title, text: "Ship freeform", generated: "Ship freeform"),
    region("r2", group: "rgroup_a", attribute: .urgent, text: "Y"),
  ])
  let page = DigitalPaperPage(id: "paper_test", date: "2026-07-06", layout: .freeform, rows: rows)
  let fields = page.createPayloadFields(for: rows[0])
  #expect(fields["title"] == "Ship freeform")
  #expect(fields["urgent"] == "true")
  #expect(page.createPayloadValidationError(for: rows[0]) == nil)
}

// MARK: - One page-ink format

@Test func freeformInkDocumentRoundTrips() throws {
  let regionValue = DigitalInkRegion(
    id: "region_a",
    groupId: "rgroup_a",
    groupType: .task,
    attribute: .title,
    strokeIds: ["s1"],
    boundingPath: squarePath,
    extractedText: "hello",
    generatedText: "Hello",
    recognitionStatus: .recognized,
    lastRecognizedTextStrokeFingerprint: "text-v1:fp1",
    updatedAt: Date(timeIntervalSince1970: 1_000)
  )
  let document = DigitalPaperInkDocument(
    paperId: "paper_free",
    layout: .freeform,
    strokes: [stroke("s1", [(1, 1), (2, 2)])],
    regions: [regionValue]
  )
  #expect(document.format == DigitalPaperInkDocument.format)

  let decoded = try DigitalPaperInkDocument.decodeJSON(document.encodedJSON())
  #expect(decoded.format == DigitalPaperInkDocument.format)
  #expect(decoded.layout == .freeform)
  #expect(decoded.strokes.count == 1)
  #expect(decoded.regions == [regionValue])
  #expect(decoded.page().layout == .freeform)
  #expect(decoded.page().regions == [regionValue])
}

@Test func gridInkDocumentOmitsFreeformKeys() throws {
  let document = DigitalPaperInkDocument(paperId: "paper_grid")
  #expect(document.format == DigitalPaperInkDocument.format)

  let json = try JSONSerialization.jsonObject(with: document.encodedJSON()) as? [String: Any]
  #expect(json?["layout"] as? String == DigitalPaperLayout.grid.rawValue)
  #expect(json?["format"] as? String == DigitalPaperInkDocument.format)
  #expect(json?["strokes"] == nil)
  #expect(json?["regions"] == nil)
  #expect(json?["tableLayout"] != nil)

  let decoded = try DigitalPaperInkDocument.decodeJSON(document.encodedJSON())
  #expect(decoded.layout == .grid)
  #expect(decoded.regions.isEmpty)
}

@Test func sidecarPaperIdAndRowIdKeysAreNotRead() {
  let paperIdOnly = """
  {
    "format": "poutine.paperInk.v2",
    "paperId": "paper_old",
    "createdAt": "2025-01-01T00:00:00Z",
    "updatedAt": "2025-01-01T00:00:00Z",
    "rows": []
  }
  """.utf8Data
  #expect(throws: DecodingError.self) {
    try DigitalPaperInkDocument.decodeJSON(paperIdOnly)
  }

  let rowIdOnly = """
  {
    "format": "poutine.paperInk.v2",
    "paperId": "paper_old",
    "createdAt": "2025-01-01T00:00:00Z",
    "updatedAt": "2025-01-01T00:00:00Z",
    "rows": [{ "rowId": "row_1", "type": "task", "startOffset": 0, "endOffset": 44, "height": 44 }]
  }
  """.utf8Data
  #expect(throws: DecodingError.self) {
    try DigitalPaperInkDocument.decodeJSON(rowIdOnly)
  }
}

@Test func retiredPaperInkFormatsAreRefused() throws {
  for retired in ["poutine.paperInk.v1", "poutine.paperInk.v1"] {
    let retiredJSON = """
    {
      "format": "\(retired)",
      "pageId": "paper_old",
      "createdAt": "2025-01-01T00:00:00Z",
      "updatedAt": "2025-01-01T00:00:00Z",
      "headerCells": [],
      "rows": []
    }
    """.utf8Data
    #expect(throws: DigitalPaperInkDocumentError.unsupportedFormat(retired)) {
      try DigitalPaperInkDocument.decodeJSON(retiredJSON)
    }
  }
}

@Test func unknownFutureFormatIsRefused() throws {
  let futureJSON = """
  {
    "format": "poutine.paperInk.v3",
    "pageId": "paper_future",
    "createdAt": "2025-01-01T00:00:00Z",
    "updatedAt": "2025-01-01T00:00:00Z"
  }
  """.utf8Data
  #expect(throws: DigitalPaperInkDocumentError.unsupportedFormat("poutine.paperInk.v3")) {
    try DigitalPaperInkDocument.decodeJSON(futureJSON)
  }
}

@Test func freeformPaperInkDocumentCarriesRegionsAndStrokes() {
  let page = DigitalPaperPage(
    id: "paper_free",
    date: "2026-07-06",
    layout: .freeform,
    regions: [DigitalInkRegion(id: "region_a", groupId: "rgroup_a")]
  )
  let document = page.inkDocument(freeformStrokes: [stroke("s1", [(0, 0), (5, 5)])])
  #expect(document.format == DigitalPaperInkDocument.format)
  #expect(document.layout == .freeform)
  #expect(document.regions.count == 1)
  #expect(document.strokes.count == 1)
}

@Test func compactionSimplifiesPageLevelStrokes() {
  let dense = stroke("s1", (0...600).map { (Double($0) * 0.5, 0.0) })
  let document = DigitalPaperInkDocument(paperId: "paper_free", layout: .freeform, strokes: [dense])
  let compacted = document.compacted()
  #expect(compacted.strokes[0].points.count < dense.points.count)
}

@Test func paperPageDecodesLegacyEncodingWithoutLayoutOrRegions() throws {
  var page = DigitalPaperPage(id: "paper_old", date: "2025-01-01")
  page.rows = [DigitalPaperRow(id: "row_1", type: .task)]
  let encoder = JSONEncoder()
  encoder.dateEncodingStrategy = .iso8601
  var json = try #require(JSONSerialization.jsonObject(with: encoder.encode(page)) as? [String: Any])
  json.removeValue(forKey: "layout")
  json.removeValue(forKey: "regions")
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = .iso8601
  let decoded = try decoder.decode(DigitalPaperPage.self, from: JSONSerialization.data(withJSONObject: json))
  #expect(decoded.layout == .grid)
  #expect(decoded.regions.isEmpty)
  #expect(decoded.rows.count == 1)
}

private extension String {
  var utf8Data: Data { Data(utf8) }
}
