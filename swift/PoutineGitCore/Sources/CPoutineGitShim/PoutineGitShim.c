#include "PoutineGitShim.h"
#include <git2.h>
#include <string.h>
#if !defined(_WIN32)
#include <signal.h>
#endif

void poutine_ignore_sigpipe(void) {
#if !defined(_WIN32)
  signal(SIGPIPE, SIG_IGN);
#endif
}

int poutine_git_clear_config_search_paths(void) {
  const int levels[] = {
    GIT_CONFIG_LEVEL_PROGRAMDATA,
    GIT_CONFIG_LEVEL_SYSTEM,
    GIT_CONFIG_LEVEL_XDG,
    GIT_CONFIG_LEVEL_GLOBAL,
  };
  for (unsigned long i = 0; i < sizeof(levels) / sizeof(levels[0]); i++) {
    int error = git_libgit2_opts(GIT_OPT_SET_SEARCH_PATH, levels[i], "");
    if (error < 0) return error;
  }
  return 0;
}

int poutine_git_set_server_timeouts(int connectMs, int readMs) {
  int error = git_libgit2_opts(GIT_OPT_SET_SERVER_CONNECT_TIMEOUT, connectMs);
  if (error < 0) return error;
  return git_libgit2_opts(GIT_OPT_SET_SERVER_TIMEOUT, readMs);
}

int poutine_git_set_config_search_path(int level, const char *path) {
  return git_libgit2_opts(GIT_OPT_SET_SEARCH_PATH, level, path);
}

int poutine_git_config_search_path(int level, char *buffer, unsigned long size) {
  git_buf path = GIT_BUF_INIT;
  int error = git_libgit2_opts(GIT_OPT_GET_SEARCH_PATH, level, &path);
  if (error < 0) return error;
  if (size == 0) {
    git_buf_dispose(&path);
    return -1;
  }
  unsigned long length = path.ptr ? (unsigned long)strlen(path.ptr) : 0;
  if (length >= size) length = size - 1;
  if (length > 0) memcpy(buffer, path.ptr, length);
  buffer[length] = '\0';
  git_buf_dispose(&path);
  return 0;
}
