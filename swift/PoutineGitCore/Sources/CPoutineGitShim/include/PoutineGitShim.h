#ifndef POUTINE_GIT_SHIM_H
#define POUTINE_GIT_SHIM_H

// The guard against a server's extra HTTP answers (poutine_git_guard_http_answers).
#include "PoutineHttpFraming.h"

/// SEC-6: point every libgit2 config search path (system, XDG, global, ProgramData)
/// at nothing, so libgit2 never reads the user's or the machine's git config —
/// only a repository's own (sanitized) config. `git_libgit2_opts` is variadic,
/// which Swift can't call, hence this shim. Returns 0, or the first libgit2 error.
int poutine_git_clear_config_search_paths(void);

/// Set how long libgit2 waits to connect to a server and for each read from it, in
/// milliseconds (GIT_OPT_SET_SERVER_CONNECT_TIMEOUT and GIT_OPT_SET_SERVER_TIMEOUT). Returns
/// 0, or the first libgit2 error.
int poutine_git_set_server_timeouts(int connectMs, int readMs);

/// Point one config level's search path at `path` (the ownership allowance's private folder,
/// `LibGit2Runtime`). Returns 0, or the libgit2 error.
int poutine_git_set_config_search_path(int level, const char *path);

/// The search path libgit2 now uses for a config level (`GIT_CONFIG_LEVEL_*`),
/// written into `buffer` (NUL-terminated); 0 on success. For tests.
int poutine_git_config_search_path(int level, char *buffer, unsigned long size);

/// Ignore SIGPIPE so a dropped relay socket fails the write with EPIPE instead of
/// killing the process. No-op on Windows, which has no SIGPIPE (SYNC-5, PORT-1).
void poutine_ignore_sigpipe(void);

#endif
