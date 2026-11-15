import Foundation
import PoutineShareStagingApple
import PoutineSyncCore

public enum CaptureTitle {
  public static let maxLength = 80

  /// The first sentence (or line) of a capture, without a closing period,
  /// capped at `maxLength` on a word boundary.
  public static func firstSentence(of text: String) -> String {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "" }
    let firstLine = trimmed.split(whereSeparator: \.isNewline).first.map(String.init) ?? trimmed
    var sentence = firstLine
    var index = firstLine.startIndex
    while index < firstLine.endIndex {
      let character = firstLine[index]
      let next = firstLine.index(after: index)
      if ".!?".contains(character), next == firstLine.endIndex || firstLine[next].isWhitespace {
        sentence = String(firstLine[...index])
        break
      }
      index = next
    }
    sentence = sentence.trimmingCharacters(in: .whitespaces)
    if sentence.hasSuffix("."), !sentence.hasSuffix("..") { sentence.removeLast() }
    guard sentence.count > maxLength else { return sentence }
    let capped = String(sentence.prefix(maxLength))
    if let space = capped.lastIndex(of: " "), capped.distance(from: capped.startIndex, to: space) > maxLength / 2 {
      return String(capped[..<space]) + "…"
    }
    return String(capped.prefix(maxLength - 1)) + "…"
  }
}

/// Vault object ids derived from the capture id: processing the same capture
/// twice writes the same files (idempotent, no duplicates).
public struct CaptureObjectIds: Equatable, Sendable {
  public let seed: String

  public init(captureId: String) {
    let alnum = captureId.lowercased().unicodeScalars.filter { CharacterSet.lowercaseLetters.contains($0) || CharacterSet.decimalDigits.contains($0) }
    let ascii = String(String.UnicodeScalarView(alnum)).filter(\.isASCII)
    // A UUID's 32 hex digits are used whole; anything else longer is shortened with a hash.
    if ascii.isEmpty {
      seed = Self.fallbackSeed(captureId)
    } else if ascii.count <= 32 {
      seed = ascii
    } else {
      seed = String(ascii.prefix(20)) + Self.fallbackSeed(captureId)
    }
  }

  public var task: String { "\(CaptureRecordSchemas.Task.idPrefix)_\(seed)" }
  public var note: String { "\(CaptureRecordSchemas.Note.idPrefix)_\(seed)" }
  public var source: String { "\(CaptureRecordSchemas.Source.idPrefix)_\(seed)" }
  /// A linked file's source: fresh, and the same on every retry of this capture.
  public func linkedFileSource(_ index: Int) -> String { "\(CaptureRecordSchemas.Source.idPrefix)_\(seed)x\(index)" }

  private static func fallbackSeed(_ value: String) -> String {
    // FNV-1a, stable across launches (unlike hashValue).
    var hash: UInt64 = 0xCBF2_9CE4_8422_2325
    for byte in value.utf8 {
      hash ^= UInt64(byte)
      hash = hash &* 0x0000_0100_0000_01B3
    }
    return "c" + String(hash, radix: 36)
  }
}

public struct CaptureVaultFile: Equatable, Sendable {
  public enum Content: Equatable, Sendable {
    case text(String)
    case copy(URL)
  }

  public var relativePath: String
  public var content: Content
  /// Written only when the file is missing (the shared Inbox project).
  public var onlyIfMissing: Bool
  /// The object's id and creation time, which identify the capture's own file after edits.
  public var marker: CaptureFileMarker?
  /// A clipped page's companion note: the clip's text is appended to an existing note of the same source.
  public var appendToCompanion: CompanionNoteAppend?

  public init(relativePath: String, content: Content, onlyIfMissing: Bool = false, marker: CaptureFileMarker? = nil, appendToCompanion: CompanionNoteAppend? = nil) {
    self.relativePath = relativePath
    self.content = content
    self.onlyIfMissing = onlyIfMissing
    self.marker = marker
    self.appendToCompanion = appendToCompanion
  }

