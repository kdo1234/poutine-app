import Foundation
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// Seeded randomized convergence fuzzer (sync-test-depth §5.2).
///
/// Each seed builds 3–5 devices from one stamped seed vault, then runs random
/// ops interleaved with random pairwise syncs over a random channel: direct
/// libgit2 (bundle → import → merge through the production driver +
/// structured resolver), LAN loopback (production transport + coordinator) or
/// a local bare relay (`RemoteRelaySyncService`).
///
/// Concurrency is designed to be auto-mergeable, so the oracle is strict:
/// - no sync ever errors or surfaces a conflict (a spurious conflict is a bug);
/// - no repo ever holds MERGE_HEAD/index.lock or committed conflict markers;
/// - after a full gossip round every device has the identical `main^{tree}`;
/// - every device's own last write survives (own files, own TOML field,
///   own md line), deletions stay deleted, and every tag ever added is present.
/// Ops: create/edit/rename/delete own files, write own binary, edit own TOML
/// field on shared objects, add a tag (set-merge), edit own md body line.
/// (Genuine same-field conflicts are covered by the scenario suites.)
///
/// On failure the seed is printed; reproduce with
/// `POUTINE_FUZZ_SEED_START=<seed> POUTINE_FUZZ_SEEDS=1`. CI runs 25 seeds;
/// `npm run test:fuzz:nightly` runs 1,000+ with longer histories.
@Suite(.serialized) struct ConvergenceFuzzSuite {
  init() {
    TestJSRuntime.install()
  }

  static let seeds: [UInt64] = {
    let env = ProcessInfo.processInfo.environment
    let start = env["POUTINE_FUZZ_SEED_START"].flatMap(UInt64.init) ?? 1
    let count = env["POUTINE_FUZZ_SEEDS"].flatMap(UInt64.init) ?? 25
    return Array(start ..< start + count)
  }()

  static let opsPerSeed = ProcessInfo.processInfo.environment["POUTINE_FUZZ_OPS"].flatMap(Int.init) ?? 18

  @Test func randomizedHistoriesConverge() async throws {
    let started = Date()
    var timings: [String: TimeInterval] = [:]
    for seed in Self.seeds {
      var harness = try await FuzzHarness(seed: seed)
      defer { timings.merge(harness.timings, uniquingKeysWith: +) }
      do {
        try await harness.run(ops: Self.opsPerSeed)
      } catch {
        Issue.record("fuzz seed \(seed) failed: \(error) — reproduce with POUTINE_FUZZ_SEED_START=\(seed) POUTINE_FUZZ_SEEDS=1\n\(harness.log.suffix(40).joined(separator: "\n"))")
      }
      harness.cleanup()
    }
    let perChannel = timings.sorted { $0.key < $1.key }.map { "\($0.key) \(String(format: "%.1f", $0.value))s" }.joined(separator: ", ")
    print("ConvergenceFuzzSuite: \(Self.seeds.count) seeds × \(Self.opsPerSeed) ops in \(String(format: "%.1f", Date().timeIntervalSince(started)))s (\(perChannel))")
  }
}

/// SplitMix64 — tiny, fast, fully determined by the seed.
struct SplitMix64: RandomNumberGenerator {
  private var state: UInt64
  init(seed: UInt64) { state = seed &* 0x9E37_79B9_7F4A_7C15 }
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }
}

struct FuzzFailure: Error, CustomStringConvertible {
  let description: String
}

struct FuzzHarness {
  let seed: UInt64
  let tmp: URL
  let peers: [ConvergencePeer]
  let relayURL: URL
  let relays: [String: RemoteRelaySyncService]
  var rng: SplitMix64
  var log: [String] = []
  private let driver = BundledLibGit2RepositoryDriver()
  private let resolver = StructuredPoutineGitConflictResolver()

  /// The model: each device's latest own-state, plus every tag ever added.
  var ownFiles: [String: String] = [:] // path → contents (nil ⇒ deleted, tracked separately)
  var deletedFiles: Set<String> = []
  var ownFields: [String: String] = [:] // "object#f_<dev>" → value
  var ownBodyLines: [String: String] = [:] // "note#dev" → line
  var tags: [String: Set<String>] = [:] // object → tags
  var counter = 0
  /// Seconds spent per channel (direct/lan/relay) and in setup/verify.
  var timings: [String: TimeInterval] = [:]

