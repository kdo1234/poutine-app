import XCTest
@testable import PoutineGitCore

final class ConflictResolverPropertyTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  func testStructuredMergeIsOrientationIndependentForIndependentFieldEdits() {
    let values = [
      ("title", "\"Local\"", "status", "\"Done\""),
      ("urgent", "true", "dueDate", "\"2026-07-01\""),
      ("projectId", "\"project_a\"", "assignees", "[\"person_a\", \"person_b\"]"),
      ("body", "\"Line one\\nLine two\"", "tags", "[\"alpha\", \"beta\"]"),
    ]

    for (localField, localValue, remoteField, remoteValue) in values {
      let base = [localField: "\"base\"", remoteField: "\"base\""]
      let ours = [localField: localValue, remoteField: "\"base\""]
      let theirs = [localField: "\"base\"", remoteField: remoteValue]

      let forward = PoutineConflictResolver.mergeStructuredFields(path: "task/t.toml", objectType: "task", base: base, ours: ours, theirs: theirs)
      let swapped = PoutineConflictResolver.mergeStructuredFields(path: "task/t.toml", objectType: "task", base: base, ours: theirs, theirs: ours)

      XCTAssertEqual(forward, swapped)
      XCTAssertEqual(forward, .merged([localField: localValue, remoteField: remoteValue]))
    }
  }

  func testStructuredMergeRejectsInvalidDatesAsPlainFieldConflicts() {
    let invalidDatePairs = [
      ("2026-13-01", "2026-12-01"),
      ("not-a-date", "2026-12-01T10:00:00Z"),
      ("2026-06-31", "2026-06-30"),
    ]

    for (oursDate, theirsDate) in invalidDatePairs {
      let result = PoutineConflictResolver.mergeStructuredFields(
        path: "task/t.toml",
        objectType: "task",
        base: ["dueDate": "\"2026-01-01\""],
        ours: ["dueDate": "\"\(oursDate)\""],
        theirs: ["dueDate": "\"\(theirsDate)\""]
      )

      guard case .conflicted(let conflicts) = result else {
        XCTFail("Expected invalid divergent date values to remain a field conflict")
        continue
      }
      XCTAssertEqual(conflicts.map(\.field), ["dueDate"])
    }
  }

  func testPaperLayoutFieldMergesAsScalarAndConflictsOnDivergence() {
    // `layout` (Phase 9c freeform paper) is a plain scalar: a single-side
    // change wins, both-sides-same converges, divergent edits conflict.
    let oneSide = PoutineConflictResolver.mergeStructuredFields(
      path: "paper/p.toml",
      objectType: "paper",
      base: ["layout": "\"grid\"", "name": "\"Sketch\""],
      ours: ["layout": "\"freeform\"", "name": "\"Sketch\""],
      theirs: ["layout": "\"grid\"", "name": "\"Sketch\""]
    )
    XCTAssertEqual(oneSide, .merged(["layout": "\"freeform\"", "name": "\"Sketch\""]))

    let divergent = PoutineConflictResolver.mergeStructuredFields(
      path: "paper/p.toml",
      objectType: "paper",
      base: ["layout": "\"grid\""],
      ours: ["layout": "\"freeform\""],
      theirs: ["layout": "\"grid2\""]
    )
    guard case .conflicted(let conflicts) = divergent else {
      return XCTFail("Expected divergent layout edits to remain a field conflict")
    }
    XCTAssertEqual(conflicts.map(\.field), ["layout"])
  }

  func testTomlArraySetMergeIsDeterministicAcrossOrderAndDuplicates() {
    let cases = [
      ("[\"a\", \"b\"]", "[\"b\", \"a\", \"c\"]", "[\"a\", \"d\"]", "[\"a\", \"c\", \"d\"]"),
      ("[\"person_a\"]", "[\"person_a\", \"person_b\", \"person_b\"]", "[\"person_c\", \"person_a\"]", "[\"person_a\", \"person_b\", \"person_c\"]"),
      ("[]", "[\"z\", \"a\"]", "[\"m\"]", "[\"a\", \"m\", \"z\"]"),
    ]

    for (baseTags, oursTags, theirsTags, expectedTags) in cases {
      let forward = PoutineConflictResolver.mergeStructuredFields(
        path: "task/t.toml",
        objectType: "task",
        base: ["tags": baseTags],
        ours: ["tags": oursTags],
        theirs: ["tags": theirsTags]
      )
      let swapped = PoutineConflictResolver.mergeStructuredFields(
        path: "task/t.toml",
        objectType: "task",
        base: ["tags": baseTags],
        ours: ["tags": theirsTags],
        theirs: ["tags": oursTags]
      )

      XCTAssertEqual(forward, swapped)
      XCTAssertEqual(forward, .merged(["tags": expectedTags]))
    }
  }
}
