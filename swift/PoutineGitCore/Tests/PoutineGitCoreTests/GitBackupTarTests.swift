import Foundation
import Testing
@testable import PoutineGitCore

@Test func gitBackupTarSymlinkCannotEscapeExtractDirectory() throws {
  TestJSRuntime.install()
  let root = FileManager.default.temporaryDirectory
    .appendingPathComponent("git-backup-tar-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let extract = root.appendingPathComponent("extract", isDirectory: true)
  try FileManager.default.createDirectory(at: extract, withIntermediateDirectories: true)
  let outside = root.appendingPathComponent("outside", isDirectory: true)

  let tar = try GitBackupTarFixture.tar(entries: [
    .symlink(path: ".git/objects", link: "../../outside"),
    .file(path: ".git/objects/pack/x", bytes: Data("pack".utf8)),
  ])

  #expect(throws: GitBackupTarError.symbolicLink(".git/objects")) {
    try GitBackupTar.extract(tar, to: extract)
  }
  #expect(!FileManager.default.fileExists(atPath: outside.path))
  #expect(!FileManager.default.fileExists(atPath: outside.appendingPathComponent("pack/x").path))
  let objects = extract.appendingPathComponent(".git/objects").path
  #expect((try? FileManager.default.destinationOfSymbolicLink(atPath: objects)) == nil)
  #expect(try FileManager.default.contentsOfDirectory(atPath: root.path) == ["extract"])
}

private func tempRoot(_ name: String) throws -> URL {
  TestJSRuntime.install()
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("\(name)-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  return root
}

/// SY7: bsdtar writes a pax `x` header (an xattr such as com.apple.provenance) before an entry; the
/// reader applies its `path` and `size`, skips every other keyword, and a `g` header applies to
/// every later entry until it is cleared.
@Test func gitBackupTarAppliesPaxPathAndSizeAndSkipsOtherKeywords() throws {
  let root = try tempRoot("git-backup-tar-pax")
  defer { try? FileManager.default.removeItem(at: root) }
  let longName = ".git/objects/pack/" + String(repeating: "p", count: 120) + ".pack"
  let tar = try GitBackupTarFixture.tar(entries: [
    .pax(records: [("LIBARCHIVE.xattr.com.apple.provenance", "AQIDBA=="), ("SCHILY.fflags", "uchg")], global: false),
    .file(path: ".git/config", bytes: Data("[core]\n".utf8)),
    .pax(records: [("path", longName), ("mtime", "1700000000.5")], global: false),
    .file(path: ".git/objects/pack/short", bytes: Data("pack".utf8)),
    .pax(records: [("comment", "global")], global: true),
    .pax(records: [("size", "3")], global: false),
    .rawFile(path: ".git/HEAD", bytes: Data("ref".utf8)),
    .file(path: ".git/description", bytes: Data("unnamed".utf8)),
  ])
  let count = try GitBackupTar.extract(tar, to: root)
  #expect(count == 4)
  #expect(try String(contentsOf: root.appendingPathComponent(".git/config"), encoding: .utf8) == "[core]\n")
  #expect(try String(contentsOf: root.appendingPathComponent(longName), encoding: .utf8) == "pack")
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent(".git/objects/pack/short").path))
  #expect(try String(contentsOf: root.appendingPathComponent(".git/HEAD"), encoding: .utf8) == "ref")
  #expect(try String(contentsOf: root.appendingPathComponent(".git/description"), encoding: .utf8) == "unnamed")
}

@Test func gitBackupTarPaxPathOutsideGitIsRefused() throws {
  // The extract folder sits in a parent only this test owns, so a `../outside` escape lands where
  // the test looks and a stray `$TMPDIR/outside` from another test cannot fail it.
  let parent = try tempRoot("git-backup-tar-pax-escape")
  defer { try? FileManager.default.removeItem(at: parent) }
  let root = parent.appendingPathComponent("extract", isDirectory: true)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  let tar = try GitBackupTarFixture.tar(entries: [
    .pax(records: [("path", "../outside")], global: false),
    .file(path: ".git/config", bytes: Data("x".utf8)),
  ])
  #expect(throws: GitBackupTarError.unsafePath("../outside")) { try GitBackupTar.extract(tar, to: root) }
  #expect(!FileManager.default.fileExists(atPath: parent.appendingPathComponent("outside").path))
}

