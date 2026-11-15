import Foundation

/// Why a peer's history of this vault and this device's may not merge although they share no
/// commit (SY6, `UnrelatedHistoryRule` in PoutineGitCore).
public enum UnrelatedHistoryCause: String, Codable, Equatable, Sendable {
  /// This device's history is a Fresh restore of the peer's (option A: the vault keeps its id).
  case restoredHere
  /// The peer's history is a Fresh restore of this device's.
  case restoredOnPeer
  /// Neither is a restore, but the peer has synced this vault before: one of the two histories
  /// was made again (its .git deleted and re-created). A device joining for the
  /// first time is not this: its own history merges as a join.
  case startedOver
  /// Not unrelated: the peer's new head shares history with the head this device holds for an
  /// unresolved conflict (its parked import) but drops that head's commits (the peer's history
  /// was rolled back or rewritten past it, FORK-CHOICE). The question's `localHead` is the parked
  /// head and `incomingHead` the peer's new one; `localSide` and `incomingSide` sum up each.
  case forked

  /// What happened, naming the peer by its paired name.
  public func explanation(peer: String) -> String {
    switch self {
    case .restoredHere: "This vault was restored from a backup as a new history, and \(peer) still has the old one."
    case .restoredOnPeer: "\(peer)'s copy of this vault was restored from a backup as a new history."
    case .startedOver: "\(peer)'s copy of this vault and this device's no longer share any history: one of them was started over."
    case .forked: "\(peer)'s history was rolled back or rewritten past the changes this device holds for an unresolved conflict with it."
    }
  }
}

/// A peer's history of this vault that shares no commit with this device's and may not merge
/// with it (`UnrelatedHistoryCause`). The merge refuses it (`UnrelatedHistoryRule` in
/// PoutineGitCore): sync with that peer pauses and each device asks its user which side to keep.
/// Nothing is merged until the user answers, and a union of the two histories is never made
/// silently.
/// One side of a forked history (`UnrelatedHistoryCause.forked`) since the commit both share:
/// how many commits it adds and the files they change (`files` holds the first
/// `UnrelatedHistories.summaryFileLimit` of `fileCount`), so the question can show each side.
public struct HistorySideSummary: Codable, Equatable, Sendable {
  public var commits: Int
  public var fileCount: Int
  public var files: [String]

  public init(commits: Int, fileCount: Int, files: [String]) {
    self.commits = commits
    self.fileCount = fileCount
    self.files = files
  }
}

public struct UnrelatedHistoryQuestion: Codable, Equatable, Sendable {
  /// The peer the history came from (one question per peer: a later round updates it).
  public var id: String
  public var device: String
  /// The peer's name from the trust store (its pairing), so the question can name it.
  public var deviceName: String
  public var localHead: String
  public var incomingHead: String
  /// The root commits of the peer's history: "Keep this device's" remembers them.
  public var incomingRoots: [String]
  public var cause: UnrelatedHistoryCause
  public var askedAt: String
  /// The user kept this device's history ("Keep this device's"): sync with the peer stays paused
  /// and the history is not asked about again until the user asks again (`askAgain`).
  public var declined: Bool
  /// `.forked` only: this device's parked side and the peer's new side since their merge base.
  public var localSide: HistorySideSummary?
  public var incomingSide: HistorySideSummary?

  public init(
    id: String, device: String, deviceName: String, localHead: String, incomingHead: String, incomingRoots: [String], cause: UnrelatedHistoryCause, askedAt: String,
    declined: Bool = false, localSide: HistorySideSummary? = nil, incomingSide: HistorySideSummary? = nil
  ) {
    self.id = id
    self.device = device
    self.deviceName = deviceName
    self.localHead = localHead
    self.incomingHead = incomingHead
    self.incomingRoots = incomingRoots
    self.cause = cause
    self.askedAt = askedAt
    self.declined = declined
    self.localSide = localSide
    self.incomingSide = incomingSide
  }
}

