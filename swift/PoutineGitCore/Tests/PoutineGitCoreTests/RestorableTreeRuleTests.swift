import Foundation
import Testing

@testable import PoutineGitCore

/// The one tree rule (shared/contracts/restorable-tree/cases.json; the TypeScript half is
/// src/domain/restorableTree.test.ts). Each case's listing passes, or is refused for its reason.
private struct RestorableTreeContract: Decodable {
  struct Entry: Decodable {
    let mode: String
    let path: String
  }
  struct Case: Decodable {
    let name: String
    let expect: String
    let path: String?
    let maxDepth: Int?
    let maxEntries: Int?
    let entries: [Entry]
  }
  let maxDepth: Int
  let maxEntries: Int
  let cases: [Case]

  static func load() throws -> RestorableTreeContract {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("shared/contracts/restorable-tree/cases.json")
    return try JSONDecoder().decode(RestorableTreeContract.self, from: Data(contentsOf: url))
  }
}

@Test func restorableTreeRuleCarriesTheContractsLimits() throws {
  let contract = try RestorableTreeContract.load()
  #expect(RestorableTreeRule.maxDepth == contract.maxDepth)
  #expect(RestorableTreeRule.maxEntries == contract.maxEntries)
}

@Test func restorableTreeRuleRunsTheSharedCases() throws {
  let contract = try RestorableTreeContract.load()
  for item in contract.cases {
    var rule = RestorableTreeRule(maxDepth: item.maxDepth ?? contract.maxDepth, maxEntries: item.maxEntries ?? contract.maxEntries)
    var outcome = "ok"
    var refusedPath: String?
    do {
      for entry in item.entries {
        guard let mode = UInt32(entry.mode, radix: 8) else { Issue.record("\(item.name): bad mode"); continue }
        try rule.visit(mode: mode, path: entry.path)
      }
    } catch let refusal as RestorableTreeRule.Refusal {
      switch refusal {
      case .entries(let path): (outcome, refusedPath) = ("entries", path)
      case .depth(let path): (outcome, refusedPath) = ("depth", path)
      case .symlink(let path): (outcome, refusedPath) = ("symlink", path)
      case .gitlink(let path): (outcome, refusedPath) = ("gitlink", path)
      case .mode(let path): (outcome, refusedPath) = ("mode", path)
      }
    }
    #expect(outcome == item.expect, "\(item.name)")
    #expect(refusedPath == item.path, "\(item.name)")
  }
}