/// The writer and the streaming reader agree: a `.git` with a long path and an empty
/// directory comes back byte for byte, however the gunzipped bytes are chunked.
@Test(arguments: [1, 7, 512, 1 << 20])
func gitBackupTarWriterRoundTripsThroughTheStreamingReader(chunk: Int) throws {
  let root = try tempRoot("git-backup-tar-roundtrip")
  defer { try? FileManager.default.removeItem(at: root) }
  let git = root.appendingPathComponent("vault/.git", isDirectory: true)
  // Past the 100 bytes of a ustar name field, and short enough that Windows can create it under its temp folder.
  let deep = ".git/refs/poutine/heads/" + String(repeating: "d", count: 60) + "/" + String(repeating: "e", count: 40)
  let files = [".git/HEAD": "ref: refs/heads/main\n", deep: "1234", ".git/objects/pack/a.pack": String(repeating: "z", count: 1500)]
  for (path, text) in files {
    let url = root.appendingPathComponent("vault").appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: url)
  }
  try FileManager.default.createDirectory(at: git.appendingPathComponent("hooks"), withIntermediateDirectories: true)

  var tar = Data()
  let written = try GitBackupTar.archive(gitDirectory: git) { tar.append($0) }
  #expect(written == tar.count)
  let extract = root.appendingPathComponent("extract", isDirectory: true)
  try FileManager.default.createDirectory(at: extract, withIntermediateDirectories: true)
  let extractor = GitBackupTar.Extractor(destination: extract)
  var offset = 0
  while offset < tar.count {
    try extractor.append(tar.subdata(in: offset..<min(tar.count, offset + chunk)))
    offset += chunk
  }
  #expect(try extractor.finish() >= files.count + 2)
  for (path, text) in files {
    #expect(try String(contentsOf: extract.appendingPathComponent(path), encoding: .utf8) == text)
  }
  var isDirectory: ObjCBool = false
  #expect(FileManager.default.fileExists(atPath: extract.appendingPathComponent(".git/hooks").path, isDirectory: &isDirectory) && isDirectory.boolValue)
}

@Test func gitBackupTarTruncatedArchiveIsInvalid() throws {
  let root = try tempRoot("git-backup-tar-truncated")
  defer { try? FileManager.default.removeItem(at: root) }
  let tar = try GitBackupTarFixture.tar(entries: [.file(path: ".git/config", bytes: Data(count: 2000))])
  #expect(throws: GitBackupTarError.invalidArchive) { try GitBackupTar.extract(tar.prefix(1024), to: root) }
  #expect(throws: GitBackupTarError.invalidArchive) { try GitBackupTar.extract(tar.prefix(512 * 5), to: root) }
}

/// SY13: the refs digest is the same bytes the Mac hashes (electron/gitRepoArchiveIntegrity.ts
/// gitRepoRefsState), and a sidecar of another vault format is refused.
@Test func gitRepoArchiveSidecarDigestMatchesTheMacAndRefusesAnotherFormat() throws {
  let one = String(repeating: "1", count: 40)
  let two = String(repeating: "2", count: 40)
  let digest = GitRepoArchiveSidecar.refsDigest(headCommit: one, refs: ["refs/poutine/heads/ipad": two, "refs/heads/main": one])
  #expect(digest == "0d5efa883c715bc83104455ca950069e8fef95bc90d8a791034e6effdf772e3b")

  let root = try tempRoot("git-archive-sidecar")
  defer { try? FileManager.default.removeItem(at: root) }
  let archive = root.appendingPathComponent("vault-git-repo-260101-000000.tgz")
  #expect(GitRepoArchiveSidecar.read(archive: archive) == nil)
  #expect(GitRepoArchiveSidecar.formatRefusal(nil) != nil)
  let sidecar = GitRepoArchiveSidecar(appVersion: "0.1.0", headCommit: one, refsDigest: digest)
  try sidecar.write(archive: archive)
  #expect(FileManager.default.fileExists(atPath: archive.path + ".json"))
  #expect(GitRepoArchiveSidecar.read(archive: archive) == sidecar)
  #expect(GitRepoArchiveSidecar.formatRefusal(sidecar) == nil)
  var newer = sidecar
  newer.vaultFormat = "poutine.vaultFormat.v9"
  #expect(GitRepoArchiveSidecar.formatRefusal(newer)?.contains("Poutine 0.1.0 (vault format poutine.vaultFormat.v9)") == true)
}

