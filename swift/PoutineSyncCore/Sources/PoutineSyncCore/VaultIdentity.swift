import Foundation
import PoutineFileProtection
import PoutineJSHost
import PoutineRegistry
import Synchronization

/// Reads a vault's durable identity (`vaultId`) from the synced
/// `settings/settings.yaml` (src/services/vaultIdentityService.ts). The read is the TypeScript
/// settings parser, bundled for the JS host (`PoutineVaultIdentityBundle`, RULE-1). This target
/// names no JavaScriptCore (SYNC-5). The platform edge installs one runtime at process init;
/// a read does not build a context.
///
/// Missing file / missing key / empty value ⇒ nil, unless this device already read or stamped
/// an id for the vault (`readVaultId`). A peer that presents no id is refused when this device
/// has one (`VaultJoinRule`); a device with no id still adopts the peer's. Opening the vault stamps one.
public enum VaultIdentity {
  /// One settings runtime for the process. The first `installRuntime` builds it; reads reuse it.
  private static let installedRuntime = Mutex<(any JSBundleRuntime)?>(nil)
  private static let bundleSpec = JSBundleSpec(
    name: "Poutine vault identity",
    source: PoutineVaultIdentityBundle.source,
    globalName: "PoutineVaultIdentity"
  )

  /// Installs the settings reader and the TOML field reader. The platform edge calls this once,
  /// beside the merge runtime, with the factory it already holds. The first install wins.
  /// A read does not build a context.
  public static func installRuntime(_ factory: @escaping JSBundleRuntimeFactory) {
    installedRuntime.withLock { installed in
      if installed == nil { installed = factory(bundleSpec) }
    }
  }

  private static func withInstalled<T: Sendable>(_ body: @Sendable (any JSBundleRuntime) -> T) -> T {
    installedRuntime.withLock { installed in
      guard let installed else { preconditionFailure("no JavaScript runtime is installed for vault identity") }
      return body(installed)
    }
  }

  /// The installed runtime, for the settings read and the TOML field read. Does not build a context.
  static func withRuntime<T: Sendable>(_ body: @Sendable (any JSBundleRuntime) -> T) -> T {
    withInstalled(body)
  }

  /// Relative path of the settings file inside the vault root.
  public static let settingsRelativePath = "settings/settings.yaml"

  /// Device-local copy of the last id this device read from, or stamped into, the vault's
  /// settings file, under `.poutine/sync` (never synced, never written by a checkout).
  static let recordRelativePath = ".poutine/sync/vault-id.yaml"

  /// The vaultId of the vault rooted at `vaultRoot`: the settings file's, or when that file
  /// reads no id (absent, empty, cut short, no `vaultId` key), the last one this device read
  /// or stamped there (`recordRelativePath`); nil only for a vault that never had one here.
  /// A handshake reads this, and a nil decides `.adopt` (`VaultJoinRule`): a sync's checkout,
  /// another process's write or a hand edit that leaves the file without its id for a moment
  /// must not make a vault that has an id take a peer's (VAULT-ID-WINDOW).
  public static func readVaultId(vaultRoot: URL) -> String? {
    guard let id = settingsVaultId(vaultRoot: vaultRoot) else { return recordedVaultId(vaultRoot: vaultRoot) }
    if recordedVaultId(vaultRoot: vaultRoot) != id { _ = SurfacedSyncFailure.optional("sync.vault_identity.read_vault_id_2019", { try record(id, vaultRoot: vaultRoot) })}
    return id
  }

  /// The user explicitly forgets the vault on this device: the only place the device-local record
  /// goes. Nothing else removes `vault-id.yaml`; a vault whose settings file lost its id keeps the
  /// recorded one (VAULT-ID-WINDOW) until the user forgets the vault, after which a handshake reads
  /// no id and decides `.adopt`. A missing record is no change.
  public static func forget(vaultRoot: URL) throws {
    let url = vaultRoot.appendingPathComponent(recordRelativePath)
    do {
      try VaultFileAccess.remove(url)
    } catch let error as CocoaError where error.code == .fileNoSuchFile {
      return
    }
  }

  /// The id the settings file holds right now, without the device-local record.
  static func settingsVaultId(vaultRoot: URL) -> String? {
    guard let text = VaultText.read(vaultRoot.appendingPathComponent(settingsRelativePath)) else { return nil }
    return parseVaultId(fromYaml: text)
  }

  private static func recordedVaultId(vaultRoot: URL) -> String? {
    VaultText.read(vaultRoot.appendingPathComponent(recordRelativePath)).flatMap(parseVaultId(fromYaml:))
  }

