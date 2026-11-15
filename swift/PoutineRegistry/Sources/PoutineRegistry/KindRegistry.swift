import Foundation

/// Kind facts for Swift: folders, id prefixes, extensions. Parsed once, on first use.
public enum KindRegistry {
  public struct Kind: Sendable {
    public let name: String
    public let directory: String
    public let idPrefix: String
    public let fileExtension: String
    public let assetDirectory: String?
  }

  private struct Document: Decodable {
    struct Entry: Decodable {
      let d: String
      let p: String
      let e: String
      let a: String?
    }
    let order: [String]
    let kinds: [String: Entry]
    let extraFolders: [String]
  }

  private struct Loaded: Sendable {
    let kinds: [Kind]
    let extraFolders: [String]
  }

  // A failure here kills an app extension, so PoutineRegistryTests decodes this on every Swift run.
  private static let loaded: Loaded = {
    let doc: Document
    do {
      doc = try JSONDecoder().decode(Document.self, from: Data(generatedJSON.utf8))
    } catch {
      fatalError("KindRegistry.generated.swift does not decode (\(error)): run npm run config:generate")
    }
    let kinds = doc.order.compactMap { name -> Kind? in
      guard let entry = doc.kinds[name] else { return nil }
      return Kind(name: name, directory: entry.d, idPrefix: entry.p, fileExtension: entry.e, assetDirectory: entry.a)
    }
    return Loaded(kinds: kinds, extraFolders: doc.extraFolders)
  }()

  /// Every kind, in kind order.
  public static var kinds: [Kind] { loaded.kinds }
  /// Folders holding vault objects that aren't kinds (`chat`).
  public static var extraFolders: [String] { loaded.extraFolders }

  /// The start of every id of this kind, `<idPrefix>_`.
  public static func idStart(_ name: String) -> String {
    guard let kind = kinds.first(where: { $0.name == name }) else { fatalError("KindRegistry has no kind \(name)") }
    return "\(kind.idPrefix)_"
  }
}
