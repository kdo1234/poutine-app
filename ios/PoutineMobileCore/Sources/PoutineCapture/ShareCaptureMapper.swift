import Foundation
import PoutineSyncCore
import UniformTypeIdentifiers

public enum ShareCaptureError: Error, Equatable, LocalizedError {
  case nothingToCapture
  /// The file is not a source `captureSource` would keep. The message is that refusal.
  case refused(String)

  public var errorDescription: String? {
    switch self {
    case .nothingToCapture: "There is nothing Poutine can save in what was shared."
    case .refused(let message): message
    }
  }
}

/// One thing handed to the Share extension (already loaded from its item provider).
public enum SharedPayload: Sendable {
  case url(URL)
  case text(String)
  /// An image as a file the extension staged (never its bytes in memory), with its shown name.
  case image(URL, name: String)
  case file(URL)
}

public struct ShareCapture: Sendable {
  public var item: CaptureItem
  public var attachments: [CaptureAttachmentInput]
}

/// Share → Poutine: a link becomes a web source, text becomes a note, and an
/// image or file becomes a source. The phone does not extract text. `asTask`
/// (default false) makes text and links one task. A file or image stays a
/// source. One share is still one capture. `taskId`, `people` and `chatId` link the file's source
/// (`captureSource`'s `links`); text and links ignore them.
public enum ShareCaptureMapper {
  public static func capture(from payloads: [SharedPayload], projectId: String?, taskId: String? = nil, people: [String]? = nil, chatId: String? = nil, asTask: Bool = false, id: String = UUID().uuidString, createdAt: Date = Date()) throws -> ShareCapture {
    var texts: [String] = []
    var links: [URL] = []
    var attachments: [CaptureAttachmentInput] = []
    for payload in payloads {
      switch payload {
      case .text(let text):
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        if let url = URL(string: trimmed), isWebLink(url), !trimmed.contains(where: \.isWhitespace) {
          links.append(url)
        } else {
          texts.append(trimmed)
        }
      case .url(let url):
        if url.isFileURL {
          attachments.append(try fileAttachment(url, name: url.lastPathComponent))
        } else if isWebLink(url) {
          links.append(url)
        } else {
          texts.append(url.absoluteString)
        }
      case .image(let url, let name):
        attachments.append(try fileAttachment(url, name: name))
      case .file(let url):
        attachments.append(try fileAttachment(url, name: url.lastPathComponent))
      }
    }
    let text = unique(texts).joined(separator: "\n\n")
    let project = projectId?.isEmpty == false ? projectId : nil

    if !attachments.isEmpty {
      // A file or image is a source even when the share asked for a task. Text beside it is the companion note.
      let body = ([text] + unique(links.map(\.absoluteString))).filter { !$0.isEmpty }.joined(separator: "\n\n")
      let item = CaptureItem(id: id, createdAt: createdAt, source: "share", target: .source, text: body, projectId: project, taskId: taskId, people: people, chatId: chatId)
      return ShareCapture(item: item, attachments: attachments)
    }
    let uniqueLinks = unique(links.map(\.absoluteString))
    if uniqueLinks.count == 1, let link = uniqueLinks.first {
      if asTask {
        let body = [text, link].filter { !$0.isEmpty }.joined(separator: "\n\n")
        let item = CaptureItem(id: id, createdAt: createdAt, source: "share", target: .task, text: body, url: link, title: text.isEmpty ? nil : text, projectId: project)
        return ShareCapture(item: item, attachments: [])
      }
      let item = CaptureItem(id: id, createdAt: createdAt, source: "share", target: .source, text: "", url: link, title: text.isEmpty ? nil : text, projectId: project)
      return ShareCapture(item: item, attachments: [])
    }
    let proseTarget: CaptureTarget = asTask ? .task : .note
    if uniqueLinks.count > 1 {
      // Several links: one capture keeps every one of them.
      let body = ([text, uniqueLinks.joined(separator: "\n")]).filter { !$0.isEmpty }.joined(separator: "\n\n")
      return ShareCapture(item: CaptureItem(id: id, createdAt: createdAt, source: "share", target: proseTarget, text: body, projectId: project), attachments: [])
    }
    guard !text.isEmpty else { throw ShareCaptureError.nothingToCapture }
    return ShareCapture(item: CaptureItem(id: id, createdAt: createdAt, source: "share", target: proseTarget, text: text, projectId: project), attachments: [])
  }

  /// A Safari web-extension clip: the page becomes a source; its text is the
  /// user's note with the selection quoted below it. `asTask` (default false)
  /// makes one task. The name is the task title, or the page title when no
  /// task title was given. A blank task title is not a task. With no task
  /// title, an empty page title is not a task either. The task text is that
  /// name, the note, the quoted selection, and the URL.
  public static func clip(url: String, title: String?, selectedText: String?, note: String? = nil, asTask: Bool = false, taskTitle: String? = nil, id: String = UUID().uuidString, createdAt: Date = Date()) throws -> CaptureItem {
    guard let parsed = URL(string: url), isWebLink(parsed) else { throw ShareCaptureError.nothingToCapture }
    let cleanTitle = title?.trimmingCharacters(in: .whitespacesAndNewlines)
    let pageTitle = cleanTitle?.isEmpty == false ? cleanTitle : nil
    let cleanNote = note?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let selection = selectedText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let quoted = selection.isEmpty ? "" : (cleanNote.isEmpty ? selection : VaultText.lines(selection).map { "> \($0)" }.joined(separator: "\n"))
    let typedTitle = taskTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
    let typedName = typedTitle?.isEmpty == false ? typedTitle : nil
    let name = typedName ?? pageTitle
    let blankTaskTitle = taskTitle != nil && typedName == nil
    if asTask, !blankTaskTitle, let name {
      let body = [name, cleanNote, quoted, parsed.absoluteString].filter { !$0.isEmpty }.joined(separator: "\n\n")
      return CaptureItem(
        id: id,
        createdAt: createdAt,
        source: "safari",
        target: .task,
        text: body,
        url: parsed.absoluteString,
        title: name
      )
    }
    return CaptureItem(
      id: id,
      createdAt: createdAt,
      source: "safari",
      target: .source,
      text: [cleanNote, quoted].filter { !$0.isEmpty }.joined(separator: "\n\n"),
      url: parsed.absoluteString,
      title: pageTitle
    )
  }

  static func isWebLink(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased() else { return false }
    return (scheme == "http" || scheme == "https") && url.host != nil
  }

  /// The file is kept whole and streamed later. Size is checked before any byte is read.
  /// A file `captureSource` would refuse is refused here, and the sentence does not say it was attached.
  private static func fileAttachment(_ url: URL, name: String) throws -> CaptureAttachmentInput {
    let byteSize = try SourceFileCapture.byteSize(of: url, name: name)
    if byteSize > CaptureOutbox.maxSourceBytes {
      throw CaptureOutboxError.tooLarge(name: name, byteSize: byteSize)
    }
    let head = try SourceFileCapture.head(of: url, name: name)
    if let message = SourceFileCapture.refusal(name: name, head: head) {
      throw ShareCaptureError.refused(message)
    }
    let type = UTType(filenameExtension: (name as NSString).pathExtension)
    return CaptureAttachmentInput(file: url, originalName: name, mimeType: type?.preferredMIMEType ?? "application/octet-stream")
  }

  private static func unique(_ values: [String]) -> [String] {
    var seen = Set<String>()
    return values.filter { seen.insert($0).inserted }
  }
}