  private static func record(_ vaultId: String, vaultRoot: URL) throws {
    let url = vaultRoot.appendingPathComponent(recordRelativePath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try VaultFileAccess.replace(Data("format: \(settingsFormat)\nvaultId: \(vaultId)\n".utf8), at: url)
  }

  /// The `vaultId` of a settings/settings.yaml text, from the TypeScript reader. Nil when the
  /// text has none or the reader refuses it. Both sides read shared/contracts/vault-identity.
  public static func parseVaultId(fromYaml text: String) -> String? {
    withInstalled { parseVaultId(fromYaml: text, runtime: $0) }
  }

  /// `parseVaultId` on a runtime the caller already holds. Does not build a context.
  static func parseVaultId(fromYaml text: String, runtime: any JSBundleRuntime) -> String? {
    let id = string(runtime, "parseVaultId", text)
    return id.isEmpty ? nil : id
  }

  /// True when the vault is marked shared: `sharedVault: true` in its settings (a vault others can push to).
  /// A file the reader refuses is not marked.
  public static func isSharedVault(vaultRoot: URL) -> Bool {
    guard let text = VaultText.read(vaultRoot.appendingPathComponent(settingsRelativePath)) else { return false }
    return withInstalled { isSharedVault(yaml: text, runtime: $0) }
  }

  static func isSharedVault(yaml text: String, runtime: any JSBundleRuntime) -> Bool {
    bool(runtime, "isSharedVault", text)
  }

  /// True when the vault's settings/settings.yaml exists but the reader refuses it: the vault may
  /// hold an id this device cannot see, so it must not take a peer's (`stamp` would rewrite a file
  /// it cannot read).
  public static func settingsUnreadable(vaultRoot: URL) -> Bool {
    guard let text = VaultText.read(vaultRoot.appendingPathComponent(settingsRelativePath)) else { return false }
    return withInstalled { settingsUnreadable(yaml: text, runtime: $0) }
  }

  static func settingsUnreadable(yaml text: String, runtime: any JSBundleRuntime) -> Bool {
    bool(runtime, "settingsUnreadable", text)
  }

  /// The settings format the TS writer stamps (src/services/vaultSettings.ts vaultSettingsFormat).
  static let settingsFormat = "poutine.settings.v1"

  private static func string(_ runtime: any JSBundleRuntime, _ method: String, _ text: String) -> String {
    switch runtime.call(method, [JSBundleArgument.string(text)]) {
    case let .success(value):
      guard let result = value.stringValue else { preconditionFailure("vault identity \(method) returned \(value)") }
      return result
    case let .failure(failure):
      preconditionFailure("vault identity \(method) failed: \(failure)")
    }
  }

  private static func bool(_ runtime: any JSBundleRuntime, _ method: String, _ text: String) -> Bool {
    switch runtime.call(method, [JSBundleArgument.string(text)]) {
    case let .success(value):
      guard case let .bool(flag) = value else { preconditionFailure("vault identity \(method) returned \(value)") }
      return flag
    case let .failure(failure):
      preconditionFailure("vault identity \(method) failed: \(failure)")
    }
  }
}

extension VaultIdentity {
  /// Rewrite (or insert) the top-level `vaultId:` line of the vault's
  /// settings/settings.yaml, preserving every other line; a file without a top-level
  /// `format:` line (absent or empty) also gets this build's format first, so the TS reader
  /// reads it. Used when a new device adopts the vault identity of the peer it joins
  /// (`VaultJoinRule`). An id that would not read back as itself is refused, and so is a
  /// settings file this reader refuses (`SyncProtocolError.vaultSettingsUnreadable`).
  public static func stamp(vaultRoot: URL, vaultId: String) throws {
    let line = "vaultId: \(vaultId)"
    guard parseVaultId(fromYaml: "format: \(settingsFormat)\n\(line)\n") == vaultId else { throw CocoaError(.fileWriteInvalidFileName) }
    guard !settingsUnreadable(vaultRoot: vaultRoot) else { throw SyncProtocolError.vaultSettingsUnreadable }
    let url = vaultRoot.appendingPathComponent(settingsRelativePath)
    let existing = VaultText.read(url) ?? ""
    var lines = existing.isEmpty ? [] : VaultText.lines(existing)
    if let index = lines.firstIndex(where: { $0.hasPrefix("vaultId:") }) {
      lines[index] = line
    } else {
      lines.insert(line, at: 0)
    }
    if !lines.contains(where: { $0.hasPrefix("format:") }) { lines.insert("format: \(settingsFormat)", at: 0) }
    var text = lines.joined(separator: "\n")
    if !text.hasSuffix("\n") { text += "\n" }
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try VaultFileAccess.replace(Data(text.utf8), at: url)
    try record(vaultId, vaultRoot: vaultRoot)
  }
}

/// The device-local record of the ids a vault took from peers (`SyncSidecarPaths.vaultIdAdoptions`,
/// under `.poutine/sync/`, never synced, and moved with the folder). The live `vault_join` event
/// carries each adoption to the app's settings at once; this record is the durable copy for an
/// event no app-settings owner ran (the app killed or suspended mid-sync, main gone between the
/// stamp and the event). The next vault open carries what it lists and removes it
/// (src/services/vaultIdAdoptionRecord.ts).
public struct VaultIdAdoptionRecord: Codable, Equatable, Sendable {
  public var adoptions: [VaultIdAdoption]