  /// A new capture file: create-only (its own earlier write is recognised), or the Inbox's
  /// write-when-missing.
  public var createWrite: CaptureFileWrite {
    CaptureFileWrite(relativePath: relativePath, content: content, rule: appendToCompanion.map { .appendClip($0) } ?? (onlyIfMissing ? .createIfMissing : .create(marker: marker)))
  }
}

public struct CaptureVaultPlan: Equatable, Sendable {
  public var objectId: String
  public var target: CaptureTarget
  public var files: [CaptureVaultFile]

  /// The capture's files as one create-only vault change.
  public func creation(captureId: String) -> CaptureVaultChange {
    CaptureVaultChange(captureId: captureId, writes: files.map(\.createWrite))
  }
}

/// Turns a capture into the vault files it becomes. Pure: the same capture
/// always yields the same paths and bytes. Formats, folders and field keys come from the
/// object schemas (CaptureRecordSchemas, generated; RULE-1), never string literals.
public enum CaptureObjectFiles {
  private typealias TaskField = CaptureRecordSchemas.Task.Field
  private typealias NoteField = CaptureRecordSchemas.Note.Field
  private typealias SourceSchema = CaptureRecordSchemas.Source

  public static let inboxProjectId = InboxProject.id

  public static func plan(for item: CaptureItem, quickAdd reader: QuickAddReader = .shared, attachmentURL: (CaptureAttachment) -> URL) throws -> CaptureVaultPlan {
    let ids = CaptureObjectIds(captureId: item.id)
    let timestamp = iso8601(item.createdAt)
    let body = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
    let projectId = item.projectId?.isEmpty == false ? item.projectId : nil
    var files: [CaptureVaultFile] = []

    switch item.target {
    case .task:
      let descriptor = try QuickCaptureRules.objectDescriptor(for: .task)
      // The first line's due date, urgency, #tags and resolved people, read by the app's own reader
      // against the day the capture was made and the names recorded on it, so every plan is the same.
      let read = quickAddFields(of: item, body: body, reader: reader)
      let title = nonEmpty(CaptureTitle.firstSentence(of: read?.title ?? body)) ?? fallbackTitle(item, descriptor: descriptor)
      var fields = defaults(descriptor, projectId: projectId)
      fields[TaskField.name] = .string(title)
      if let dueDate = read?.dueDate { fields[TaskField.dueDate] = .string(dueDate) }
      if read?.urgent == true { fields[TaskField.urgent] = .bool(true) }
      if let tags = read?.tags, !tags.isEmpty { fields[TaskField.tags] = .array(tags.map { .string($0) }) }
      if let assignees = read?.assignees, !assignees.isEmpty { fields[TaskField.assignees] = .array(assignees.map { .string($0) }) }
      files.append(CaptureVaultFile(relativePath: "\(descriptor.vaultDirectory)/\(ids.task).toml", content: .text(toml(format: descriptor.format, id: ids.task, timestamp: timestamp, fields: fields)), marker: CaptureFileMarker(id: ids.task, createdAt: timestamp)))
      if needsLinkedNote(body: body, title: title) {
        files.append(try noteFile(ids: ids, body: body, timestamp: timestamp, projectId: projectId, taskId: ids.task))
      }
      files += inboxProjectIfNeeded(fields, timestamp: timestamp)
      return CaptureVaultPlan(objectId: ids.task, target: .task, files: files)

    case .note:
      var noteBody = body
      let sources = try fileSources(item: item, projectId: projectId, timestamp: timestamp, attachmentURL: attachmentURL)
      for source in sources {
        files += source.files
        noteBody += (noteBody.isEmpty ? "" : "\n\n") + objectReferenceMarkdown(id: source.id, title: source.name)
      }
      if noteBody.isEmpty { noteBody = item.title ?? "" }
      let note = try noteFile(ids: ids, body: noteBody, timestamp: timestamp, projectId: projectId, taskId: nil)
      files.insert(note, at: 0)
      files += inboxProjectIfNeeded(try defaults(QuickCaptureRules.objectDescriptor(for: .note), projectId: projectId), timestamp: timestamp)
      return CaptureVaultPlan(objectId: ids.note, target: .note, files: files)

    case .source:
      if !item.attachments.isEmpty {
        return try fileSourcePlan(item: item, body: body, projectId: projectId, timestamp: timestamp, attachmentURL: attachmentURL)
      }
      let uri = item.url ?? ""
      // The desktop's identity rule (RULE-1): the same page is one source on every device,
      // and a re-clip lands on it (written only when missing, so its edits are kept).
      let canonicalUri = SourceUriIdentity.canonicalize(uri)
      let sourceId = SourceUriIdentity.sourceId(forWebUri: uri) ?? ClipIdentity.sourceId(forClipText: body) ?? ids.source
      let name = nonEmpty(item.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "") ?? URL(string: uri)?.host ?? uri
      var fields: [String: QuickCaptureDefaultValue] = [
        SourceSchema.Field.name: .string(name),
        SourceSchema.Field.mediaType: .string("web"),
        SourceSchema.Field.uri: .string(uri),
        SourceSchema.Field.canonicalUri: .string(canonicalUri),
        SourceSchema.Field.pinned: .bool(false),
      ]
      files.append(sourceToml(sourceId: sourceId, timestamp: timestamp, fields: fields, projectId: projectId))
      // What this clip says is the page's companion note (the Mac's id rule): created by the first clip, appended to by the next.
      if !body.isEmpty {
        var note = try noteFile(ids: ids, noteId: ClipIdentity.companionNoteId(forSourceId: sourceId), body: body, timestamp: timestamp, projectId: projectId, taskId: nil, sourceId: sourceId)
        note.appendToCompanion = CompanionNoteAppend(sourceId: sourceId, addition: body, day: LocalDateKey.string(from: item.createdAt), updatedAt: timestamp)
        files.append(note)
        files += inboxProjectIfNeeded(try defaults(QuickCaptureRules.objectDescriptor(for: .note), projectId: projectId), timestamp: timestamp)
      }
      return CaptureVaultPlan(objectId: sourceId, target: .source, files: files)
    }
  }

