import Foundation
import PoutineCapture

/// The device index reads native quick capture makes (READ-1: bounded registered operations,
/// never a scan of the vault's files; unknown answers nil, READ-2).
extension DeviceIndexOwner {
  private struct IdsArgs: Encodable {
    var ids: [String]
  }

  private struct ObjectRef: Decodable {
    var kind: String
    var id: String
  }

  private struct TitleCandidatesArgs: Encodable {
    var kind: String
    var limit: Int
  }

  private struct TitleCandidate: Decodable {
    var id: String
    var title: String
  }

  /// The Share sheet's project choices for one vault: up to `limit` active projects
  /// (`objectTitleCandidates`, most recently updated), by name; nil when the owner could not
  /// answer (the previous choices stay).
  public func captureProjectChoices(root: String, client: String, limit: Int = 100) async -> [CaptureProjectOption]? {
    guard let data = SurfacedMobileFailure.optional("mobile.device_index_capture_reads.json_encoder", { try JSONEncoder().encode(TitleCandidatesArgs(kind: "project", limit: limit)) }) else { return nil }
    let read = await nativeRead(client: client, op: "objectTitleCandidates", argsJson: String(decoding: data, as: UTF8.self), root: root)
    guard let candidates = read.decoded([TitleCandidate].self) else { return nil }
    return candidates
      .map { CaptureProjectOption(id: $0.id, name: $0.title.isEmpty ? $0.id : $0.title) }
      .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
  }

  /// The ids of the objects that reference any of `ids` (`objectReferrers`), nil when the owner
  /// could not answer.
  public func referrerIds(of ids: [String], root: String, client: String) async -> [String]? {
    guard let data = SurfacedMobileFailure.optional("mobile.device_index_capture_reads.json_encoder_2", { try JSONEncoder().encode(IdsArgs(ids: ids)) }) else { return nil }
    let read = await nativeRead(client: client, op: "objectReferrers", argsJson: String(decoding: data, as: UTF8.self), root: root)
    return read.decoded([ObjectRef].self)?.map(\.id)
  }
}
