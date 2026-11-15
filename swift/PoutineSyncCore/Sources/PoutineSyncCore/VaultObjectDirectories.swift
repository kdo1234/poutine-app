import PoutineRegistry

/// Every object kind's vault directory. Swift names a kind folder through this, never a literal. These
/// names stay compiled so a renamed kind breaks the build: PoutineRegistryTests and
/// VaultObjectDirectoriesTests check each resolves.
public enum VaultObjectDirectories {
  /// Every kind's directory, in kind order. `static let`, because `pruned` calls `contains` per record.
  public static let all: [String] = KindRegistry.kinds.map(\.directory)

  public static let person = "person"
  public static let project = "project"
  public static let task = "task"
  public static let paper = "paper"

  public static let kindByDirectory: [String: String] = Dictionary(uniqueKeysWithValues: KindRegistry.kinds.map { ($0.directory, $0.name) })

  /// The object kind a vault-relative path belongs to (its first segment's kind), or nil.
  public static func kind(forPath path: String) -> String? {
    guard let first = path.split(separator: "/").first else { return nil }
    return kindByDirectory[String(first)]
  }

  /// The start of every id of this kind, `<idPrefix>_`; for targets without the registry product.
  public static func idStart(_ name: String) -> String { KindRegistry.idStart(name) }
}