public enum UnrelatedHistoryDecision: String, Codable, Sendable {
  /// Keep this device's history: the peer's stays refused (sync with it stays paused) and is
  /// not asked about again until the user asks again. For `.forked`: the parked head stays
  /// pending for the conflict, the peer's heads that drop it are taken as no change (sync goes
  /// on), its refused head is kept under `refs/poutine/kept-history/`, and the peer gets the
  /// parked commits with this device's resolution of the conflict.
  case keepLocal
  /// Use the peer's history: this device's main moves to the peer's head (the old head is kept
  /// under `refs/poutine/kept-history/`), so the next sync goes on from there. For `.forked`:
  /// main stays; the parked head is kept under `refs/poutine/kept-history/` and dropped from
  /// the conflict (its merge output leaves the working tree and its conflicts settle), so the
  /// next sync merges the peer's new head instead.
  case keepIncoming
  /// Undoes `keepLocal`: the declined history is forgotten, so the next sync with the peer
  /// fetches it again and asks.
  case askAgain
}

public enum UnrelatedHistoriesError: Error, Equatable, LocalizedError, Sendable, SyncErrorClassifying {
  /// W1: a declined history waits on the user's answer; an unreadable or unknown question is not a conflict.
  public var syncErrorClass: SyncErrorClass {
    switch self {
    case .declined: .conflict
    case .unreadable, .unknownQuestion: .other
    }
  }

  case unreadable
  case unknownQuestion(String)
  /// The user kept this device's history over `device`'s (its paired name), which is still the
  /// declined one: nothing was fetched or merged, and sync with it stays paused.
  case declined(device: String, cause: UnrelatedHistoryCause)

  public var errorDescription: String? {
    switch self {
    case .unreadable:
      return "The sync question about a restored vault can't be read; nothing was merged."
    case .unknownQuestion(let id):
      return "No sync question about \(id)'s history waits for that answer (a later sync may have settled it)."
    case .declined(let device, let cause):
      return "\(cause.explanation(peer: device)) You kept this device's history, so sync with \(device) stays paused until you ask again."
    }
  }
}

public enum UnrelatedHistories {
  /// Device-local (under `.poutine/`, which never syncs): each device asks its own user.
  public static let relativePath = ".poutine/sync/unrelated-histories.json"

  /// The most file paths a `HistorySideSummary` names.
  public static let summaryFileLimit = 5

  /// The ref that keeps a refused history's commits while its question is open.
  public static func incomingRef(device: String) -> String { "refs/poutine/unrelated-history/\(device)" }

  /// The ref "Use the peer's" leaves the replaced head under.
  public static func keptRef(device: String, at date: Date = Date()) -> String {
    // A unique suffix: two answers in one second (keep, Ask Again, take) must not overwrite the
    // first kept head (STORE-1).
    "refs/poutine/kept-history/\(device)-\(Int(date.timeIntervalSince1970))-\(UUID().uuidString.prefix(8).lowercased())"
  }

  struct Stored: Codable, Equatable {
    /// One per peer: open, or declined until the user asks again.
    var questions: [UnrelatedHistoryQuestion] = []
  }

  private static func url(_ repoPath: URL) -> URL { repoPath.appendingPathComponent(relativePath) }

  /// A missing file is nothing asked; a file that can't be decoded throws (STORE-4), so an
  /// unreadable record is never read as "no question" and the merge stays refused.
  static func load(repoPath: URL) throws -> Stored {
    let file = url(repoPath)
    guard FileManager.default.fileExists(atPath: file.path) else { return Stored() }
    guard let stored = SurfacedSyncFailure.optional("sync.unrelated_histories.load_8126", absentIfMissing: true, { try JSONDecoder().decode(Stored.self, from: Data(contentsOf: file)) }) else {
      throw UnrelatedHistoriesError.unreadable
    }
    return stored
  }

  private static func save(_ stored: Stored, repoPath: URL) throws {
    try SyncSidecarFile.write(stored == Stored() ? nil : stored, to: url(repoPath))
  }

  /// The questions, open and declined, oldest first.
  public static func list(repoPath: URL) throws -> [UnrelatedHistoryQuestion] {
    try load(repoPath: repoPath).questions
  }