  /// The source record. The project is the one picked in the Share sheet (the generated field key, RULE-1).
  private static func sourceToml(sourceId: String, timestamp: String, fields base: [String: QuickCaptureDefaultValue], projectId: String?) -> CaptureVaultFile {
    var fields = base
    if let projectId { fields[SourceSchema.Field.projectId] = .string(projectId) }
    return CaptureVaultFile(
      relativePath: "\(SourceSchema.vaultDirectory)/\(sourceId).toml",
      content: .text(toml(format: SourceSchema.format, id: sourceId, timestamp: timestamp, fields: fields)),
      onlyIfMissing: true
    )
  }

  /// One source per file, with `captureSource`'s id and asset path. Text beside the file is its companion note.
  /// A readable file's extraction fields stay absent: the phone does not extract, and a Mac does after sync.
  private static func fileSourcePlan(item: CaptureItem, body: String, projectId: String?, timestamp: String, attachmentURL: (CaptureAttachment) -> URL) throws -> CaptureVaultPlan {
    var files: [CaptureVaultFile] = []
    let noteDefaults = body.isEmpty ? nil : try defaults(QuickCaptureRules.objectDescriptor(for: .note), projectId: projectId)
    let sources = try fileSources(item: item, projectId: projectId, timestamp: timestamp, attachmentURL: attachmentURL)
    for source in sources {
      files += source.files
      if !body.isEmpty {
        var note = try noteFile(ids: CaptureObjectIds(captureId: item.id), noteId: ClipIdentity.companionNoteId(forSourceId: source.id), body: body, timestamp: timestamp, projectId: projectId, taskId: nil, sourceId: source.id)
        note.appendToCompanion = CompanionNoteAppend(sourceId: source.id, addition: body, day: LocalDateKey.string(from: item.createdAt), updatedAt: timestamp)
        files.append(note)
      }
    }
    guard let primary = sources.first else { throw ShareCaptureError.nothingToCapture }
    if let noteDefaults { files += inboxProjectIfNeeded(noteDefaults, timestamp: timestamp) }
    return CaptureVaultPlan(objectId: primary.id, target: .source, files: files)
  }