  static let sharedObjects = ["shared/obj_1.toml", "shared/obj_2.toml"]
  static let sharedNotes = ["shared/note_1.md"]

  init(seed: UInt64) async throws {
    self.seed = seed
    var rng = SplitMix64(seed: seed)
    tmp = FileManager.default.temporaryDirectory.appendingPathComponent("fuzz-\(seed)-\(UUID().uuidString)")
    let count = Int.random(in: 3 ... 5, using: &rng)
    let ids = (0 ..< count).map { "D\($0)" } // TestVaultMembers ids: D0 D1 D2 D3 D4
    let origin = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent(ids[0]), repoId: "vault", deviceId: ids[0]), id: ids[0])
    origin.repo.writeFile("settings/settings.yaml", "format: poutine.settings.v1\nvaultId: vault_fuzz\(seed)\nname: Fuzz\n")
    for object in Self.sharedObjects {
      origin.repo.writeFile(object, "title = \"\(object)\"\ntags = []\nupdatedAt = \"2026-01-01T00:00:00Z\"\n")
    }
    for note in Self.sharedNotes {
      // One line per device, separated by unchanged anchor lines so concurrent
      // edits to different devices' lines never touch adjacent lines.
      let body = ids.map { "## \($0)\n\($0): -\n" }.joined(separator: "\n")
      origin.repo.writeFile(note, "+++\ntitle = \"note\"\n+++\n\(body)")
    }
    try await origin.repo.commitLocalChanges(deviceId: ids[0])
    var peers = [origin]
    for id in ids.dropFirst() {
      // A plain directory copy of the freshly committed origin == a clone with
      // no remotes, without spawning git (keeps 25 seeds fast).
      let path = tmp.appendingPathComponent(id)
      try FileManager.default.copyItem(at: origin.repo.repoPath, to: path)
      peers.append(ConvergencePeer(repo: LanTestRepo(repoPath: path, repoId: "vault", deviceId: id), id: id))
    }
    self.peers = peers
    relayURL = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relayURL)
    var relays: [String: RemoteRelaySyncService] = [:]
    for peer in peers {
      relays[peer.id] = RemoteRelaySyncService(repoPath: peer.repo.repoPath, repoId: "vault", deviceId: peer.id, writeLock: NoopRepoWriteLock())
    }
    self.relays = relays
    self.rng = rng
    for object in Self.sharedObjects { tags[object] = [] }
  }

  /// `POUTINE_FUZZ_KEEP=1` keeps a failing seed's repos for inspection.
  func cleanup() {
    if ProcessInfo.processInfo.environment["POUTINE_FUZZ_KEEP"] == "1" {
      print("fuzz seed \(seed) repos kept at \(tmp.path)")
      return
    }
    try? FileManager.default.removeItem(at: tmp)
  }

  mutating func run(ops: Int) async throws {
    for _ in 0 ..< ops {
      if Int.random(in: 0 ..< 3, using: &rng) == 0 {
        let x = Int.random(in: 0 ..< peers.count, using: &rng)
        var y = Int.random(in: 0 ..< peers.count - 1, using: &rng)
        if y >= x { y += 1 }
        try await sync(peers[x], peers[y])
      } else {
        mutate(peers[Int.random(in: 0 ..< peers.count, using: &rng)])
      }
    }
    // Full gossip: forward chain then backward chain, direct channel.
    for index in 0 ..< peers.count - 1 { try await sync(peers[index], peers[index + 1], channel: 0) }
    for index in stride(from: peers.count - 1, to: 0, by: -1) { try await sync(peers[index], peers[index - 1], channel: 0) }
    try verify()
  }

  // MARK: Ops

  private mutating func mutate(_ peer: ConvergencePeer) {
    counter += 1
    let value = "v\(counter)"
    let own = ownFiles.keys.filter { $0.hasPrefix("devices/\(peer.id)/") && !$0.hasSuffix(".bin") }.sorted()
    switch Int.random(in: 0 ..< 8, using: &rng) {
    case 0, 1:
      let path = "devices/\(peer.id)/item_\(counter).txt"
      peer.repo.writeFile(path, "\(value)\n")
      ownFiles[path] = "\(value)\n"
      log.append("\(peer.id) create \(path)")
    case 2 where !own.isEmpty:
      let path = own[Int.random(in: 0 ..< own.count, using: &rng)]
      peer.repo.writeFile(path, "\(value)\n")
      ownFiles[path] = "\(value)\n"
      log.append("\(peer.id) edit \(path)")
    case 3 where !own.isEmpty:
      let path = own[Int.random(in: 0 ..< own.count, using: &rng)]
      let renamed = "devices/\(peer.id)/renamed_\(counter).txt"
      peer.repo.moveFile(path, to: renamed)
      ownFiles[renamed] = ownFiles.removeValue(forKey: path)
      deletedFiles.insert(path)
      log.append("\(peer.id) rename \(path) → \(renamed)")
    case 4 where !own.isEmpty:
      let path = own[Int.random(in: 0 ..< own.count, using: &rng)]
      peer.repo.removeFile(path)
      ownFiles.removeValue(forKey: path)
      deletedFiles.insert(path)
      log.append("\(peer.id) delete \(path)")
    case 5:
      let path = "devices/\(peer.id)/blob.bin"
      let bytes = Data((0 ..< 64).map { _ in UInt8.random(in: 0 ... 255, using: &rng) })
      peer.repo.writeData(path, bytes)
      ownFiles[path] = bytes.base64EncodedString()
      log.append("\(peer.id) binary \(path)")
    case 6:
      let object = Self.sharedObjects[Int.random(in: 0 ..< Self.sharedObjects.count, using: &rng)]
      if Bool.random(using: &rng) {
        ownFields["\(object)#f_\(peer.id)"] = value
        log.append("\(peer.id) field \(object) f_\(peer.id)=\(value)")
      } else {
        tags[object, default: []].insert("t\(counter)")
        log.append("\(peer.id) tag \(object) t\(counter)")
      }
      writeSharedObject(object, on: peer)
    default:
      let note = Self.sharedNotes[0]
      ownBodyLines["\(note)#\(peer.id)"] = value
      rewriteOwnLine(note, on: peer, value: value)
      log.append("\(peer.id) body \(note) \(value)")
    }
  }

  /// Re-render the object from THIS device's current copy: keep every field
  /// and tag it already has, set its own field / add the new tag.
  private func writeSharedObject(_ object: String, on peer: ConvergencePeer) {
    let current = peer.repo.fileContents(object) ?? ""
    var fields: [(String, String)] = []
    var existingTags: [String] = []
    for line in current.split(separator: "\n").map(String.init) {
      guard let eq = line.range(of: " = ") else { continue }
      let key = String(line[..<eq.lowerBound]), raw = String(line[eq.upperBound...])
      if key == "tags" {
        existingTags = raw.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).split(separator: ",")
          .map { $0.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"")) }.filter { !$0.isEmpty }
      } else if key != "updatedAt" {
        fields.append((key, raw))
      }
    }
    if let own = ownFields["\(object)#f_\(peer.id)"] {
      fields.removeAll { $0.0 == "f_\(peer.id)" }
      fields.append(("f_\(peer.id)", "\"\(own)\""))
    }
    let newTags = Set(existingTags).union(tags[object] ?? []).filter { tag in
      existingTags.contains(tag) || tag == "t\(counter)"
    }
    let tagList = newTags.sorted().map { "\"\($0)\"" }.joined(separator: ", ")
    var text = fields.map { "\($0.0) = \($0.1)" }.joined(separator: "\n")
    text += "\ntags = [\(tagList)]\nupdatedAt = \"2026-01-01T00:00:\(String(format: "%02d", counter % 60))Z\"\n"
    peer.repo.writeFile(object, text)
  }

  private func rewriteOwnLine(_ note: String, on peer: ConvergencePeer, value: String) {
    let current = peer.repo.fileContents(note) ?? ""
    let lines = current.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
      line.hasPrefix("\(peer.id): ") ? "\(peer.id): \(value)" : String(line)
    }
    peer.repo.writeFile(note, lines.joined(separator: "\n"))
  }

  // MARK: Sync channels

  private mutating func sync(_ x: ConvergencePeer, _ y: ConvergencePeer, channel forced: Int? = nil) async throws {
    // 0 = direct libgit2 (75%), 1 = LAN loopback (20%), 2 = relay (5%).
    let roll = Int.random(in: 0 ..< 20, using: &rng)
    let channel = forced ?? (roll < 15 ? 0 : roll < 19 ? 1 : 2)
    let channelName = ["direct", "lan", "relay"][channel]
    log.append("sync \(x.id)↔\(y.id) via \(channelName)")
    let began = Date()
    defer { timings[channelName, default: 0] += Date().timeIntervalSince(began) }
    switch channel {
    case 1:
      let result = try await runLanSync(active: x, passive: y, tmp: tmp)
      guard result.status == .complete else { throw FuzzFailure(description: "LAN \(x.id)→\(y.id): \(result.status) \(result.message ?? "") \(result.conflicts.map(\.path))") }
    case 2:
      for peer in [x, y, x] {
        guard let relay = relays[peer.id] else { throw FuzzFailure(description: "no relay service for \(peer.id)") }
        let summary = await relay.sync(remoteUrl: relayURL.path, credentials: nil)
        guard summary.status != .error, summary.status != .conflict else {
          throw FuzzFailure(description: "relay \(peer.id): \(summary.status) \(summary.message)")
        }
      }
    default:
      try await commit(x)
      try await commit(y)
      try await pull(into: y, from: x)
      try await pull(into: x, from: y)
    }
    for peer in [x, y] {
      guard peer.repo.gitLeftovers.isEmpty else { throw FuzzFailure(description: "\(peer.id) left \(peer.repo.gitLeftovers)") }
    }
  }

  private func commit(_ peer: ConvergencePeer) async throws {
    try await peer.repo.commitLocalChanges(deviceId: peer.id)
  }

  private func pull(into target: ConvergencePeer, from source: ConvergencePeer) async throws {
    let head = try await driver.refs(repoPath: source.repo.repoPath, names: ["main"])["main"]
    guard let head else { throw FuzzFailure(description: "\(source.id) has no main") }
    let bundle = tmp.appendingPathComponent("bundles/\(UUID().uuidString).bundle")
    try FileManager.default.createDirectory(at: bundle.deletingLastPathComponent(), withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: bundle) }
    try await driver.createBundle(repoPath: source.repo.repoPath, baseCommit: nil, headCommit: head, branch: "main", destination: bundle)
    let imported = try await driver.importBundle(bundle, repoPath: target.repo.repoPath, remoteDeviceId: source.id, branch: "main")
    let result = try await driver.merge(repoPath: target.repo.repoPath, branch: imported.branch, into: "main", conflictResolver: resolver, excluding: PoutineGitExclusions.defaultExcludedPaths)
    if case .conflicts(let conflicts) = result {
      throw FuzzFailure(description: "direct \(source.id)→\(target.id) surfaced \(conflicts.map { "\($0.path)#\($0.field ?? "")" })")
    }
  }

  // MARK: Oracle

  private func verify() throws {
    let trees = peers.map(\.repo.treeHash)
    guard Set(trees).count == 1 else { throw FuzzFailure(description: "trees differ: \(zip(peers, trees).map { "\($0.id)=\($1)" })") }
    // Identical trees ⇒ one marker scan covers every device (saves a git spawn each).
    let markers = peers[0].repo.filesWithConflictMarkers
    guard markers.isEmpty else { throw FuzzFailure(description: "committed conflict markers in \(markers)") }
    for peer in peers {
      for (path, expected) in ownFiles {
        let actual = path.hasSuffix(".bin") ? peer.repo.fileBytes(path)?.base64EncodedString() : peer.repo.fileContents(path)
        guard actual == expected else { throw FuzzFailure(description: "\(peer.id) \(path): expected \(expected), got \(actual ?? "nil")") }
      }
      for path in deletedFiles where ownFiles[path] == nil && peer.repo.fileContents(path) != nil {
        throw FuzzFailure(description: "\(peer.id) resurrected deleted \(path)")
      }
      for (key, value) in ownFields {
        let parts = key.split(separator: "#")
        let object = String(parts[0]), field = String(parts[1])
        guard peer.repo.fileContents(object)?.contains("\(field) = \"\(value)\"") == true else {
          throw FuzzFailure(description: "\(peer.id) \(object) lost \(field)=\(value): \(peer.repo.fileContents(object) ?? "nil")")
        }
      }
      for (object, expectedTags) in tags {
        let text = peer.repo.fileContents(object) ?? ""
        for tag in expectedTags where !text.contains("\"\(tag)\"") {
          throw FuzzFailure(description: "\(peer.id) \(object) lost tag \(tag): \(text)")
        }
      }
      for (key, value) in ownBodyLines {
        let parts = key.split(separator: "#")
        guard peer.repo.fileContents(String(parts[0]))?.contains("\(parts[1]): \(value)") == true else {
          throw FuzzFailure(description: "\(peer.id) lost body line \(key)=\(value)")
        }
      }
    }
  }
}