  public init(adoptions: [VaultIdAdoption]) { self.adoptions = adoptions }
}

extension VaultIdentity {
  /// Appends `adoption` to the vault's adoption record, before the stamp it describes, so a stamp
  /// is never on disk without it. A record that does not decode is replaced: it is this device's
  /// own unsynced bookkeeping, and refusing would block the join for good. A vault with no id
  /// before (nothing saved under one) or the same id records nothing.
  public static func recordAdoption(_ adoption: VaultIdAdoption, vaultRoot: URL) throws {
    guard let previous = adoption.previousVaultId, !previous.isEmpty, previous != adoption.vaultId else { return }
    var record = recordedAdoptions(vaultRoot: vaultRoot) ?? VaultIdAdoptionRecord(adoptions: [])
    record.adoptions.append(adoption)
    try SyncSidecarFile.write(record, to: vaultRoot.appendingPathComponent(SyncSidecarPaths.vaultIdAdoptions))
  }

  /// The adoption record of the vault at `vaultRoot`, nil when there is none or it does not decode.
  public static func recordedAdoptions(vaultRoot: URL) -> VaultIdAdoptionRecord? {
    guard let data = FileManager.default.contents(atPath: vaultRoot.appendingPathComponent(SyncSidecarPaths.vaultIdAdoptions).path) else { return nil }
    return SurfacedSyncFailure.optional("sync.vault_identity.adoption_record_decode", { try JSONDecoder().decode(VaultIdAdoptionRecord.self, from: data) })
  }
}

/// Outcome of comparing the two sides' vault identities during the handshake.
public enum VaultJoinDecision: Equatable, Sendable {
  /// Same vault — sync normally.
  case proceed
  /// This device joins the peer's vault: restamp the local id, then sync.
  case adopt(String)
  /// Genuinely different vaults — refuse (`SyncProtocolError.vaultMismatch`).
  case mismatch
  /// This device has a vault id and the peer presented none. Refused
  /// (`SyncProtocolError.missingVaultId`).
  case missingVaultId
  /// This device would join the peer's vault, but it already holds the user's own objects
  /// and has never synced: joining would merge two unrelated vaults. Refused until the user
  /// chooses Join (`SyncProtocolError.vaultJoinNeedsConsent`); Keep separate leaves both.
  case needsConsent
}

/// Vault join rule (S6, J4-1). Every device stamps a random vaultId on first open,
/// so a brand-new device would otherwise be refused by the vault it is joining
/// forever. A device is FRESH when it has never merged a peer (no
/// `refs/remotes/*` tracking refs in its heads — the same heads both sides
/// already exchange, signed). Both sides evaluate this symmetrically:
/// - the peer presents no id and this device has one ⇒ missingVaultId (no unstamped-peer allowance);
/// - neither side has an id ⇒ proceed (nothing to compare);
/// - local has no id and the peer has one ⇒ adopt the peer's;
/// - ids equal ⇒ proceed;
/// - local fresh, peer established ⇒ adopt the peer's;
/// - both fresh ⇒ the lexicographically LARGER id adopts the smaller;
/// - local established, peer fresh ⇒ proceed (the peer adopts ours);
/// - both established ⇒ mismatch.
/// A pairing just made decides first (`VaultJoinRole`): the device that entered the code joins
/// the device that showed it, whichever id is smaller, while it is still fresh. Both devices
/// of the owner's flow are fresh by heads (the first one used its vault but never synced), so the
/// id tie-break alone would ask the owner's device to give up its vault half the time.
/// Adopting is automatic ONLY when the local vault has no user objects (decision D1); a
/// device that would adopt while holding its own objects gets `needsConsent` unless the user
/// chose Join for this peer. The peer runs the same rule, so whichever side would give up
/// its identity is the one that asks. The remote relay never adopts: a relay bound to
/// another vault id is refused (`RemoteGitRelayError.wrongVault`).
/// This device's side of a pairing it just made with a peer (`LanTcpSyncTransport` holds it
/// until the first sync with that peer, in `VaultPairingRoles`).
public enum VaultJoinRole: String, Sendable, Equatable, Codable {
  /// Entered the peer's code: joins the peer's vault.
  case joining
  /// Showed the code: the peer joins this vault, and this device binds it to a member.
  case hosting
}

/// The pairing roles of a vault's peers not synced with yet, kept device-local under
/// `.poutine/sync` (never synced), so a restart between pairing and the first sync keeps them
/// and the join still goes the way the pairing decided.
public struct VaultPairingRoles: Sendable {
  static let relativePath = ".poutine/sync/pairing-roles.json"
  public let vaultRoot: URL