  private struct FileSource {
    var id: String
    var name: String
    var files: [CaptureVaultFile]
  }

  /// The source record and asset of each attached file. A task, people or chat link makes the id fresh
  /// (`captureSource`'s rule: a shared content id would carry the first capture's links); otherwise the id is the content's.
  private static func fileSources(item: CaptureItem, projectId: String?, timestamp: String, attachmentURL: (CaptureAttachment) -> URL) throws -> [FileSource] {
    let ids = CaptureObjectIds(captureId: item.id)
    let taskId = nonEmpty(item.taskId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
    let chatId = nonEmpty(item.chatId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
    var people: [String] = []
    for person in item.people ?? [] {
      let trimmed = person.trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmed.isEmpty, !people.contains(trimmed) { people.append(trimmed) }
    }
    let linked = taskId != nil || chatId != nil || !people.isEmpty
    var sources: [FileSource] = []
    var seen = Set<String>()
    for (index, attachment) in item.attachments.enumerated() {
      let url = attachmentURL(attachment)
      let trimmed = attachment.originalName.trimmingCharacters(in: .whitespacesAndNewlines)
      let shown = trimmed.isEmpty ? "file" : trimmed
      let head = try SourceFileCapture.head(of: url, name: shown)
      let kept: (mediaType: String, mimeType: String)
      switch SourceFileCapture.decision(name: shown, head: head) {
      case .refuse(let message):
        throw ShareCaptureError.refused(message)
      case .keep(let mediaType, let mimeType):
        kept = (mediaType, mimeType)
      }
      let hash = try SourceFileCapture.contentHash(of: url, name: shown)
      let sourceId = linked ? ids.linkedFileSource(index) : SourceFileCapture.sourceId(contentHash: hash)
      guard seen.insert(sourceId).inserted else { continue }
      let fileName = SourceFileName.sanitized(shown)
      let assetPath = "\(SourceSchema.assetDirectory)/\(sourceId)/\(fileName)"
      var fields: [String: QuickCaptureDefaultValue] = [
        SourceSchema.Field.name: .string(shown),
        SourceSchema.Field.mediaType: .string(kept.mediaType),
        SourceSchema.Field.originalFileName: .string(shown),
        SourceSchema.Field.mimeType: .string(kept.mimeType),
        SourceSchema.Field.contentHash: .string(hash),
        SourceSchema.Field.assetPath: .string(assetPath),
        SourceSchema.Field.byteSize: .number(Double(attachment.byteSize)),
        SourceSchema.Field.people: .array(people.map { .string($0) }),
        SourceSchema.Field.pinned: .bool(false),
      ]
      if let reason = SourceFileCapture.noTextReason(mediaType: kept.mediaType) {
        fields[SourceSchema.Field.extractionStatus] = .string("unavailable")
        fields[SourceSchema.Field.extractionReason] = .string(reason)
        fields[SourceSchema.Field.extractionExtractor] = .string("")
        fields[SourceSchema.Field.extractionExtractedAt] = .string(timestamp)
      }
      if let taskId { fields[SourceSchema.Field.taskId] = .string(taskId) }
      if let chatId { fields[SourceSchema.Field.chatId] = .string(chatId) }
      sources.append(FileSource(id: sourceId, name: shown, files: [
        sourceToml(sourceId: sourceId, timestamp: timestamp, fields: fields, projectId: projectId),
        CaptureVaultFile(relativePath: assetPath, content: .copy(url), onlyIfMissing: true),
      ]))
    }
    return sources
  }

  static func needsLinkedNote(body: String, title: String) -> Bool {
    let normalizedBody = body.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
    return !normalizedBody.isEmpty && normalizedBody != title
  }

  private static func noteFile(ids: CaptureObjectIds, noteId: String? = nil, body: String, timestamp: String, projectId: String?, taskId: String?, sourceId: String? = nil) throws -> CaptureVaultFile {
    let descriptor = try QuickCaptureRules.objectDescriptor(for: .note)
    var fields = defaults(descriptor, projectId: projectId)
    if let taskId { fields[NoteField.taskId] = .string(taskId) }
    if let sourceId { fields[NoteField.sourceId] = .string(sourceId) }
    let id = noteId ?? ids.note
    let frontmatter = toml(format: descriptor.format, id: id, timestamp: timestamp, fields: fields)
    return CaptureVaultFile(
      relativePath: "\(descriptor.vaultDirectory)/\(id).\(descriptor.fileExtension)",
      content: .text("+++\n\(frontmatter)+++\n\(body)\n"),
      marker: CaptureFileMarker(id: id, createdAt: timestamp)
    )
  }

  /// The local day a capture was made (YYYY-MM-DD): its title's dates are read against it.
  public static func localDay(_ date: Date) -> String {
    LocalDateKey.string(from: date)
  }

  /// A task capture's first line read by `QuickAddReader` (the rest of the body kept as typed),
  /// with the names the processor resolved; nil when the reader cannot run.
  private static func quickAddFields(of item: CaptureItem, body: String, reader: QuickAddReader) -> CaptureQuickAdd? {
    guard !body.isEmpty else { return nil }
    return reader.read(body, today: localDay(item.createdAt), spoken: item.transcribedAt != nil, people: item.quickAddPeople ?? [:])
  }

  private static func defaults(_ descriptor: QuickCaptureObjectDescriptor, projectId: String?) -> [String: QuickCaptureDefaultValue] {
    var fields = descriptor.defaults
    if let projectId { fields[TaskField.projectId] = .string(projectId) }
    return fields
  }

  private static func inboxProjectIfNeeded(_ fields: [String: QuickCaptureDefaultValue], timestamp: String) -> [CaptureVaultFile] {
    guard case .string(InboxProject.id)? = fields[TaskField.projectId] else { return [] }
    return [CaptureVaultFile(relativePath: InboxProject.relativePath, content: .text(InboxProject.toml(timestamp: timestamp)), onlyIfMissing: true)]
  }

  private static func fallbackTitle(_ item: CaptureItem, descriptor: QuickCaptureObjectDescriptor) -> String {
    descriptor.titleFallbacks[item.audio == nil ? .text : .voice] ?? descriptor.label
  }

  static func toml(format: String, id: String, timestamp: String, fields: [String: QuickCaptureDefaultValue]) -> String {
    var lines = [
      "format = \(literal(.string(format)))",
      "id = \(literal(.string(id)))",
      "createdAt = \(literal(.string(timestamp)))",
      "updatedAt = \(literal(.string(timestamp)))",
    ]
    for key in fields.keys.sorted() {
      if let value = fields[key] { lines.append("\(key) = \(literal(value))") }
    }
    return lines.joined(separator: "\n") + "\n"
  }

  static func literal(_ value: QuickCaptureDefaultValue) -> String {
    switch value {
    case .string(let string):
      return "\"\(TomlString.escaped(string))\""
    case .bool(let bool):
      return bool ? "true" : "false"
    case .number(let number):
      return number.rounded() == number ? String(Int(number)) : String(number)
    case .array(let values):
      return "[\(values.map(literal).joined(separator: ", "))]"
    }
  }

  /// Escapes a markdown link label the same way `escapeMarkdownLinkText` does (shared contract).
  static func markdownLinkText(_ value: String) -> String {
    var out = ""
    for character in value {
      if "\\[]*_`".contains(character) { out.append("\\") }
      out.append(character)
    }
    return out
  }

  /// `[title](poutine://object/<id>)` with the id percent-encoded (`encodeURIComponent`).
  static func objectReferenceMarkdown(id: String, title: String) -> String {
    let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
    let encoded = id.addingPercentEncoding(withAllowedCharacters: allowed) ?? id
    return "[\(markdownLinkText(title))](poutine://object/\(encoded))"
  }

  private static func nonEmpty(_ value: String) -> String? {
    value.isEmpty ? nil : value
  }

  /// ISO-8601 UTC with milliseconds (`2026-10-12T09:00:00.000Z`), exactly as TS writes
  /// `createdAt`/`updatedAt` (`Date.toISOString`).
  static func iso8601(_ date: Date) -> String {
    UtcTimestamp.string(from: date)
  }
}
