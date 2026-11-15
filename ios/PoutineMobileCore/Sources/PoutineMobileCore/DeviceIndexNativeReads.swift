import Foundation
import PoutineCapture

/// A native screen's read of the device index (`DeviceIndexOwner.nativeRead`): the operation's
/// value as plain JSON (the wire packing undone), or why the owner could not answer. A screen
/// treats `.unavailable` as unknown and fails closed (READ-2, READ-5): it never falls back to
/// reading the vault's files itself (READ-1).
public enum NativeIndexRead: Equatable, Sendable {
  case value(Data)
  case unavailable(String)

  /// From the owner's outcome JSON (`{ ok, value }` or `{ ok: false, reason }`, wire-packed values).
  init(outcomeJson: String) {
    guard let outcome = (SurfacedMobileFailure.optional("mobile.device_index_native_reads.json_object", { try JSONSerialization.jsonObject(with: Data(outcomeJson.utf8), options: [.fragmentsAllowed]) })) as? [String: Any] else {
      self = .unavailable("The device index answered something unreadable.")
      return
    }
    guard outcome["ok"] as? Bool == true else {
      self = .unavailable(outcome["reason"] as? String ?? "failed")
      return
    }
    let value = Self.unpacked(outcome["value"] ?? NSNull())
    guard let data = SurfacedMobileFailure.optional("mobile.device_index_native_reads.data", { try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]) }) else {
      self = .unavailable("The device index answered something unreadable.")
      return
    }
    self = .value(data)
  }

  /// The value decoded, or nil when the owner could not answer (or answered another shape).
  public func decoded<T: Decodable>(_ type: T.Type) -> T? {
    guard case .value(let data) = self else { return nil }
    return SurfacedMobileFailure.optional("mobile.device_index_native_reads.json_decoder", { try JSONDecoder().decode(type, from: data) })
  }

  /// src/services/readModel/client/wireValues.ts `unpackIndexValue`: a `{ __poutinePacked,
  /// columns, rows }` page back into its rows, `{ __poutineUndefined }` dropped (null in an array).
  static func unpacked(_ value: Any) -> Any {
    if let array = value as? [Any] { return array.map(unpacked) }
    guard let object = value as? [String: Any] else { return value }
    if (object["__poutineUndefined"] as? Int) == 1 { return NSNull() }
    if (object["__poutinePacked"] as? Int) == 1, let columns = object["columns"] as? [String], let rows = object["rows"] as? [[Any]] {
      return rows.map { row -> [String: Any] in
        var out: [String: Any] = [:]
        for (index, column) in columns.enumerated() where index < row.count && !isUndefinedMarker(row[index]) {
          out[column] = unpacked(row[index])
        }
        return out
      }
    }
    var out: [String: Any] = [:]
    for (key, entry) in object where !isUndefinedMarker(entry) { out[key] = unpacked(entry) }
    return out
  }

  private static func isUndefinedMarker(_ value: Any) -> Bool {
    ((value as? [String: Any])?["__poutineUndefined"] as? Int) == 1
  }
}

// MARK: People

/// A person as the device index holds it (`PersonCandidateRow`, src/services/readModel/personIndex.ts).
public struct IndexedPerson: Codable, Equatable, Sendable {
  public var id: String
  public var firstName: String
  public var lastName: String
  /// Normalized, the primary address first.
  public var emails: [String]
  public var favorite: Bool
  public var archived: Bool
  public var createdAt: String

  public init(id: String, firstName: String, lastName: String = "", emails: [String] = [], favorite: Bool = false, archived: Bool = false, createdAt: String = "") {
    self.id = id
    self.firstName = firstName
    self.lastName = lastName
    self.emails = emails
    self.favorite = favorite
    self.archived = archived
    self.createdAt = createdAt
  }

  /// The person's current name (the id when the person has none): a label, never a reference (KIND-3).
  public var displayName: String {
    let name = [firstName, lastName]
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    return name.isEmpty ? id : name
  }
}

