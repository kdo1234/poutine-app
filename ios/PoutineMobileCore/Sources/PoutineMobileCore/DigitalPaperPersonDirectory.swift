import Foundation
import PoutineSyncCore

/// What the paper editor reads people through: the process's device index owner (READ-6,
/// READ-7), in-process; tests inject their own.
public protocol DigitalPaperPersonReads: AnyObject, Sendable {
  func resolvePerson(_ text: String, currentUserId: String, root: String, client: String) async -> IndexedPersonResolution
  func people(ids: [String], root: String, client: String) async -> IndexedPeopleAnswer
  /// The survivor of each merged-away id that has one; nil when the owner can't answer.
  func personRedirects(ids: [String], root: String, client: String) async -> [String: String]?
  func personPage(limit: Int, root: String, client: String) async -> IndexedPeopleAnswer
  /// `handler` runs (on any thread) after a batch changed people or replaced a vault's index.
  func observePeopleChanges(_ handler: @escaping @Sendable () -> Void) -> UUID
  func stopObservingPeopleChanges(_ id: UUID)
  func cancelClient(_ client: String)
}

extension DeviceIndexOwner: DigitalPaperPersonReads {
  public func observePeopleChanges(_ handler: @escaping @Sendable () -> Void) -> UUID {
    events.subscribe { event in
      // A person row changed (a rename, a merge, a new person), or a vault's whole index was
      // replaced or became readable (`*`).
      if event.changed.contains(where: { $0.kind == VaultObjectDirectories.person || $0.kind == IndexChangedObject.everything.kind }) { handler() }
    }
  }

  public func stopObservingPeopleChanges(_ id: UUID) {
    events.unsubscribe(id)
  }
}

/// The paper editor's people, read through the device index owner and never from the vault's
/// person files (READ-1, KIND-3):
/// - a row's assignee and the page's participants are person ids, shown by the person's current
///   name (`displayName(forId:)`, refetched whenever the owner reports a person change, so a
///   rename shows at once) and checked by id (`personExists`); an id merged into another person
///   (a row written before the merge synced) is that survivor, so it never offers "Add person";
/// - handwritten or typed assignee text is resolved once, at its choosing moment, by the owner's
///   resolver (`resolve`): the id only when exactly one person matches;
/// - a chooser lists a bounded page (`loadPage` when it opens, `cachedPage` for a menu built at layout).
/// While the owner can't answer (not installed, the vault not built yet, a failed read) every
/// answer is unknown (`nil`, `.unavailable`): nothing is resolved, guessed or offered (READ-2,
/// READ-5). Render-time lookups answer from the cache and ask the owner for what is missing;
/// `onChange` runs when an answer changes what they return.
@MainActor
public final class DigitalPaperPersonDirectory {
  /// How many people a chooser lists (favourites first, then by name).
  public static let pageLimit = 50

  private final class Registration: Sendable {
    let reads: (any DigitalPaperPersonReads)?
    let client: String
    let observation: UUID?

    init(reads: (any DigitalPaperPersonReads)?, client: String, observation: UUID?) {
      self.reads = reads
      self.client = client
      self.observation = observation
    }

    func close() {
      if let observation { reads?.stopObservingPeopleChanges(observation) }
      reads?.cancelClient(client)
    }

    deinit { close() }
  }

  private let reads: (any DigitalPaperPersonReads)?
  private let root: String
  private let currentUserId: String
  private let client: String
  private let onChange: @MainActor () -> Void
  private var registration: Registration?

  /// Answered by the owner: the person, or that there is none (`absent`).
  private var people: [String: IndexedPerson] = [:]
  private var absent: Set<String> = []
  /// The owner could not answer for these ids (until its next change broadcast).
  private var unknownIds: Set<String> = []
  /// People this editor just created (written through the web layer), until the index has them.
  private var created: [String: IndexedPerson] = [:]
  private var resolutions: [String: IndexedPersonResolution] = [:]
  private var pageAnswer: IndexedPeopleAnswer?
  private var paperRequest: Int?
  private var pendingIds: Set<String> = []
  private var fetchScheduled = false
  private var idRequests: [String: Int] = [:]
  private var textRequests: [String: Int] = [:]
  private var requestCount = 0

