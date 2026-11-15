import Foundation
import PoutineSyncCore
import Testing

// RULE-1: GitRefPolicy.isDerivedIndexPath reads the exclusion list generated from
// shared/vault-git-exclusions.json (the list TS imports in electron/workspaceGit.ts).
private func sharedExclusions() throws -> [String] {
  try JSONDecoder().decode([String].self, from: Data(contentsOf: repoFile("shared/vault-git-exclusions.json")))
}

private struct ExclusionVectors: Decodable {
  struct Case: Decodable {
    var path: String
    var excluded: Bool
    var why: String
  }
  var cases: [Case]
}

private struct FilenameGlobVectors: Decodable {
  struct Case: Decodable {
    var name: String
    var path: String
    var pattern: String
    var matches: Bool
  }

  var cases: [Case]
}

/// shared/contracts/filename-glob/cases.json — the same cases as filenameMatchesGlob.
@Test func filenameGlobsMatchTheSharedRule() throws {
  let vectors = try JSONDecoder().decode(
    FilenameGlobVectors.self,
    from: Data(contentsOf: repoFile("shared/contracts/filename-glob/cases.json")))
  #expect(!vectors.cases.isEmpty)
  for testCase in vectors.cases {
    #expect(
      GitRefPolicy.pathMatchesVaultGitExclusion(testCase.path, [testCase.pattern]) == testCase.matches,
      "\(testCase.name)")
  }
}

/// The shared vectors (shared/contracts/vault-git-exclusions/cases.json), which
/// electron/vaultGitExclusions.test.ts runs against the TypeScript matcher.
@Test func sharedExclusionVectors() throws {
  let vectors = try JSONDecoder().decode(
    ExclusionVectors.self,
    from: Data(contentsOf: repoFile("shared/contracts/vault-git-exclusions/cases.json")))
  #expect(!vectors.cases.isEmpty)
  for testCase in vectors.cases {
    #expect(GitRefPolicy.isDerivedIndexPath(testCase.path) == testCase.excluded, "\(testCase.path): \(testCase.why)")
  }
}

@Test func vaultGitExclusionsMatchTheSharedList() throws {
  #expect(VaultGitExclusions.excludedPaths == (try sharedExclusions()))
}

@Test func everySharedExclusionIsDerivedState() throws {
  for entry in try sharedExclusions() {
    if entry.hasPrefix("**/") {
      // A name excluded at any depth: itself and anything under it, never a longer name.
      let name = String(entry.dropFirst(3))
      for path in [name, "note/\(name)", "a/b/\(name)", "a/\(name)/b.json", "A/\(name.uppercased())"] {
        #expect(GitRefPolicy.isDerivedIndexPath(path), "\(path)")
      }
      #expect(GitRefPolicy.isSyncablePath("note/\(name).md"), "note/\(name).md")
      #expect(GitRefPolicy.isSyncablePath("note/x\(name)"), "note/x\(name)")
      continue
    }
    if entry.contains("*") {
      // A filename glob at any depth. `*` is replaced so the sample is a name the glob matches.
      let sample = entry.replacingOccurrences(of: "*", with: "draft")
      #expect(GitRefPolicy.isDerivedIndexPath(sample), "\(sample)")
      #expect(GitRefPolicy.isDerivedIndexPath("note/\(sample)"), "note/\(sample)")
      #expect(GitRefPolicy.isDerivedIndexPath(sample.uppercased()), "\(sample)")
      #expect(GitRefPolicy.isSyncablePath("note/plain.md"))
      continue
    }
    #expect(GitRefPolicy.isDerivedIndexPath(entry), "\(entry)")
    #expect(GitRefPolicy.isDerivedIndexPath(entry.uppercased()), "\(entry) (case)")
    if entry.contains("/") {
      // An exact device-local file: that path only, never under another folder and never as a folder.
      #expect(!GitRefPolicy.isDerivedIndexPath("nested/\(entry)"), "nested/\(entry)")
      #expect(GitRefPolicy.isSyncablePath("\(entry).bak"), "\(entry).bak")
      #expect(!GitRefPolicy.isDerivedIndexPath("\(entry)/x"), "\(entry)/x")
    } else {
      // A directory root at the vault root, and everything under it. Not a name deeper in the tree.
      #expect(GitRefPolicy.isDerivedIndexPath("\(entry)/a/b.json"), "\(entry)/a/b.json")
      #expect(GitRefPolicy.isSyncablePath("\(entry)-other/a.json"), "\(entry)-other/a.json")
      #expect(!GitRefPolicy.isDerivedIndexPath("note/\(entry)/a.json"), "note/\(entry)/a.json")
    }
  }
}

@Test func derivedIndexPathBehaviourIsPinned() {
  // The behaviour of the hand-written list this replaced.
  for root in ["cache", "diagnostics", "logs", "sync-temp", "tmp", "usage", "usage-logs", "warmup"] {
    #expect(GitRefPolicy.isDerivedIndexPath(root))
    #expect(GitRefPolicy.isDerivedIndexPath("\(root)/x.json"))
    #expect(!GitRefPolicy.isDerivedIndexPath("note/\(root)/x.json"))
  }
  #expect(GitRefPolicy.isDerivedIndexPath(".poutine"))
  #expect(GitRefPolicy.isDerivedIndexPath(".Poutine/index.sqlite"))
  #expect(!GitRefPolicy.isDerivedIndexPath("vault/.poutine/state.json"))
  #expect(!GitRefPolicy.isDerivedIndexPath("vault/.poutine"))
  #expect(GitRefPolicy.isDerivedIndexPath("settings/app-settings.json"))
  #expect(GitRefPolicy.isDerivedIndexPath("SETTINGS/APP-SETTINGS.JSON"))
  #expect(!GitRefPolicy.isDerivedIndexPath("team/settings/session-state.json"))
  #expect(!GitRefPolicy.isDerivedIndexPath("settings/app-settings.json/x"))
  #expect(!GitRefPolicy.isDerivedIndexPath("settings/settings.yaml"))
  #expect(!GitRefPolicy.isDerivedIndexPath("note/sqlite/x.md"))
  #expect(!GitRefPolicy.isDerivedIndexPath("note/indexes/x.md"))
  #expect(!GitRefPolicy.isDerivedIndexPath("a/b.sqlite-shm"))
  #expect(!GitRefPolicy.isDerivedIndexPath("note/note_1.md"))
}

/// SEC-6: a `.gitattributes` never syncs, in any folder (libgit2 checkout would honour it).
@Test func gitattributesIsNotSyncable() {
  #expect(VaultGitExclusions.excludedPaths.contains("**/.gitattributes"))
  #expect(!GitRefPolicy.isSyncablePath(".gitattributes"))
  #expect(!GitRefPolicy.isSyncablePath(".GitAttributes"))
  #expect(!GitRefPolicy.isSyncablePath("note/.gitattributes"))
  #expect(!GitRefPolicy.isSyncablePath("project/deep/.gitattributes"))
  #expect(GitRefPolicy.isSyncablePath("note/gitattributes.md"))
  #expect(GitRefPolicy.isSyncablePath("note/.gitattributes.md"))
}
