/// The advisory workaround for CVE-2024-24577 (heap corruption in libgit2's `has_dir_name`, fixed
/// upstream since 1.6.5; see Sources/Clibgit2/README.md), kept as defence in depth: a path that
/// starts with `/` or has a `..` segment never reaches `git_index_add`. The vendored libgit2 refuses
/// a `..` segment itself but accepts a leading `/` (an empty first component). Reset paths
/// and merge entries copied from a peer's trees both pass through here first; the
/// `vendored-libgit2-index-path-guard` ratchet fails on a `git_index_add` whose function skips it.
package func requireSafeIndexPath(_ path: String) throws {
  let segments = path.split(separator: "/", omittingEmptySubsequences: false)
  guard !path.hasPrefix("/"), !segments.contains("..") else {
    throw LibGit2RepositoryError.unsafeIndexPath(path)
  }
}
