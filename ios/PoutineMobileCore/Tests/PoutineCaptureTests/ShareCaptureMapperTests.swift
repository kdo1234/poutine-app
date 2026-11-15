import Foundation
import Testing
@testable import PoutineCapture

// A link becomes a web source, text a note, and an image or file a source.
// The phone does not extract text.

@Test func aSharedLinkBecomesASource() throws {
  let capture = try ShareCaptureMapper.capture(
    from: [.url(try #require(URL(string: "https://example.com/post"))), .text("A great post")],
    projectId: nil,
    id: "s1"
  )
  #expect(capture.item.target == .source)
  #expect(capture.item.url == "https://example.com/post")
  #expect(capture.item.title == "A great post")
  #expect(capture.item.source == "share")
  #expect(capture.attachments.isEmpty)
}

@Test func severalSharedLinksAreAllKept() throws {
  let capture = try ShareCaptureMapper.capture(
    from: [
      .url(try #require(URL(string: "https://example.com/one"))),
      .text("Reading list"),
      .url(try #require(URL(string: "https://example.com/two"))),
      .text("https://example.com/three"),
    ],
    projectId: "project_reading",
    id: "links"
  )
  #expect(capture.item.target == .note, "one note holds every link")
  #expect(capture.item.text == "Reading list\n\nhttps://example.com/one\nhttps://example.com/two\nhttps://example.com/three")
  #expect(capture.item.projectId == "project_reading")
}

@Test func sharedTextBecomesANoteInTheChosenProject() throws {
  let capture = try ShareCaptureMapper.capture(from: [.text("Remember the gate code")], projectId: "project_house", id: "s2")
  #expect(capture.item.target == .note)
  #expect(capture.item.text == "Remember the gate code")
  #expect(capture.item.projectId == "project_house")
}

@Test func aSharedFileBecomesASource() throws {
  let file = try sharedFile("Plan.pdf", bytes: Data("%PDF-1.4\n".utf8))
  let capture = try ShareCaptureMapper.capture(from: [.file(file), .text("For Monday")], projectId: nil, id: "s3")
  #expect(capture.item.target == .source)
  #expect(capture.item.text == "For Monday")
  #expect(capture.attachments.count == 1)
  #expect(capture.attachments.first?.originalName == "Plan.pdf")
  #expect(capture.attachments.first?.mimeType == "application/pdf")
  guard case .file = capture.attachments.first?.content else {
    Issue.record("expected the original file")
    return
  }
}

@Test func aSharedFilePassesItsLinksToTheSourceAndTextIgnoresThem() throws {
  let file = try sharedFile("Plan.pdf", bytes: Data("%PDF-1.4\n".utf8))
  let linked = try ShareCaptureMapper.capture(from: [.file(file)], projectId: "project_a", taskId: "task_a", people: ["person_a"], chatId: "chat_a", id: "s3l")
  #expect(linked.item.taskId == "task_a")
  #expect(linked.item.people == ["person_a"])
  #expect(linked.item.chatId == "chat_a")
  let text = try ShareCaptureMapper.capture(from: [.text("Just words")], projectId: nil, taskId: "task_a", chatId: "chat_a", id: "s3t")
  #expect(text.item.taskId == nil)
  #expect(text.item.chatId == nil)
}

/// A shared image stays the staged file. Its bytes are not loaded or re-encoded.
@Test func aSharedImageIsKeptAsTheOriginalFile() throws {
  let png = Data([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  let file = try sharedFile("shared.png", bytes: png)
  let capture = try ShareCaptureMapper.capture(from: [.image(file, name: "IMG_0001.PNG")], projectId: nil, id: "s4")
  #expect(capture.item.target == .source)
  let attachment = try #require(capture.attachments.first)
  guard case .file(let url) = attachment.content else {
    Issue.record("expected the original file")
    return
  }
  #expect(url == file)
  #expect(attachment.mimeType == "image/png")
  #expect(attachment.originalName == "IMG_0001.PNG")
  #expect(try Data(contentsOf: file) == png)
}

/// Finding: the Share extension loaded every image whole into memory and never deleted its temp
/// copies. A file the outbox takes is streamed in chunks, and the share's copies go once saved.
@Test func aSharedFileIsStreamedIntoTheOutboxAndTheShareCopiesAreRemoved() throws {
  let parent = makeOutboxDirectory("share-staging")
  try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
  let original = parent.appendingPathComponent("provider.txt")
  let bytes = Data(repeating: 0x61, count: 3 << 20)
  try bytes.write(to: original)
  let staging = ShareStaging(parent: parent)
  let staged = try staging.stage(copying: original, suggestedName: "Recording")
  #expect(staged.lastPathComponent == "Recording.txt")

  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let capture = try ShareCaptureMapper.capture(from: [.file(staged)], projectId: nil, id: "s-stream")
  let stored = try outbox.add(capture.item, attachments: capture.attachments)
  let attachment = try #require(stored.attachments.first)
  #expect(attachment.byteSize == bytes.count)
  #expect(try Data(contentsOf: outbox.attachmentURL(captureId: "s-stream", attachment: attachment)) == bytes)

  staging.discard()
  #expect(!FileManager.default.fileExists(atPath: staging.directory.path))
  // An earlier share the system killed before it discarded its copies: removed by the next one.
  let killed = ShareStaging(parent: parent)
  _ = try killed.stage(copying: original, suggestedName: nil)
  ShareStaging.removeLeftovers(in: parent, olderThan: 60, now: Date().addingTimeInterval(120))
  #expect(!FileManager.default.fileExists(atPath: killed.directory.path))
  #expect(FileManager.default.fileExists(atPath: original.path))
}

@Test func nothingUsableToShareIsAnError() {
  #expect(throws: ShareCaptureError.nothingToCapture) {
    _ = try ShareCaptureMapper.capture(from: [.text("   ")], projectId: nil, id: "s6")
  }
}

@Test func safariClipsBecomeSourcesWithTheSelection() throws {
  let item = try ShareCaptureMapper.clip(url: "https://news.example/a", title: "Headline", selectedText: "Key paragraph", id: "clip-1")
  #expect(item.target == .source)
  #expect(item.url == "https://news.example/a")
  #expect(item.title == "Headline")
  #expect(item.text == "Key paragraph")
  #expect(item.source == "safari")
}

@Test func aSafariClipKeepsTheUsersNoteAboveTheQuotedSelection() throws {
  let item = try ShareCaptureMapper.clip(url: "https://news.example/a", title: "Headline", selectedText: "Key paragraph\nsecond line", note: "Read later", id: "clip-2")
  #expect(item.text == "Read later\n\n> Key paragraph\n> second line")
  #expect(try ShareCaptureMapper.clip(url: "https://news.example/a", title: nil, selectedText: "", note: "Only a note", id: "clip-3").text == "Only a note")
  #expect(throws: ShareCaptureError.nothingToCapture) {
    _ = try ShareCaptureMapper.clip(url: "javascript:alert(1)", title: nil, selectedText: nil, id: "clip-4")
  }
}

@Test func saveAsTaskTurnsSharedTextAndLinksIntoOneTask() throws {
  let text = try ShareCaptureMapper.capture(from: [.text("Remember the gate code")], projectId: "project_house", asTask: true, id: "task-text")
  #expect(text.item.target == .task)
  #expect(text.item.text == "Remember the gate code")
  #expect(text.attachments.isEmpty)

  let link = try ShareCaptureMapper.capture(
    from: [.url(try #require(URL(string: "https://example.com/post"))), .text("A great post")],
    projectId: nil,
    asTask: true,
    id: "task-link"
  )
  #expect(link.item.target == .task)
  #expect(link.item.url == "https://example.com/post")
  #expect(link.item.text == "A great post\n\nhttps://example.com/post")
  #expect(link.item.title == "A great post")
  #expect(link.attachments.isEmpty)

  let links = try ShareCaptureMapper.capture(
    from: [
      .url(try #require(URL(string: "https://example.com/one"))),
      .text("Reading list"),
      .url(try #require(URL(string: "https://example.com/two"))),
    ],
    projectId: nil,
    asTask: true,
    id: "task-links"
  )
  #expect(links.item.target == .task)
  #expect(links.item.text == "Reading list\n\nhttps://example.com/one\nhttps://example.com/two")
  #expect(links.attachments.isEmpty)
}

@Test func saveAsTaskWithAFileStaysASource() throws {
  let file = try sharedFile("Plan.pdf", bytes: Data("%PDF-1.4\n".utf8), label: "share-task-file")
  let capture = try ShareCaptureMapper.capture(from: [.file(file), .text("For Monday")], projectId: nil, asTask: true, id: "task-file")
  #expect(capture.item.target == .source)
  #expect(capture.item.text == "For Monday")
  #expect(capture.attachments.count == 1)
  #expect(capture.attachments.first?.originalName == "Plan.pdf")
}

@Test func aSharedZipVideoOrJsonFileIsKeptAndOnlyAnOldOfficeFileIsRefused() throws {
  for (name, bytes) in [("Bundle.zip", Data([0x50, 0x4b, 0x03, 0x04])), ("Clip.mp4", Data([0, 0, 0, 1])), ("Data.json", Data("{\"a\":1}".utf8))] {
    let file = try sharedFile(name, bytes: bytes, label: "share-\(name)")
    let capture = try ShareCaptureMapper.capture(from: [.file(file)], projectId: nil, asTask: false, id: "keep-\(name)")
    #expect(capture.attachments.first?.originalName == name)
  }

  let legacy = try sharedFile("Budget.doc", bytes: Data([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), label: "share-doc")
  let oldOffice = try refusal(from: [.file(legacy)])
  #expect(oldOffice == "“Budget.doc” is an old Office format. Save it as .docx and add it again.")
  #expect(!oldOffice.localizedStandardContains("attach"))
}

@Test func aSharedFileOverTheCapIsRefusedAsASource() throws {
  let huge = makeOutboxDirectory("share-huge").appendingPathComponent("huge.png")
  try makeOversizedAttachment(at: huge)
  let message = try refusal(from: [.file(huge)])
  #expect(message.hasSuffix("can't be saved as a source."))
  #expect(!message.localizedStandardContains("attach"))
}

private func sharedFile(_ name: String, bytes: Data, label: String = "share") throws -> URL {
  let file = makeOutboxDirectory(label).appendingPathComponent(name)
  try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
  try bytes.write(to: file)
  return file
}

private func refusal(from payloads: [SharedPayload]) throws -> String {
  do {
    _ = try ShareCaptureMapper.capture(from: payloads, projectId: nil, id: "refused")
    Issue.record("expected a refusal")
    return ""
  } catch {
    return CaptureOutboxError.userMessage(for: error)
  }
}

@Test func aSafariTaskStartsWithTheTitle() throws {
  let named = try ShareCaptureMapper.clip(
    url: "https://news.example/a",
    title: "Headline",
    selectedText: "Key paragraph",
    note: "Read later",
    asTask: true,
    taskTitle: "Call Bob",
    id: "clip-task"
  )
  #expect(named.target == .task)
  #expect(named.title == "Call Bob")
  #expect(named.text.hasPrefix("Call Bob"))
  #expect(named.text == "Call Bob\n\nRead later\n\n> Key paragraph\n\nhttps://news.example/a")
  #expect(named.url == "https://news.example/a")

  let fromPage = try ShareCaptureMapper.clip(url: "https://news.example/a", title: "Headline", selectedText: "Key paragraph", asTask: true, id: "clip-page")
  #expect(fromPage.target == .task)
  #expect(fromPage.text.hasPrefix("Headline"))
  #expect(fromPage.text.contains("https://news.example/a"))
}

@Test func saveAsTaskFalseIsUnchanged() throws {
  let link = try ShareCaptureMapper.capture(
    from: [.url(try #require(URL(string: "https://example.com/post"))), .text("A great post")],
    projectId: nil,
    asTask: false,
    id: "off-link"
  )
  #expect(link.item.target == .source)
  #expect(link.item.text.isEmpty)
  #expect(link.item.title == "A great post")
  #expect(link.item.url == "https://example.com/post")

  let text = try ShareCaptureMapper.capture(from: [.text("Remember the gate code")], projectId: nil, asTask: false, id: "off-text")
  #expect(text.item.target == .note)
  #expect(text.item.text == "Remember the gate code")

  let clip = try ShareCaptureMapper.clip(
    url: "https://news.example/a",
    title: "Headline",
    selectedText: "Key paragraph",
    note: "Read later",
    asTask: false,
    taskTitle: "Call Bob",
    id: "off-clip"
  )
  #expect(clip.target == .source)
  #expect(clip.title == "Headline")
  #expect(clip.text == "Read later\n\n> Key paragraph")

  let blank = try ShareCaptureMapper.clip(
    url: "https://news.example/a",
    title: "Headline",
    selectedText: "Key paragraph",
    asTask: true,
    taskTitle: "  ",
    id: "blank-task"
  )
  #expect(blank.target == .source)
  #expect(blank.title == "Headline")
  #expect(blank.text == "Key paragraph")

  let untitled = try ShareCaptureMapper.clip(url: "https://news.example/a", title: "  ", selectedText: nil, note: "Only a note", asTask: true, id: "untitled")
  #expect(untitled.target == .source)
  #expect(untitled.title == nil)
  #expect(untitled.text == "Only a note")
}
