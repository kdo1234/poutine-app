#ifndef POUTINE_HTTP_FRAMING_H
#define POUTINE_HTTP_FRAMING_H

#include <stddef.h>

/// The guard between libgit2's HTTP client and the network (a misbehaving or hostile relay,
/// RemoteGitRelay). libgit2's http client (httpclient.c, `git_http_client_read_body` and
/// `complete_response_body`) parses a body with no response to fill: when one read brings the
/// end of an answer and the start of another, the parser runs into the second answer's headers
/// and `on_header_complete` dereferences that NULL response (signal 11, the whole process). The
/// vendored libgit2 stays unpatched; instead every stream it opens for http and https is ours:
/// a socket (and, for https, SecureTransport over it) whose reads end at the end of each answer.
/// Bytes past an answer wait for the next read, and only a request starts another final answer:
/// bytes a server sends after its complete answer, before the next request, refuse that request.
///
/// Registers the guard for every http and https stream libgit2 opens. Call it once, after
/// `git_libgit2_init` and before the first network call. Returns 0, or the libgit2 error.
/// On Windows libgit2 talks HTTP through WinHTTP, not its own client: a no-op there.
int poutine_git_guard_http_answers(void);

/// The answer framer the guard runs over each connection, for tests: it reads HTTP/1.x answers
/// as llhttp frames them (Content-Length, chunked, no body for 1xx/204/304, to the close
/// otherwise), refusing every framing llhttp might read differently (two Content-Lengths, both
/// Content-Length and Transfer-Encoding, any Transfer-Encoding but `chunked`, folded lines).
typedef struct poutine_http_framer poutine_http_framer;

/// The read ends at the end of an answer (`*taken` bytes belong to it).
#define POUTINE_HTTP_ANSWER_END 1
/// Every byte belongs to the answer still being read.
#define POUTINE_HTTP_ANSWER_MORE 0
/// The bytes are not an answer that was asked for; `poutine_http_framer_error` says why.
#define POUTINE_HTTP_ANSWER_REFUSED (-1)

poutine_http_framer *poutine_http_framer_new(void);
void poutine_http_framer_free(poutine_http_framer *framer);

/// The client wrote `len` bytes. The first write after a read (or the first ever) starts a
/// request: an answer is now due. A first request that is not HTTP (git://) turns the framer
/// off for the connection, and so does a CONNECT that a 2xx answer turned into a tunnel.
void poutine_http_framer_wrote(poutine_http_framer *framer, const char *data, size_t len);

/// Whether the connection expects bytes: false once every request is answered (or refused).
int poutine_http_framer_awaits_bytes(const poutine_http_framer *framer);

/// Feed `len` received bytes. `*taken` is how many belong to the answer being read: all of them,
/// or up to the end of that answer (POUTINE_HTTP_ANSWER_END). The rest belong to the next read.
int poutine_http_framer_read(poutine_http_framer *framer, const unsigned char *data, size_t len, size_t *taken);

/// Why the framer refused, or "" when it has not.
const char *poutine_http_framer_error(const poutine_http_framer *framer);

#endif