/// Text resolved to a person by the one resolver (src/domain/personResolver.ts) in the owner
/// (the `personTextResolution` operation, src/services/readModel/personResolution.ts).
public enum IndexedPersonResolution: Equatable, Sendable {
  /// Exactly one person (`person`: their row, nil for a "me" whose person is not indexed).
  case resolved(id: String, via: String, person: IndexedPerson?)
  /// Several people match: nobody is picked (KIND-3).
  case ambiguous(ids: [String], via: String)
  case none
  /// The owner could not answer: unknown, so nothing is resolved and nothing is offered (READ-2, READ-5).
  case unavailable(String)

  public var resolvedId: String? {
    if case .resolved(let id, _, _) = self { return id }
    return nil
  }
}

/// People by id, or why the owner could not answer.
public enum IndexedPeopleAnswer: Equatable, Sendable {
  case people([IndexedPerson])
  case unavailable(String)
}

private struct PersonTextResolutionValue: Decodable {
  var status: String
  var id: String?
  var ids: [String]?
  var via: String?
  var person: IndexedPerson?
}

private struct PersonTextResolutionArgs: Encodable {
  var text: String
  var currentUserId: String
}

private struct PersonIdsArgs: Encodable {
  var ids: [String]
}

private struct PersonPageArgs: Encodable {
  var limit: Int
}

extension DeviceIndexOwner {
  /// `text` (handwriting or typing, at its choosing moment) → one person, through the owner's
  /// resolver over the bounded people index (the `personTextResolution` operation).
  public func resolvePerson(_ text: String, currentUserId: String, root: String, client: String) async -> IndexedPersonResolution {
    let read = await nativeRead(client: client, op: "personTextResolution", args: PersonTextResolutionArgs(text: text, currentUserId: currentUserId), root: root)
    if case .unavailable(let message) = read { return .unavailable(message) }
    guard let value = read.decoded(PersonTextResolutionValue.self) else { return .unavailable("The device index answered something unreadable.") }
    switch value.status {
    case "resolved":
      guard let id = value.id, !id.isEmpty else { return .unavailable("The device index resolved nobody's id.") }
      return .resolved(id: id, via: value.via ?? "", person: value.person)
    case "ambiguous":
      return .ambiguous(ids: value.ids ?? [], via: value.via ?? "")
    default:
      return .none
    }
  }

  /// The given people that exist, sorted by id (`personCandidatesByIds`): labels and validity by id.
  public func people(ids: [String], root: String, client: String) async -> IndexedPeopleAnswer {
    let read = await nativeRead(client: client, op: "personCandidatesByIds", args: PersonIdsArgs(ids: ids), root: root)
    if case .unavailable(let message) = read { return .unavailable(message) }
    guard let people = read.decoded([IndexedPerson].self) else { return .unavailable("The device index answered something unreadable.") }
    return .people(people)
  }

  /// The survivor of each merged-away id that has one (`personRedirects`: the synced `mergedIds`
  /// redirect); nil when the owner can't answer (unknown, never "no survivor").
  public func personRedirects(ids: [String], root: String, client: String) async -> [String: String]? {
    let read = await nativeRead(client: client, op: "personRedirects", args: PersonIdsArgs(ids: ids), root: root)
    if case .unavailable = read { return nil }
    return read.decoded([String: String].self)
  }

  /// The first `limit` people, favourites first, then by name (`personContextPage`): a chooser's bounded page.
  public func personPage(limit: Int, root: String, client: String) async -> IndexedPeopleAnswer {
    let read = await nativeRead(client: client, op: "personContextPage", args: PersonPageArgs(limit: limit), root: root)
    if case .unavailable(let message) = read { return .unavailable(message) }
    guard let people = read.decoded([IndexedPerson].self) else { return .unavailable("The device index answered something unreadable.") }
    return .people(people)
  }

  private func nativeRead(client: String, op: String, args: some Encodable, root: String) async -> NativeIndexRead {
    guard let data = SurfacedMobileFailure.optional("mobile.device_index_native_reads.json_encoder", { try JSONEncoder().encode(args) }) else { return .unavailable("The read's arguments could not be encoded.") }
    return await nativeRead(client: client, op: op, argsJson: String(decoding: data, as: UTF8.self), root: root)
  }
}
