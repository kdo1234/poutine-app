import Foundation

// Q1/Q2 quick capture: one captured thing (typed text, a recording, a shared
// link/text/file) as it sits in the zero-loss outbox, before and after it
// lands in the vault. Dependency-free so the app, its extensions (Share,
// widgets, Safari) and the Watch app can all link it.

/// What a capture becomes in the vault. Voice/typed captures are tasks by
/// default; "Make note" converts one to a note.
/// A shared link, image, or file becomes a source. Shared text becomes a note.
public enum CaptureTarget: String, Codable, Sendable, CaseIterable {
  case task
  case note
  case source

  /// A voice/typed capture's target, from the quick-capture rules (task).
  public static var captureDefault: CaptureTarget {
    QuickCaptureRules.defaultObjectKind == .note ? .note : .task
  }
}

public enum CaptureState: String, Codable, Sendable {
  /// Audio is still being written (or the app died while it was).
  case recording
  /// Durable in the outbox, waiting for transcription and/or the vault write.
  case pending
  /// In the vault; kept briefly so the pending list can show it and offer "Make note".
  case saved
  /// The last attempt failed; retried on the next pass (never dropped).
  case failed
}

public struct CaptureAudio: Codable, Equatable, Sendable {
  /// File name inside the capture's outbox directory (16-bit PCM WAV).
  public var fileName: String
  public var sampleRate: Double
  public var channels: Int

  public init(fileName: String, sampleRate: Double, channels: Int) {
    self.fileName = fileName
    self.sampleRate = sampleRate
    self.channels = channels
  }
}

public struct CaptureAttachment: Codable, Equatable, Sendable {
  /// File name inside the capture's `attachments/` directory.
  public var fileName: String
  public var originalName: String
  public var mimeType: String
  public var byteSize: Int

  public init(fileName: String, originalName: String, mimeType: String, byteSize: Int) {
    self.fileName = fileName
    self.originalName = originalName
    self.mimeType = mimeType
    self.byteSize = byteSize
  }
}

/// A file handed to the outbox with a capture (copied in before the capture becomes visible).
public struct CaptureAttachmentInput: Sendable {
  public enum Content: Sendable {
    case file(URL)
    case data(Data)
  }

  public var content: Content
  public var originalName: String
  public var mimeType: String

  public init(file: URL, originalName: String? = nil, mimeType: String) {
    self.content = .file(file)
    self.originalName = originalName ?? file.lastPathComponent
    self.mimeType = mimeType
  }

  public init(data: Data, originalName: String, mimeType: String) {
    self.content = .data(data)
    self.originalName = originalName
    self.mimeType = mimeType
  }
}

public struct CaptureSavedObject: Codable, Equatable, Sendable {
  /// The primary object (the task, note or source the capture became).
  public var objectId: String
  public var target: CaptureTarget
  /// Every vault file written for the capture, vault-relative.
  public var relativePaths: [String]
  public var vaultRoot: String
  public var savedAt: Date
  /// When the vault files were committed and handed to the app's index, like an
  /// in-app save. Nil until then (captures saved before publishing existed too),
  /// so a pass retries it; a published capture is never published again.
  public var publishedAt: Date?
  /// Files this save removed (a task "Make note" replaced), published with it.
  public var removedPaths: [String]?

  public init(objectId: String, target: CaptureTarget, relativePaths: [String], vaultRoot: String, savedAt: Date, removedPaths: [String]? = nil) {
    self.objectId = objectId
    self.target = target
    self.relativePaths = relativePaths
    self.vaultRoot = vaultRoot
    self.savedAt = savedAt
    self.publishedAt = nil
    self.removedPaths = removedPaths
  }
}

public struct CaptureItem: Codable, Equatable, Sendable, Identifiable {
  public static let currentFormat = "poutine.capture.v1"

  public var format: String
  /// Stable capture id (UUID); dedupe key and the seed of every vault object id.
  public var id: String
  public var createdAt: Date
  /// Where it came from: action_button, control, widget, siri, in_app, share, safari, watch, …
  public var source: String
  public var target: CaptureTarget
  /// Typed or shared text, or the transcript once the audio is transcribed.
  public var text: String
  public var url: String?
  public var title: String?
  public var projectId: String?
  /// What a file source made from `attachments` links to (a task, people, a chat). Any of them gives that source a fresh id.
  public var taskId: String?
  public var people: [String]?
  public var chatId: String?
  public var audio: CaptureAudio?
  /// Set when `text` holds the durable transcript of `audio` (the audio may then be deleted).
  public var transcribedAt: Date?
  /// The names in the capture's first line the processor resolved, once, to one person each
  /// (name → person id; QuickAddReader). Recorded before the first plan, so every plan of this
  /// capture reads the same assignees.
  public var quickAddPeople: [String: String]?
  public var attachments: [CaptureAttachment]
  public var state: CaptureState
  public var attempts: Int
  public var lastError: String?
  /// A code for `lastError` the renderer words itself (`permission-<kind>`), nil for any other failure.
  public var lastErrorCode: String?
  /// Why a pending capture waits (its vault can't be opened yet), or where a saved one went
  /// when it is not the Capture vault (that vault is gone from this device). Shown on its row.
  public var notice: String?
  public var saved: CaptureSavedObject?
  /// The device that captured it when not this one (e.g. the Watch).
  public var originDeviceId: String?

  public init(
    id: String = UUID().uuidString,
    createdAt: Date = Date(),
    source: String,
    target: CaptureTarget = .captureDefault,
    text: String = "",
    url: String? = nil,
    title: String? = nil,
    projectId: String? = nil,
    taskId: String? = nil,
    people: [String]? = nil,
    chatId: String? = nil,
    audio: CaptureAudio? = nil,
    attachments: [CaptureAttachment] = [],
    state: CaptureState = .pending,
    originDeviceId: String? = nil
  ) {
    self.format = Self.currentFormat
    self.id = id
    self.createdAt = createdAt
    self.source = source
    self.target = target
    self.text = text
    self.url = url
    self.title = title
    self.projectId = projectId
    self.taskId = taskId
    self.people = people
    self.chatId = chatId
    self.audio = audio
    self.transcribedAt = nil
    self.attachments = attachments
    self.state = state
    self.attempts = 0
    self.lastError = nil
    self.lastErrorCode = nil
    self.notice = nil
    self.saved = nil
    self.originDeviceId = originDeviceId
  }

  /// Audio that has not been turned into durable text yet.
  public var needsTranscription: Bool {
    audio != nil && transcribedAt == nil
  }

  /// Not in the vault yet (pending, failed or an interrupted recording).
  public var isOutstanding: Bool {
    state != .saved
  }
}
