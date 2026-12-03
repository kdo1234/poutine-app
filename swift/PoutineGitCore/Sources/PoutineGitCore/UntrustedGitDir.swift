import Foundation
import PoutineFileProtection
import PoutineSyncCore

/// A `.git` from a backup is not a directory this process will copy onto a vault.
public enum UntrustedGitDirError: Error, Equatable, LocalizedError {
  case notADirectory

  public var errorDescription: String? { "Backup .git is not a directory." }
}

/// Refuses every symlink under `gitDir` without opening it, then replaces `config`
/// and removes hooks, attributes, `commondir`, `config.worktree`, and alternates.
public func sanitizeUntrustedGitDir(_ gitDir: URL, fileManager: FileManager = .default) throws {
  try rejectSymlinks(in: gitDir, fileManager: fileManager)
  try replaceUntrustedGitConfig(gitDir, fileManager: fileManager)
  for relative in ["hooks", "info/attributes", "commondir", "config.worktree", "objects/info/alternates"] {
    let url = gitDir.appendingPathComponent(relative)
    if gitItem(url).exists {
      try fileManager.removeItem(at: url)
    }
  }
}

private struct GitItem {
  var exists: Bool
  var symlink: Bool
  var directory: Bool
}

/// `isSymbolicLink` is the item itself. A link is not opened and not descended.
private func gitItem(_ url: URL) -> GitItem {
  // Asked first: a Windows link to a missing target must not read as absent.
  if VaultPathContainment.isWindowsLink(url) { return GitItem(exists: true, symlink: true, directory: false) }
  guard let values = SurfacedSyncFailure.optional("git.untrusted_git_dir.stat_32", absentIfMissing: true, { try url.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey]) })else {
    return GitItem(exists: false, symlink: false, directory: false)
  }
  let symlink = values.isSymbolicLink == true
  return GitItem(exists: true, symlink: symlink, directory: values.isDirectory == true && !symlink)
}

private func rejectSymlinks(in gitDir: URL, fileManager: FileManager) throws {
  var pending = [gitDir]
  while let current = pending.popLast() {
    let item = gitItem(current)
    if current == gitDir {
      if !item.exists || item.symlink || !item.directory { throw UntrustedGitDirError.notADirectory }
    } else if item.symlink {
      throw UntrustedGitDirError.notADirectory
    } else if !item.exists || !item.directory {
      continue
    }
    // By name: on Windows the URL listing throws on a link whose target is missing.
    pending.append(contentsOf: try fileManager.contentsOfDirectory(atPath: current.path).map { current.appendingPathComponent($0) })
  }
}

private func replaceUntrustedGitConfig(_ gitDir: URL, fileManager: FileManager) throws {
  let configURL = gitDir.appendingPathComponent("config")
  let original = gitItem(configURL).directory || gitItem(configURL).symlink
    ? ""
    : (SurfacedSyncFailure.optional("git.untrusted_git_dir.read_61", absentIfMissing: true, { try String(contentsOf: configURL, encoding: .utf8) })) ?? ""
  let sha256 = original.range(
    of: #"(?im)^\s*objectformat\s*=\s*sha256\s*$"#,
    options: .regularExpression,
  ) != nil
  let ignoreCase = fileManager.fileExists(atPath: gitDir.deletingLastPathComponent().appendingPathComponent(".GIT").path)
  // R13: probed as `git init` does, not assumed.
  let fileMode = try VaultFileProtection.volumeKeepsExecutableBit(in: gitDir, fileManager: fileManager)
  if gitItem(configURL).exists {
    try fileManager.removeItem(at: configURL)
  }
  var lines = [
    "[core]",
    "\trepositoryformatversion = \(sha256 ? 1 : 0)",
    "\tfilemode = \(fileMode)",
    "\tbare = false",
    "\tlogallrefupdates = true",
  ]
  if ignoreCase { lines.append("\tignorecase = true") }
  #if canImport(Darwin)
  lines.append("\tprecomposeunicode = true")
  #endif
  if sha256 {
    lines.append("[extensions]")
    lines.append("\tobjectformat = sha256")
  }
  try writeGitConfig(lines.joined(separator: "\n") + "\n", to: configURL)
}

private func writeGitConfig(_ text: String, to url: URL) throws {
  try VaultFileAccess.replace(text, at: url)
}
