# Clibgit2

libgit2 **1.9.7** and zlib **1.3.2**, compiled from source. Both are the official releases. There are no backports. One Windows edit and two Linux build edits are the only local changes, and the pin records those bytes: `src/libgit2/transports/winhttp.c` gives WinHTTP the server connect and read timeouts that upstream passes only to its socket streams (without it a server that never answers hangs a sync round); `src/util/fs_path.c` sets the iconv converter to an invalid descriptor before a directory walk frees it (`iconv_close(0)` faults), and `src/util/hash/rfc6234/sha.h` prefixes the unused SHA enumerators so they do not collide with OpenSSL. A security fix still arrives by moving to the release that carries it, then re-applying those three edits and updating their pin hashes. The module name is `Clibgit2`, which is what `import Clibgit2` in PoutineGitCore uses.

`libgit2-version.json` is the pin: the libgit2 tag, its commit and git tree, the download URLs, the zlib SHA-256, and the SHA-256 of every vendored file. `npm run libgit2:check` (part of `generated:check`) fails when a vendored file differs from the pin, when a file is added or missing, or when `include/git2/version.h` or `deps/zlib/zlib.h` names another version. The `dependency-min-versions` rows read `LIBGIT2_VERSION` and `ZLIB_VERSION` from those two headers.

## Upgrading

One command, run by hand (it reads the network, so no gate runs it):

    npm run libgit2:vendor -- --libgit2 v1.9.7 --zlib 1.3.2

`scripts/vendor-libgit2.mjs` downloads `https://github.com/libgit2/libgit2/archive/refs/tags/<tag>.tar.gz` and `https://zlib.net/zlib-<version>.tar.gz`, verifies both, and replaces the vendored files. `README.md`, the pin, `include/module.modulemap` and `configured/` are Poutine's and stay. Then raise the two `dependency-min-versions` rows in `config/concern-owner-allowlist.json`, port the call sites if the API moved, and build every consumer (`npm run swift:test`, `npm run mobile:simulator:build:check -- --offline`).

How the downloads are verified:

- libgit2 publishes neither a hash nor a signature for its release tarballs: the GitHub release has no assets, and the v1.9.7 tag (commit `49e408b3208bc3093757a1c2db938d3590f3f412`) is not signed. So the script checks the tarball against the git objects GitHub serves for the tag. The commit id the archive records (`git get-tar-commit-id`) must be the tag's commit, and the git tree hash of the unpacked archive must be that commit's tree (`29b18aa9210376513c391185b355e696856f9261` for v1.9.7). It refuses a draft or a pre-release.
- zlib: the tarball's SHA-256 must be the one zlib.net's front page publishes (`bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16` for 1.3.2).

## What is vendored

Only the files the SwiftPM target builds or ships:

- libgit2: `COPYING` (GPL-2.0 with the linking exception), `include/`, `src/libgit2/`, `src/util/`, and the bundled `deps/llhttp`, `deps/xdiff` and `deps/pcre2` (the Windows regex; `pcre2_fuzzsupport.c` is left out). Also left out: the CLI, tests, docs, CMake files, `git2.rc`, ntlmclient, chromium-zlib and libgit2's own copy of zlib.
- zlib, in `deps/zlib`: zlib.net's top-level `*.c` and `*.h` without `gz*.c`, `compress.c` and `uncompr.c` (the subset libgit2 builds), and `LICENSE`.

Poutine adds `include/module.modulemap` and `configured/git2_features.h`, the hand-written stand-in for the header libgit2's CMake generates from `src/util/git2_features.h.in`. On macOS it matches what CMake writes for SecureTransport HTTPS, no SSH, collision-detection SHA1, the bundled SHA256, `regcomp_l`, the bundled zlib and llhttp, and no NTLM or GSSAPI.

## Build settings (Package.swift)

- HTTPS uses SecureTransport on Apple and WinHTTP on Windows. The app's remotes are smart HTTP. SSH is not compiled.
- SHA1 is libgit2's bundled collision-detection code and SHA256 the bundled RFC 6234 code, on every platform. The other hash backends are excluded.
- Apple regex is POSIX: `regcomp_l` on macOS, `regcomp` on iOS. Windows regex is the bundled PCRE2, whose `config.h` values come in as defines, so no generated `config.h` is added.
- zlib stays unmodified. `Z_PREFIX` (so its symbols do not clash with a system libz) and the `NO_VIZ`, `NO_GZIP`, `STDC` and `HAVE_*` defines libgit2's zlib CMake file passes are cSettings, not an edited `zconf.h`.
- `GIT_DEPRECATE_HARD`: no deprecated libgit2 API is compiled, so a call to one fails to link.
- `-fno-modules`: the target compiles without clang modules, as libgit2's CMake build does. With modules, the C library module's hidden `struct entry` (`search.h`) clashes with the file-local `struct entry` of `indexer.c` and `xdiff/xpatience.c`. The old 1.3.0 tree renamed them in a local patch.

`CPoutineGitShim` still clears the git config search paths. Nothing here reads a user or system git config.

`CPoutineGitShim` also registers the http and https streams libgit2 opens (`PoutineHttpFraming.c`, `git_stream_register`): its own socket, SecureTransport over it for https, and an answer framer that ends each read at the end of an HTTP answer. libgit2 1.9.7's http client parses the rest of a body read with no response to fill, so a server that sends a second answer in the same read as the first (a misbehaving or hostile relay) made `on_header_complete` (`httpclient.c`) dereference NULL. Bytes after a complete answer, before the next request, refuse that request. The framer refuses every framing llhttp might read differently. The https stream calls libgit2's internal `git_stransport_stream_wrap`, so a vendor update must keep that symbol (a missing one fails the link) and its signature `git_stransport_stream_wrap(git_stream **out, git_stream *in, const char *host)` (`streams/stransport.h`): `testTheStransportDeclarationMatchesTheVendoredHeader` fails when the header's line changes.

## Security fixes

The 2026-07 advisories are fixed upstream in 1.9.5, so 1.9.7 has them: CVE-2026-53585 (GHSA-27m5-gxxh-x79j, unbounded allocation in `git_delta_apply`; a delta result over the pack object size cap, 2 GiB by default, is refused), CVE-2026-53584 (GHSA-cw77-j82w-mchm, submodule path traversal), GHSA-wfx7-g85r-q6vw (heap overflow in the bundled PCRE 8.45 through a `:/` revspec; 1.9.5 replaced it with PCRE2 10.47, and the Apple builds never compiled the bundled regex), CVE-2026-53587 (out-of-bounds read in `set_data`) and CVE-2026-53586 (credentials sent to an offsite redirect). 1.9.7 adds the libssh2 path escaping of CVE-2026-5917 (no SSH here). The 2024-02 fixes the old tree backported (CVE-2024-24577, CVE-2024-24575) are in 1.6.5 and later.

PoutineGitCore keeps its own index-path guard before every `git_index_add` (`requireSafeIndexPath` in `GitIndexPathGuard.swift`, the `vendored-libgit2-index-path-guard` ratchet). libgit2 1.9.7 refuses a `.` or `..` segment and `.git` in an index path itself (`git_path_is_valid` with `GIT_PATH_REJECT_INDEX_DEFAULTS` in `index_entry_create`), so that half of the guard is now a second check. A leading `/` (an empty first component) still passes libgit2's check, so the guard is the only refusal of it.
