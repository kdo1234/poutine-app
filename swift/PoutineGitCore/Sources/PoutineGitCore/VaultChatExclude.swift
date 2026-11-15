import Foundation
import PoutineFileProtection

/// A shared vault keeps `chat/` out of git on every device through the repository's own
/// `.git/info/exclude` (docs/shared-vaults-design.md "Chats"): git and libgit2 both honour it for
/// status, `add --all` and `git_index_add_all`. The Electron twin is `keepChatsLocal`
/// (electron/workspaceGit.ts); both write the same line.
public enum VaultChatExclude {
  public static let line = "/chat/"

  /// The repository's exclude file.
  static func excludeURL(repoPath: URL) -> URL {
    repoPath.appendingPathComponent(".git/info/exclude")
  }

  /// Adds the chat line when it is missing; the file's other lines stay. Throws a no-such-file
  /// error when the vault has no repository yet, and when the file can't be written.
  public static func ensure(repoPath: URL) throws {
    let gitDirectory = repoPath.appendingPathComponent(".git")
    // Listing the folder fails when there is no repository: creating `.git/info` would invent one.
    _ = try FileManager.default.contentsOfDirectory(atPath: gitDirectory.path)
    let url = excludeURL(repoPath: repoPath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    var text = ""
    do {
      text = try String(contentsOf: url, encoding: .utf8)
    } catch CocoaError.fileReadNoSuchFile {
      text = ""
    }
    if text.split(whereSeparator: \.isNewline).contains(where: { $0.trimmingCharacters(in: .whitespaces) == line }) { return }
    if !text.isEmpty, !text.hasSuffix("\n") { text += "\n" }
    try VaultFileAccess.replace(Data((text + line + "\n").utf8), at: url)
  }
}
