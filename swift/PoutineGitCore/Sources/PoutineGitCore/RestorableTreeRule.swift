/// The one tree rule for a vault history that is checked out (SEC-1, SEC-6, RULE-1): a restored
/// backup's HEAD tree and a LAN-imported head tree both pass it before anything is replaced. The
/// TypeScript twin is `restorableTreeRefusal` (src/domain/restorableTree.ts); both run
/// shared/contracts/restorable-tree/cases.json. A tree holds folders and regular files only.
struct RestorableTreeRule {
  /// Deepest path, in components, a tree may have (the contract's `maxDepth`).
  static let maxDepth = 32
  /// Entries a tree may list, folders included and repeats counted: a subtree referenced many
  /// times is walked each time, so this bounds a tree "bomb" the object count can't (the contract's `maxEntries`).
  static let maxEntries = 500_000

  enum Refusal: Error, Equatable {
    case entries(String)
    case depth(String)
    case symlink(String)
    case gitlink(String)
    case mode(String)
  }

  private static let typeMask: UInt32 = 0o170000
  private let maxDepth: Int
  private let maxEntries: Int
  private var seen = 0

  init(maxDepth: Int = RestorableTreeRule.maxDepth, maxEntries: Int = RestorableTreeRule.maxEntries) {
    self.maxDepth = maxDepth
    self.maxEntries = maxEntries
  }

  /// Counts one tree entry (a folder too) and throws the first rule it breaks, in the contract's order.
  mutating func visit(mode: UInt32, path: String) throws {
    seen += 1
    if seen > maxEntries { throw Refusal.entries(path) }
    if path.split(separator: "/", omittingEmptySubsequences: false).count > maxDepth { throw Refusal.depth(path) }
    switch mode & Self.typeMask {
    case 0o120000: throw Refusal.symlink(path)
    case 0o160000: throw Refusal.gitlink(path)
    case 0o040000, 0o100000: return
    default: throw Refusal.mode(path)
    }
  }
}

extension RestorableTreeRule.Refusal {
  /// What a restore tells the user (the Mac's words, `backupTreeRefusalMessage`).
  var backupMessage: String {
    switch self {
    case .symlink(let path): return "This backup contains a symbolic link (\(path)) and can't be restored."
    case .gitlink(let path): return "This backup contains a submodule (\(path)) and can't be restored."
    case .mode(let path): return "This backup contains an entry of a kind that can't be restored (\(path))."
    case .depth(let path): return "This backup tree is nested too deeply (\(path))."
    case .entries(let path): return "This backup tree has too many entries (\(path))."
    }
  }

  /// What a LAN import tells the user.
  var importMessage: String {
    switch self {
    case .symlink(let path), .gitlink(let path), .mode(let path): return "Imported bundle entry \(path) has a disallowed mode."
    case .depth(let path): return "Imported bundle tree is nested too deeply (\(path))."
    case .entries: return "Imported bundle tree has too many entries."
    }
  }
}