  public init(vaultRoot: URL) { self.vaultRoot = vaultRoot }

  private var url: URL { vaultRoot.appendingPathComponent(Self.relativePath) }

  public func all() -> [String: VaultJoinRole] {
    guard let data = SurfacedSyncFailure.optional("sync.vault_identity.all_11464", absentIfMissing: true, { try Data(contentsOf: url) }) else { return [:] }
    return (SurfacedSyncFailure.optional("sync.vault_identity.all_11523", { try JSONDecoder().decode([String: VaultJoinRole].self, from: data) })) ?? [:]
  }

  public func role(of peerId: String) -> VaultJoinRole? { all()[peerId] }

  public func set(_ role: VaultJoinRole?, for peerId: String) throws {
    var roles = all()
    guard roles[peerId] != role else { return }
    roles[peerId] = role
    let files = FileManager.default
    if roles.isEmpty {
      if files.fileExists(atPath: url.path) { try VaultFileAccess.retryingWhileInUse { try files.removeItem(at: url) } }
      return
    }
    try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    try VaultFileAccess.replace(encoder.encode(roles), at: url)
  }
}

public enum VaultJoinRule {
  public static func isFresh(_ heads: SyncHeadSummary) -> Bool {
    !heads.heads.keys.contains { $0.hasPrefix("refs/remotes/") }
  }

  public static func decide(
    localVaultId: String?,
    localHeads: SyncHeadSummary,
    remoteVaultId: String?,
    remoteHeads: SyncHeadSummary,
    localHasUserObjects: @autoclosure () -> Bool = false,
    joinConsented: Bool = false,
    pairingRole: VaultJoinRole? = nil
  ) -> VaultJoinDecision {
    let decision = identityDecision(localVaultId: localVaultId, localHeads: localHeads, remoteVaultId: remoteVaultId, remoteHeads: remoteHeads, pairingRole: pairingRole)
    guard case .adopt = decision, !joinConsented, localHasUserObjects() else { return decision }
    return .needsConsent
  }

  private static func identityDecision(
    localVaultId: String?,
    localHeads: SyncHeadSummary,
    remoteVaultId: String?,
    remoteHeads: SyncHeadSummary,
    pairingRole: VaultJoinRole?
  ) -> VaultJoinDecision {
    guard let remoteVaultId, !remoteVaultId.isEmpty else {
      // Nothing to compare when this device has no id either. A stamped device
      // refuses a peer that presents none.
      guard let localVaultId, !localVaultId.isEmpty else { return .proceed }
      return .missingVaultId
    }
    guard let localVaultId, !localVaultId.isEmpty else { return .adopt(remoteVaultId) }
    if localVaultId == remoteVaultId { return .proceed }
    if pairingRole == .joining, isFresh(localHeads) { return .adopt(remoteVaultId) }
    if pairingRole == .hosting, isFresh(remoteHeads) { return .proceed }
    switch (isFresh(localHeads), isFresh(remoteHeads)) {
    case (true, false): return .adopt(remoteVaultId)
    case (true, true): return remoteVaultId < localVaultId ? .adopt(remoteVaultId) : .proceed
    case (false, true): return .proceed
    case (false, false): return .mismatch
    }
  }

  /// True when the vault at `vaultRoot` holds any object file the user made: a file under a
  /// kind folder (VaultObjectDirectories) that is not a system object (`system = true`, the
  /// Inbox project every vault creates). A vault holding only chats isn't empty: the chat folder
  /// counts too. Settings, git and runtime folders never count.
  public static func hasUserObjects(vaultRoot: URL) -> Bool {
    for directory in VaultObjectDirectories.all + KindRegistry.extraFolders {
      let folder = vaultRoot.appendingPathComponent(directory, isDirectory: true)
      guard let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles]) else { continue }
      for case let url as URL in files where (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true { // best-effort: a file with no modification date sorts as the oldest
        if !isSystemObject(url) { return true }
      }
    }
    return false
  }

  private static func isSystemObject(_ url: URL) -> Bool {
    guard url.pathExtension == "toml", let text = VaultText.read(url) else { return false }
    return text.range(of: #"(?m)^system\s*=\s*true\s*$"#, options: .regularExpression) != nil
  }
}
