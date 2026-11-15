#include <stdio.h>

/* Loaded with DYLD_INSERT_LIBRARIES before main. A pipe block-buffers libc
   stdout; line buffering makes each newline visible to the stall killer. */
__attribute__((constructor))
static void poutine_line_buffer_stdio(void) {
  setvbuf(stdout, NULL, _IOLBF, 0);
  setvbuf(stderr, NULL, _IOLBF, 0);
}