  public init(reads: (any DigitalPaperPersonReads)?, root: String, currentUserId: String, onChange: @escaping @MainActor () -> Void) {
    self.reads = reads
    self.root = root
    self.currentUserId = currentUserId.trimmingCharacters(in: .whitespacesAndNewlines)
    self.client = "native-paper-editor-\(UUID().uuidString)"
    self.onChange = onChange
    let observation = reads?.observePeopleChanges { [weak self] in
      Task { @MainActor in self?.peopleChanged() }
    }
    registration = Registration(reads: reads, client: client, observation: observation)
  }

  /// Stops listening and cancels this editor's reads (the editor closed).
  public func close() {
    registration?.close()
    registration = nil
  }

  // MARK: By id (render time)

  /// The person `id` names, once the owner answered; nil while unknown or when there is none.
  public func person(forId rawId: String) -> IndexedPerson? {
    let id = rawId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !id.isEmpty else { return nil }
    if let person = people[id] ?? created[id] { return person }
    request(id)
    return nil
  }

  /// The current name of the person `id` names (nil while unknown or when there is none).
  public func displayName(forId id: String) -> String? {
    person(forId: id)?.displayName
  }

  /// Whether a person with this id exists: true or false once the owner answered, nil while unknown.
  public func personExists(_ rawId: String) -> Bool? {
    let id = rawId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !id.isEmpty else { return false }
    if people[id] != nil || created[id] != nil { return true }
    if absent.contains(id) { return false }
    request(id)
    return nil
  }

  /// A person this editor created (the web layer writes the file): shown by name until indexed.
  public func noteCreated(_ person: IndexedPerson) {
    created[person.id] = person
    absent.remove(person.id)
    onChange()
  }

  // MARK: Text (choosing moments)

