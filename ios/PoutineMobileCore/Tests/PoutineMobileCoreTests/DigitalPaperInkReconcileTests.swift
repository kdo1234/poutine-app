import Foundation
import Testing
@testable import PoutineMobileCore
#if canImport(PencilKit)
import PencilKit
#endif

/// Finding: an open paper editor overwrote ink changed on disk since it opened (a sync that
/// merged another device's strokes, or a second iPad window on the same page), and the loss
/// synced back. A save now compares the page's files with what the editor loaded, inside the
/// write-queue job, and the editor merges what is on disk before it writes.
@Suite struct DigitalPaperInkReconcileSuite {
  private func tempRoot() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("ink-reconcile-\(UUID().uuidString)", isDirectory: true)
  }

  private func region(_ id: String, text: String = "") -> DigitalInkRegion {
    DigitalInkRegion(id: id, groupId: "g_\(id)", strokeIds: ["s_\(id)"], extractedText: text, updatedAt: Date(timeIntervalSince1970: 0))
  }

  @Test func aSaveOverAFileThatChangedOnDiskWritesNothingAndHandsBackTheDisk() async throws {
    let root = tempRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DigitalPaperFileStore(repoPath: root)
    let paths = DigitalPaperFileStore.editorPaths(paperId: "paper_a", header: false)
    let drawingPath = DigitalPaperBinaryFile.drawingPath(paperId: "paper_a")
    // The editor opens an empty page.
    let opened = store.inkDiskState(paths: paths).base
    let first = DigitalPaperInkDocument(paperId: "paper_a", layout: .freeform, regions: [region("mine")])
    guard case .saved(_, let afterFirst) = try await store.saveEditorInk(first, binaries: [DigitalPaperBinaryFile(relativePath: drawingPath, data: Data("ink-1".utf8))], base: opened) else {
      Issue.record("the first save must write")
      return
    }
    #expect(afterFirst == store.inkDiskState(paths: paths).base)

    // A sync (or another window) writes the page meanwhile.
    let synced = DigitalPaperInkDocument(paperId: "paper_a", layout: .freeform, regions: [region("mine"), region("theirs")])
    _ = try await store.saveInkDocumentMeasured(synced, binaries: [DigitalPaperBinaryFile(relativePath: drawingPath, data: Data("ink-synced".utf8))])

    // The editor's next save over its stale base writes nothing.
    let stale = DigitalPaperInkDocument(paperId: "paper_a", layout: .freeform, regions: [region("mine"), region("later")])
    let outcome = try await store.saveEditorInk(stale, binaries: [DigitalPaperBinaryFile(relativePath: drawingPath, data: Data("ink-2".utf8))], base: afterFirst)
    guard case .changedOnDisk(let disk) = outcome else {
      Issue.record("a stale save must not write")
      return
    }
    #expect(disk.files[drawingPath] == Data("ink-synced".utf8))
    #expect(try store.loadInkDocument(paperId: "paper_a").regions.map(\.id) == ["mine", "theirs"])
    // Merged against what it opened with, and saved over the disk's base: both regions survive.
    let merged = digitalPageThreeWayMerge(base: first.regions, ours: stale.regions, theirs: try DigitalPaperInkDocument.decodeJSON(#require(disk.files[DigitalPaperInkDocument.sidecarPath(paperId: "paper_a")])).regions)
    #expect(merged.map(\.id) == ["mine", "later", "theirs"])
    var resaved = stale
    resaved.regions = merged
    guard case .saved = try await store.saveEditorInk(resaved, binaries: [DigitalPaperBinaryFile(relativePath: drawingPath, data: Data("ink-merged".utf8))], base: disk.base) else {
      Issue.record("a save over the merged disk state must write")
      return
    }
    #expect(try store.loadInkDocument(paperId: "paper_a").regions.map(\.id) == ["mine", "later", "theirs"])
  }

  @Test func aThreeWayMergeKeepsBothSidesAdditionsAndDeletionsAndOnlyTheirChanges() {
    let base = [region("a"), region("b"), region("c")]
    // Ours: changed a, deleted b, added d. Theirs: deleted c, changed b, added e.
    let ours = [region("a", text: "mine"), region("c"), region("d")]
    let theirs = [region("a"), region("b", text: "theirs"), region("e")]
    let merged = digitalPageThreeWayMerge(base: base, ours: ours, theirs: theirs)
    // b: we deleted it (their change does not bring it back); c: they deleted it and we left it
    // unchanged; d and e: each side's addition.
    #expect(merged.map(\.id) == ["a", "d", "e"])
    #expect(merged.first?.extractedText == "mine")
    // An item only they changed takes theirs.
    let onlyTheirs = digitalPageThreeWayMerge(base: base, ours: base, theirs: [region("a", text: "theirs"), region("b"), region("c")])
    #expect(onlyTheirs.first?.extractedText == "theirs")
    // An item we changed survives their deletion.
    let keptChange = digitalPageThreeWayMerge(base: base, ours: [region("a", text: "mine"), region("b"), region("c")], theirs: [region("b"), region("c")])
    #expect(keptChange.map(\.id) == ["a", "b", "c"])
  }

  @Test func onePageIsEditedInOneWindowAtATime() throws {
    let sessions = DigitalPaperEditorSessions()
    let key = DigitalPaperEditorSessions.key(root: URL(fileURLWithPath: "/vaults/a"), paperId: "paper_1")
    let token = sessions.claim(key)
    #expect(token != nil)
    #expect(sessions.claim(key) == nil)
    #expect(sessions.claim(DigitalPaperEditorSessions.key(root: URL(fileURLWithPath: "/vaults/a"), paperId: "paper_2")) != nil)
    sessions.release(key, token: UUID())
    #expect(sessions.isHeld(key))
    sessions.release(key, token: try #require(token))
    #expect(sessions.claim(key) != nil)
  }

  @Test func anExternalWriteToThePagesFilesIsNoticed() {
    let root = URL(fileURLWithPath: "/vaults/a", isDirectory: true)
    let paths = Set(DigitalPaperFileStore.editorPaths(paperId: "paper_1", header: true))
    #expect(DigitalPaperInkFileWatch.touches(root: root, paths: paths, changedRoot: "/vaults/a/", changedPaths: ["paper/paper_1.pkdrawing"]))
    #expect(DigitalPaperInkFileWatch.touches(root: root, paths: paths, changedRoot: "/vaults/a", changedPaths: ["/paper/paper_1.ink.json"]))
    #expect(!DigitalPaperInkFileWatch.touches(root: root, paths: paths, changedRoot: "/vaults/a", changedPaths: ["paper/paper_2.pkdrawing"]))
    #expect(!DigitalPaperInkFileWatch.touches(root: root, paths: paths, changedRoot: "/vaults/b", changedPaths: ["paper/paper_1.pkdrawing"]))
  }

  #if canImport(PencilKit)
  @Test func aMergedDrawingKeepsTheStrokesASyncAddedAndDropsTheOnesItErased() {
    var fixture = DigitalPaperInkFixture()
    let shared = fixture.strokes(count: 3)
    let mine = fixture.stroke(index: 10)
    let theirs = fixture.stroke(index: 20)
    // Opened with the three; we drew one; they drew one and erased the second.
    let merged = digitalPageMergedStrokes(base: shared, ours: shared + [mine], theirs: [shared[0], shared[2], theirs])
    let keys = merged.map(digitalPageStrokeIdentityKey)
    #expect(keys == [shared[0], shared[2], mine, theirs].map(digitalPageStrokeIdentityKey))
    // A stroke we erased stays erased.
    let erased = digitalPageMergedStrokes(base: shared, ours: [shared[1], shared[2]], theirs: shared + [theirs])
    #expect(erased.map(digitalPageStrokeIdentityKey) == [shared[1], shared[2], theirs].map(digitalPageStrokeIdentityKey))
  }
  #endif
}