/// R13: the shared hostile-backup corpus (shared/contracts/hostile-backups/cases.json; the Mac half
/// is electron/gitRepoTar.test.ts). Each case's tar unpacks, or is refused for its reason.
@Test func gitBackupTarRunsTheHostileBackupCorpus() throws {
  struct CorpusEntry: Decodable {
    let path: String
    let type: String
    let text: String?
    let link: String?
  }
  struct CorpusCase: Decodable {
    let name: String
    let expect: String
    let entries: [CorpusEntry]
  }
  let typeflags: [String: UInt8] = ["file": 48, "hardlink": 49, "symlink": 50, "directory": 53, "fifo": 54]
  for corpusCase in try MergeContractTests.contract("hostile-backups/cases.json", as: CorpusCase.self) {
    let root = try tempRoot("git-backup-tar-corpus")
    defer { try? FileManager.default.removeItem(at: root) }
    let tar = try GitBackupTarFixture.tar(entries: corpusCase.entries.map {
      .entry(path: $0.path, typeflag: typeflags[$0.type] ?? 0, link: $0.link ?? "", bytes: Data(($0.text ?? "").utf8))
    })
    let outcome: String
    do {
      try GitBackupTar.extract(tar, to: root)
      outcome = "unpacks"
    } catch GitBackupTarError.symbolicLink {
      outcome = "symlink"
    } catch GitBackupTarError.unsafePath {
      outcome = "outside"
    } catch GitBackupTarError.unsupportedEntryType {
      outcome = "type"
    } catch GitBackupTarError.reservedName {
      outcome = "reserved"
    } catch GitBackupTarError.caseCollision {
      outcome = "case"
    }
    #expect(outcome == corpusCase.expect, "\(corpusCase.name)")
    guard outcome == "unpacks" else { continue }
    for entry in corpusCase.entries {
      let item = try FileManager.default.attributesOfItem(atPath: root.appendingPathComponent(entry.path).path)
      #expect(item[.type] as? FileAttributeType != .typeSymbolicLink, "\(corpusCase.name): \(entry.path)")
    }
  }
}

private enum GitBackupTarFixture {
  enum Entry {
    case symlink(path: String, link: String)
    case file(path: String, bytes: Data)
    /// A pax `x` (next entry) or `g` (every later entry) header with these records.
    case pax(records: [(String, String)], global: Bool)
    /// A file whose header says size 0 (the pax size before it is the real one).
    case rawFile(path: String, bytes: Data)
    /// Any typeflag, as a hostile-backup corpus case names it.
    case entry(path: String, typeflag: UInt8, link: String, bytes: Data)
  }

  static func tar(entries: [Entry]) throws -> Data {
    var tar = Data()
    for entry in entries {
      switch entry {
      case .symlink(let path, let link):
        tar.append(try header(name: path, size: 0, typeflag: 50, linkName: link))
      case .file(let path, let bytes):
        tar.append(try header(name: path, size: bytes.count, typeflag: 48, linkName: ""))
        tar.append(padded(bytes))
      case .pax(let records, let global):
        let body = paxBody(records)
        tar.append(try header(name: "PaxHeader/entry", size: body.count, typeflag: global ? 103 : 120, linkName: ""))
        tar.append(padded(body))
      case .rawFile(let path, let bytes):
        tar.append(try header(name: path, size: 0, typeflag: 48, linkName: ""))
        tar.append(padded(bytes))
      case .entry(let path, let typeflag, let link, let bytes):
        // The writer refuses an absolute or `..` name, so a pax `x` record carries it.
        let ustarName = path.hasPrefix("/") || path.split(separator: "/").contains("..") ? ".git/pax-named" : path
        if ustarName != path {
          let body = paxBody([("path", path)])
          tar.append(try header(name: "PaxHeader/entry", size: body.count, typeflag: 120, linkName: ""))
          tar.append(padded(body))
        }
        tar.append(try header(name: ustarName, size: bytes.count, typeflag: typeflag, linkName: link))
        tar.append(padded(bytes))
      }
    }
    tar.append(Data(count: 1024))
    return tar
  }

  private static func padded(_ bytes: Data) -> Data {
    bytes + Data(count: (512 - (bytes.count % 512)) % 512)
  }

  /// pax records `<length> <keyword>=<value>\n`, the length counting itself.
  private static func paxBody(_ records: [(String, String)]) -> Data {
    var body = Data()
    for (keyword, value) in records {
      let rest = " \(keyword)=\(value)\n"
      var length = rest.utf8.count + 1
      while String(length).utf8.count + rest.utf8.count != length { length += 1 }
      body.append(Data("\(length)\(rest)".utf8))
    }
    return body
  }

  private static func header(name: String, size: Int, typeflag: UInt8, linkName: String) throws -> Data {
    try GitBackupTar.header(path: name, typeflag: typeflag, size: size, mode: 0o644, mtime: Date(timeIntervalSince1970: 0), linkName: linkName)
  }
}

/// A `.git` that holds a symlink is not archived: the reader would refuse the backup on restore.
@Test func gitBackupTarWriterRefusesALinkAndNamesIt() throws {
  let root = try tempRoot("git-backup-tar-writer-link")
  defer { try? FileManager.default.removeItem(at: root) }
  let git = root.appendingPathComponent("vault/.git", isDirectory: true)
  try FileManager.default.createDirectory(at: git, withIntermediateDirectories: true)
  try FileManager.default.createSymbolicLink(atPath: git.appendingPathComponent("packed").path, withDestinationPath: "objects")
  #expect(throws: GitBackupTarError.symbolicLink(".git/packed")) { try GitBackupTar.archive(gitDirectory: git) { _ in } }
}