  /// `text`'s resolution if it was resolved already (nil: not yet; it is being asked for).
  public func cachedResolution(for rawText: String) -> IndexedPersonResolution? {
    let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return IndexedPersonResolution.none }
    if let resolution = resolutions[text] { return resolution }
    if textRequests[text] == nil { startResolving(text) }
    return nil
  }

  /// Resolves `text` through the owner (handwriting recognized, a name typed): the id only
  /// when exactly one person matches.
  public func resolve(_ rawText: String) async -> IndexedPersonResolution {
    let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return .none }
    let request = nextRequest()
    textRequests[text] = request
    return await resolve(text, request: request)
  }

  private func startResolving(_ text: String) {
    let request = nextRequest()
    textRequests[text] = request
    Task { @MainActor in _ = await self.resolve(text, request: request) }
  }

  private func resolve(_ text: String, request: Int) async -> IndexedPersonResolution {
    let answer: IndexedPersonResolution
    if let reads {
      answer = await reads.resolvePerson(text, currentUserId: currentUserId, root: root, client: client)
    } else {
      answer = .unavailable("The device index is not running.")
    }
    guard textRequests[text] == request else { return resolutions[text] ?? answer }
    textRequests[text] = nil
    var changed = resolutions[text] != answer
    resolutions[text] = answer
    if case .resolved(let id, _, let person?) = answer, people[id] != person {
      people[id] = person
      absent.remove(id)
      changed = true
    }
    if changed { onChange() }
    return answer
  }

  // MARK: Choosers

  /// A chooser's people: the first `pageLimit` (favourites first, then by name), read when it opens.
  public func loadPage() async -> IndexedPeopleAnswer {
    let request = nextRequest()
    paperRequest = request
    return await loadPage(request: request)
  }

  /// The chooser page last read (nil: not yet; it is being asked for). Asked again after a person change.
  public func cachedPage() -> IndexedPeopleAnswer? {
    if pageAnswer == nil, paperRequest == nil {
      let request = nextRequest()
      paperRequest = request
      Task { @MainActor in _ = await self.loadPage(request: request) }
    }
    return pageAnswer
  }

  private func loadPage(request: Int) async -> IndexedPeopleAnswer {
    let answer: IndexedPeopleAnswer
    if let reads {
      answer = await reads.personPage(limit: Self.pageLimit, root: root, client: client)
    } else {
      answer = .unavailable("The device index is not running.")
    }
    guard paperRequest == request else { return pageAnswer ?? answer }
    paperRequest = nil
    var changed = pageAnswer != answer
    pageAnswer = answer
    if case .people(let page) = answer {
      for person in page where people[person.id] != person {
        people[person.id] = person
        absent.remove(person.id)
        changed = true
      }
    }
    if changed { onChange() }
    return answer
  }

  // MARK: Fetching

  private func nextRequest() -> Int {
    requestCount += 1
    return requestCount
  }

  private func request(_ id: String) {
    guard reads != nil, idRequests[id] == nil, !unknownIds.contains(id), !pendingIds.contains(id) else { return }
    pendingIds.insert(id)
    guard !fetchScheduled else { return }
    fetchScheduled = true
    // Every id a render pass asks for, in one read.
    Task { @MainActor in self.fetchPending() }
  }

  private func fetchPending() {
    fetchScheduled = false
    let ids = pendingIds.sorted()
    pendingIds = []
    guard !ids.isEmpty else { return }
    fetch(ids)
  }

  private func fetch(_ ids: [String]) {
    guard let reads else { return }
    let request = nextRequest()
    for id in ids { idRequests[id] = request }
    Task { @MainActor in
      var answer = await reads.people(ids: ids, root: self.root, client: self.client)
      var survivors: [String: IndexedPerson] = [:]
      if case .people(let found) = answer {
        // An id no person holds may have been merged away: it is its survivor (KIND-3), not absent.
        let foundIds = Set(found.map(\.id))
        let missing = ids.filter { !foundIds.contains($0) }
        if !missing.isEmpty {
          switch await self.survivors(of: missing, reads: reads) {
          case .some(let people): survivors = people
          case .none: answer = .unavailable("The device index could not answer for merged people.")
          }
        }
      }
      self.apply(answer, ids: ids, request: request, survivors: survivors)
    }
  }

  /// The surviving person of each merged-away id among `ids` (nil when the owner can't answer).
  private func survivors(of ids: [String], reads: any DigitalPaperPersonReads) async -> [String: IndexedPerson]? {
    guard let redirects = await reads.personRedirects(ids: ids, root: root, client: client) else { return nil }
    let survivorIds = Array(Set(redirects.values)).sorted()
    guard !survivorIds.isEmpty else { return [:] }
    guard case .people(let people) = await reads.people(ids: survivorIds, root: root, client: client) else { return nil }
    let byId = Dictionary(people.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    return redirects.compactMapValues { byId[$0] }
  }

  private func apply(_ answer: IndexedPeopleAnswer, ids: [String], request: Int, survivors: [String: IndexedPerson] = [:]) {
    let current = ids.filter { idRequests[$0] == request }
    for id in current { idRequests[id] = nil }
    guard !current.isEmpty else { return }
    var changed = false
    switch answer {
    case .people(let found):
      var byId = Dictionary(found.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
      for (mergedId, person) in survivors where byId[mergedId] == nil { byId[mergedId] = person }
      for id in current {
        unknownIds.remove(id)
        if let person = byId[id] {
          if people[id] != person { changed = true }
          people[id] = person
          absent.remove(id)
          // The index has the person this editor created: its row is the current one.
          created[id] = nil
        } else {
          if people[id] != nil || !absent.contains(id) { changed = true }
          people[id] = nil
          absent.insert(id)
        }
      }
    case .unavailable:
      // Unknown, not absent: asked again after the owner's next change broadcast (a vault that
      // becomes readable broadcasts `*`).
      for id in current where people[id] == nil && !absent.contains(id) { unknownIds.insert(id) }
    }
    if changed { onChange() }
  }

  /// The owner reported a person change: every answer is asked again (old answers stay shown
  /// until the new ones arrive).
  private func peopleChanged() {
    let ids = Set(people.keys).union(absent).union(created.keys).union(unknownIds).subtracting(idRequests.keys)
    unknownIds = []
    if !ids.isEmpty { fetch(ids.sorted()) }
    for text in resolutions.keys where textRequests[text] == nil { startResolving(text) }
    if pageAnswer != nil, paperRequest == nil {
      let request = nextRequest()
      paperRequest = request
      Task { @MainActor in _ = await self.loadPage(request: request) }
    }
  }
}