  /// Records (or refreshes) the question for `question.id`. A history whose every root the
  /// user already declined is not asked about again: it is recorded as declined at its head
  /// (`declined(id:head:)`), so the next sync with that peer refuses it unfetched. Returns
  /// whether a question is open.
  @discardableResult
  public static func ask(_ question: UnrelatedHistoryQuestion, repoPath: URL) throws -> Bool {
    var stored = try load(repoPath: repoPath)
    let declinedRoots = Set(stored.questions.filter(\.declined).flatMap(\.incomingRoots))
    var recorded = question
    recorded.declined = !question.incomingRoots.isEmpty && Set(question.incomingRoots).isSubset(of: declinedRoots)
    stored.questions.removeAll { $0.id == question.id }
    stored.questions.append(recorded)
    try save(stored, repoPath: repoPath)
    return !recorded.declined
  }

  /// The declined question for `id` when the peer's head is still `head`, the one declined (or
  /// refused since without a question): a sync with that peer refuses it before it asks for or
  /// receives anything, instead of fetching the same history again on every sync (32g).
  public static func declined(id: String, head: String, repoPath: URL) throws -> UnrelatedHistoryQuestion? {
    try load(repoPath: repoPath).questions.first { $0.id == id && $0.cause != .forked && $0.declined && $0.incomingHead == head }
  }

  /// The declined question for `id` when every root in `roots` is one that question already
  /// declined, or when `roots` names none and that peer's history was already declined. A push
  /// of a head that moved on past the declined history names those roots on its manifest, so it
  /// is refused before the bundle is taken (32j). A manifest that names no roots is the same
  /// refusal (S39): omitting them must not re-send the history. A root this question did not
  /// decline is not a match.
  public static func declined(id: String, roots: [String], repoPath: URL) throws -> UnrelatedHistoryQuestion? {
    let claimed = Set(roots)
    return try load(repoPath: repoPath).questions.first { question in
      question.id == id && question.cause != .forked && question.declined && claimed.isSubset(of: Set(question.incomingRoots))
    }
  }

  /// The `.forked` question for `id`, open or declined (FORK-CHOICE). The two `declined` lookups
  /// above never match one: a forked head shares this vault's roots and is fetched as usual;
  /// the import decides it (`BundledLibGit2RepositoryDriver.importBundle`).
  public static func forked(id: String, repoPath: URL) throws -> UnrelatedHistoryQuestion? {
    try load(repoPath: repoPath).questions.first { $0.id == id && $0.cause == .forked }
  }

  /// Drops the question for `id`, open or declined, without an answer: the two histories share
  /// a commit again (the other device's user took this one's). Nothing recorded is no change.
  public static func forget(id: String, repoPath: URL) throws {
    var stored = try load(repoPath: repoPath)
    guard stored.questions.contains(where: { $0.id == id }) else { return }
    stored.questions.removeAll { $0.id == id }
    try save(stored, repoPath: repoPath)
  }

  /// The question for `id` that waits for `decision`: an open one for `.keepLocal` and
  /// `.keepIncoming`, a declined one for `.askAgain`.
  public static func question(id: String, awaiting decision: UnrelatedHistoryDecision, repoPath: URL) throws -> UnrelatedHistoryQuestion {
    guard let question = try load(repoPath: repoPath).questions.first(where: { $0.id == id }),
          question.declined == (decision == .askAgain) else { throw UnrelatedHistoriesError.unknownQuestion(id) }
    return question
  }

  /// Settles the question for `id` (`question(id:awaiting:)`) and returns it. `.keepLocal` keeps
  /// it as declined, so its history is not asked about again; `.keepIncoming` and `.askAgain`
  /// drop it (a later sync asks again about a history it still refuses).
  @discardableResult
  public static func settle(id: String, decision: UnrelatedHistoryDecision, repoPath: URL) throws -> UnrelatedHistoryQuestion {
    let question = try question(id: id, awaiting: decision, repoPath: repoPath)
    var stored = try load(repoPath: repoPath)
    stored.questions.removeAll { $0.id == id }
    if decision == .keepLocal {
      var declined = question
      declined.declined = true
      stored.questions.append(declined)
    }
    try save(stored, repoPath: repoPath)
    return question
  }
}
