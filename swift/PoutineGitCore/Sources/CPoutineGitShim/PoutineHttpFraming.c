#include "PoutineHttpFraming.h"
#include <git2.h>
#include <git2/sys/errors.h>
#include <git2/sys/stream.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// ---- The answer framer (PoutineHttpFraming.h) ------------------------------------------------

enum framer_state {
  FRAMER_IDLE,        // every request is answered
  FRAMER_STATUS,      // an answer is due: its status line
  FRAMER_HEADERS,     // its header lines
  FRAMER_BODY,        // `remaining` bytes of a Content-Length body
  FRAMER_CHUNK_SIZE,  // a chunk-size line
  FRAMER_CHUNK_DATA,  // `remaining` bytes of a chunk
  FRAMER_CHUNK_END,   // the line break after a chunk
  FRAMER_TRAILERS,    // the trailer lines after the last chunk
  FRAMER_UNTIL_CLOSE, // a body that ends when the server closes (no answer can follow it)
  FRAMER_PASSTHROUGH, // not HTTP (git://), or a CONNECT tunnel
  FRAMER_FAILED,
};

// A line keeps its first bytes: enough for a status line, a framing header and a chunk size.
#define FRAMER_LINE_KEEP 256
// The status line, headers and trailers of one answer.
#define FRAMER_HEAD_MAX (1024 * 1024)
#define FRAMER_CHUNK_LINE_MAX 4096 // one chunk-size line, extensions included
// Larger than any body; well inside uint64_t.
#define FRAMER_LENGTH_MAX (((uint64_t)1) << 53)

struct poutine_http_framer {
  enum framer_state state;
  int classified;     // the first write said whether this connection speaks HTTP
  int last_was_write; // a write after a read starts a request
  int tunnel;         // the answer due is a CONNECT's
  unsigned queued;    // requests written while an earlier answer was still being read
  int status;
  int saw_length;
  int saw_chunked;
  uint64_t remaining;
  size_t head_bytes;
  size_t line_len;    // the whole line, past FRAMER_LINE_KEEP too
  int prev_cr;
  char line[FRAMER_LINE_KEEP + 1];
  char error[200];
};

poutine_http_framer *poutine_http_framer_new(void) {
  poutine_http_framer *framer = calloc(1, sizeof(*framer));
  if (framer) framer->state = FRAMER_IDLE;
  return framer;
}

void poutine_http_framer_free(poutine_http_framer *framer) { free(framer); }

const char *poutine_http_framer_error(const poutine_http_framer *framer) { return framer->error; }

int poutine_http_framer_awaits_bytes(const poutine_http_framer *framer) {
  return framer->state != FRAMER_IDLE && framer->state != FRAMER_FAILED;
}

static int refuse(poutine_http_framer *framer, const char *why) {
  if (framer->state != FRAMER_FAILED) {
    snprintf(framer->error, sizeof(framer->error), "the server's HTTP answer was refused: %s", why);
    framer->state = FRAMER_FAILED;
  }
  return POUTINE_HTTP_ANSWER_REFUSED;
}

static void expect_answer(poutine_http_framer *framer) {
  framer->state = FRAMER_STATUS;
  framer->status = 0;
  framer->saw_length = 0;
  framer->saw_chunked = 0;
  framer->remaining = 0;
  framer->head_bytes = 0;
  framer->line_len = 0;
  framer->prev_cr = 0;
}

// An HTTP request line starts with its method: upper-case letters, then a space.
static int looks_like_http_request(const char *data, size_t len) {
  size_t i = 0;
  while (i < len && data[i] >= 'A' && data[i] <= 'Z') i++;
  return i > 0 && i < len && data[i] == ' ';
}

void poutine_http_framer_wrote(poutine_http_framer *framer, const char *data, size_t len) {
  if (len == 0 || framer->state == FRAMER_FAILED || framer->state == FRAMER_PASSTHROUGH) return;
  if (framer->last_was_write) return; // more of the same request (its body)
  framer->last_was_write = 1;
  if (!framer->classified) {
    framer->classified = 1;
    if (!looks_like_http_request(data, len)) {
      framer->state = FRAMER_PASSTHROUGH;
      return;
    }
  }
  if (framer->state == FRAMER_IDLE) {
    expect_answer(framer);
    framer->tunnel = len >= 8 && memcmp(data, "CONNECT ", 8) == 0;
  } else if (framer->state == FRAMER_STATUS && framer->head_bytes == 0 && framer->line_len == 0) {
    // The answer due has not started: the rest of the same request (its body after a
    // 100 Continue).
  } else {
    framer->queued++;
  }
}

// The end of an answer: a final one (2xx and later) answers a request.
static int answer_end(poutine_http_framer *framer, int final) {
  if (!final) {
    expect_answer(framer);
  } else if (framer->queued > 0) {
    framer->queued--;
    expect_answer(framer);
  } else {
    framer->state = FRAMER_IDLE;
  }
  return POUTINE_HTTP_ANSWER_END;
}

static int is_space(char c) { return c == ' ' || c == '\t'; }

static int is_digit(char c) { return c >= '0' && c <= '9'; }

static int hex_value(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static int names_equal(const char *name, size_t len, const char *expected) {
  size_t expected_len = strlen(expected);
  if (len != expected_len) return 0;
  for (size_t i = 0; i < len; i++) {
    char c = name[i];
    if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    if (c != expected[i]) return 0;
  }
  return 1;
}

// "HTTP/<d>.<d> <ddd>", then the end or a space and the reason.
static int status_line(poutine_http_framer *framer, const char *line, size_t len) {
  if (len < 12 || memcmp(line, "HTTP/", 5) != 0 || !is_digit(line[5]) || line[6] != '.' ||
      !is_digit(line[7]) || line[8] != ' ' || !is_digit(line[9]) || !is_digit(line[10]) ||
      !is_digit(line[11]) || (len > 12 && line[12] != ' ')) {
    return refuse(framer, "its status line is not HTTP/1.x");
  }
  framer->status = (line[9] - '0') * 100 + (line[10] - '0') * 10 + (line[11] - '0');
  framer->state = FRAMER_HEADERS;
  return POUTINE_HTTP_ANSWER_MORE;
}

static int header_line(poutine_http_framer *framer, const char *line, size_t kept, size_t len) {
  if (is_space(line[0])) return refuse(framer, "it folds a header line");
  const char *colon = memchr(line, ':', kept);
  if (!colon) {
    // A name longer than the kept bytes is no framing header.
    return len > kept ? POUTINE_HTTP_ANSWER_MORE : refuse(framer, "a header line has no colon");
  }
  size_t name_len = (size_t)(colon - line);
  while (name_len > 0 && is_space(line[name_len - 1])) name_len--;
  int length = names_equal(line, name_len, "content-length");
  int encoding = names_equal(line, name_len, "transfer-encoding");
  if (!length && !encoding) return POUTINE_HTTP_ANSWER_MORE;
  if (len > kept) return refuse(framer, "a framing header is too long");
  const char *value = colon + 1;
  const char *end = line + kept;
  while (value < end && is_space(*value)) value++;
  while (end > value && is_space(end[-1])) end--;
  if (encoding) {
    if (framer->saw_chunked) return refuse(framer, "it has two Transfer-Encoding headers");
    if (!names_equal(value, (size_t)(end - value), "chunked")) {
      return refuse(framer, "its Transfer-Encoding is not chunked");
    }
    framer->saw_chunked = 1;
    return POUTINE_HTTP_ANSWER_MORE;
  }
  if (framer->saw_length) return refuse(framer, "it has two Content-Length headers");
  if (value == end) return refuse(framer, "its Content-Length is empty");
  uint64_t number = 0;
  for (const char *c = value; c < end; c++) {
    if (!is_digit(*c)) return refuse(framer, "its Content-Length is not a number");
    number = number * 10 + (uint64_t)(*c - '0');
    if (number > FRAMER_LENGTH_MAX) return refuse(framer, "its Content-Length is too large");
  }
  framer->saw_length = 1;
  framer->remaining = number;
  return POUTINE_HTTP_ANSWER_MORE;
}

// The empty line after the headers: how the body is framed.
static int head_end(poutine_http_framer *framer) {
  int status = framer->status;
  if (framer->tunnel && status >= 200 && status < 300) {
    framer->state = FRAMER_PASSTHROUGH;
    return POUTINE_HTTP_ANSWER_END;
  }
  if (status == 101) return refuse(framer, "it switches protocols");
  if (status < 200) return answer_end(framer, 0);
  if (status == 204 || status == 304) return answer_end(framer, 1);
  if (framer->saw_chunked) {
    if (framer->saw_length) return refuse(framer, "it has both Content-Length and Transfer-Encoding");
    framer->state = FRAMER_CHUNK_SIZE;
    return POUTINE_HTTP_ANSWER_MORE;
  }
  if (framer->saw_length) {
    if (framer->remaining == 0) return answer_end(framer, 1);
    framer->state = FRAMER_BODY;
    return POUTINE_HTTP_ANSWER_MORE;
  }
  framer->state = FRAMER_UNTIL_CLOSE;
  return POUTINE_HTTP_ANSWER_MORE;
}

// Hex digits, then the end, a chunk extension (`;`) or spaces.
static int chunk_size_line(poutine_http_framer *framer, const char *line, size_t kept) {
  uint64_t size = 0;
  size_t i = 0;
  for (; i < kept && hex_value(line[i]) >= 0; i++) {
    if (i >= 15) return refuse(framer, "a chunk size is too large");
    size = size * 16 + (uint64_t)hex_value(line[i]);
  }
  if (i == 0 || (i < kept && line[i] != ';' && !is_space(line[i]))) {
    return refuse(framer, "a chunk size is not hex");
  }
  if (size == 0) {
    framer->state = FRAMER_TRAILERS;
  } else {
    framer->remaining = size;
    framer->state = FRAMER_CHUNK_DATA;
  }
  return POUTINE_HTTP_ANSWER_MORE;
}

static int line_end(poutine_http_framer *framer) {
  size_t len = framer->line_len - (size_t)framer->prev_cr;
  size_t kept = len < FRAMER_LINE_KEEP ? len : FRAMER_LINE_KEEP;
  const char *line = framer->line;
  framer->line_len = 0;
  framer->prev_cr = 0;
  switch (framer->state) {
  case FRAMER_STATUS:
    // llhttp skips line breaks before an answer.
    return len == 0 ? POUTINE_HTTP_ANSWER_MORE : status_line(framer, line, kept);
  case FRAMER_HEADERS:
    return len == 0 ? head_end(framer) : header_line(framer, line, kept, len);
  case FRAMER_CHUNK_SIZE:
    return chunk_size_line(framer, line, kept);
  case FRAMER_CHUNK_END:
    if (len != 0) return refuse(framer, "a chunk does not end with a line break");
    framer->state = FRAMER_CHUNK_SIZE;
    return POUTINE_HTTP_ANSWER_MORE;
  case FRAMER_TRAILERS:
    return len == 0 ? answer_end(framer, 1) : POUTINE_HTTP_ANSWER_MORE;
  default:
    return refuse(framer, "the framer lost its place");
  }
}

static int line_byte(poutine_http_framer *framer, unsigned char byte) {
  if (framer->state == FRAMER_CHUNK_SIZE || framer->state == FRAMER_CHUNK_END) {
    // Chunk framing is not head: a long body has any number of chunks. One line is capped instead.
    if (framer->line_len >= FRAMER_CHUNK_LINE_MAX) return refuse(framer, "a chunk-size line is too long");
  } else if (framer->state != FRAMER_STATUS || framer->line_len > 0 || (byte != '\r' && byte != '\n')) {
    if (++framer->head_bytes > FRAMER_HEAD_MAX) return refuse(framer, "its headers are too large");
  }
  if (byte == '\n') return line_end(framer);
  if (framer->prev_cr) return refuse(framer, "a carriage return is not followed by a line feed");
  if (byte == '\r') {
    framer->prev_cr = 1;
  } else if (framer->line_len < FRAMER_LINE_KEEP) {
    framer->line[framer->line_len] = (char)byte;
  }
  framer->line_len++;
  return POUTINE_HTTP_ANSWER_MORE;
}

int poutine_http_framer_read(poutine_http_framer *framer, const unsigned char *data, size_t len, size_t *taken) {
  size_t i = 0;
  *taken = 0;
  if (len == 0) return POUTINE_HTTP_ANSWER_MORE;
  if (framer->state == FRAMER_FAILED) return POUTINE_HTTP_ANSWER_REFUSED;
  if (framer->state == FRAMER_IDLE) return refuse(framer, "it sent bytes no request asked for");
  framer->last_was_write = 0;
  while (i < len) {
    switch (framer->state) {
    case FRAMER_PASSTHROUGH:
    case FRAMER_UNTIL_CLOSE:
      *taken = len;
      return POUTINE_HTTP_ANSWER_MORE;
    case FRAMER_BODY:
    case FRAMER_CHUNK_DATA: {
      uint64_t left = (uint64_t)(len - i);
      uint64_t n = framer->remaining < left ? framer->remaining : left;
      i += (size_t)n;
      framer->remaining -= n;
      if (framer->remaining == 0) {
        if (framer->state == FRAMER_BODY) {
          *taken = i;
          return answer_end(framer, 1);
        }
        framer->state = FRAMER_CHUNK_END;
      }
      break;
    }
    case FRAMER_IDLE:
    case FRAMER_FAILED:
      return refuse(framer, "the framer lost its place");
    default: {
      int result = line_byte(framer, data[i++]);
      if (result != POUTINE_HTTP_ANSWER_MORE) {
        *taken = i;
        return result;
      }
    }
    }
  }
  *taken = len;
  return POUTINE_HTTP_ANSWER_MORE;
}

// ---- The streams libgit2 opens (PoutineHttpFraming.h) ----------------------------------------

#if defined(_WIN32)

int poutine_git_guard_http_answers(void) { return 0; }

#else

#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#if defined(__APPLE__)
// libgit2's SecureTransport stream over a stream it does not own. It is not public API; it is what
// `git_tls_stream_wrap` calls when no TLS stream is registered. The libgit2 header needs libgit2's
// private include paths, so this is a copy of its line; HttpAnswerFramingTests compares the two.
extern int git_stransport_stream_wrap(git_stream **out, git_stream *in, const char *host);
#endif

// A TCP socket, as libgit2's own (streams/socket.c, which a registered stream replaces and
// cannot reach): every address in turn, TCP keepalive, and the server timeouts
// (GIT_OPT_SET_SERVER_TIMEOUT, GIT_OPT_SET_SERVER_CONNECT_TIMEOUT).
typedef struct {
  git_stream parent;
  char *host;
  char *port;
  int fd;
} poutine_socket_stream;

static void set_net_error(const char *what) {
  git_error_set(GIT_ERROR_NET, "%s: %s", what, strerror(errno));
}

static int set_nonblocking(int fd) {
  int flags = fcntl(fd, F_GETFL, 0);
  if (flags == -1 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) != 0) {
    set_net_error("could not set socket non-blocking");
    return -1;
  }
  return 0;
}

static int connect_with_timeout(int fd, const struct addrinfo *address, int timeout) {
  if (timeout && set_nonblocking(fd) < 0) return -1;
  if (connect(fd, address->ai_addr, address->ai_addrlen) == 0) return 0;
  if (errno != EINPROGRESS) return -1;
  struct pollfd poll_fd = {.fd = fd, .events = POLLOUT, .revents = 0};
  int ready = poll(&poll_fd, 1, timeout);
  if (ready == 0) return GIT_TIMEOUT;
  if (ready != 1) return -1;
  int socket_error = 0;
  socklen_t error_len = sizeof(socket_error);
  if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &socket_error, &error_len) < 0) return -1;
  if (socket_error == ETIMEDOUT) return GIT_TIMEOUT;
  if (socket_error != 0) {
    errno = socket_error;
    return -1;
  }
  return 0;
}

static void enable_keepalive(int fd) {
  int on = 1;
  if (setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &on, sizeof(on)) != 0) return;
#if defined(__APPLE__)
  int idle = 60;
  setsockopt(fd, IPPROTO_TCP, TCP_KEEPALIVE, &idle, sizeof(idle));
#endif
}

static int socket_connect(git_stream *stream) {
  poutine_socket_stream *st = (poutine_socket_stream *)stream;
  struct addrinfo hints, *info = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_socktype = SOCK_STREAM;
  hints.ai_family = AF_UNSPEC;
  int resolved = getaddrinfo(st->host, st->port, &hints, &info);
  if (resolved != 0) {
    git_error_set(GIT_ERROR_NET, "failed to resolve address for %s: %s", st->host, gai_strerror(resolved));
    return -1;
  }
  int error = -1;
  int fd = -1;
  for (struct addrinfo *p = info; p != NULL; p = p->ai_next) {
    fd = socket(p->ai_family, p->ai_socktype, p->ai_protocol);
    if (fd < 0) continue;
    fcntl(fd, F_SETFD, FD_CLOEXEC);
#if defined(SO_NOSIGPIPE)
    int on = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
    if (p->ai_family == AF_INET) enable_keepalive(fd);
    error = connect_with_timeout(fd, p, st->parent.connect_timeout);
    if (error == 0) break;
    close(fd);
    fd = -1;
    if (error == GIT_TIMEOUT) break;
  }
  freeaddrinfo(info);
  if (fd < 0) {
    if (error == GIT_TIMEOUT) {
      git_error_set(GIT_ERROR_NET, "failed to connect to %s: Operation timed out", st->host);
    } else {
      git_error_set(GIT_ERROR_OS, "failed to connect to %s", st->host);
    }
    return -1;
  }
  if (st->parent.timeout && !st->parent.connect_timeout && set_nonblocking(fd) < 0) {
    close(fd);
    return -1;
  }
  st->fd = fd;
  return 0;
}

// Wait up to the stream's timeout for `events`; 1 ready, GIT_TIMEOUT, or -1.
static int wait_for(poutine_socket_stream *st, short events, const char *timed_out) {
  struct pollfd poll_fd = {.fd = st->fd, .events = events, .revents = 0};
  int ready = poll(&poll_fd, 1, st->parent.timeout);
  if (ready == 0) {
    git_error_set(GIT_ERROR_NET, "%s", timed_out);
    return GIT_TIMEOUT;
  }
  return ready == 1 ? 1 : -1;
}

static ssize_t socket_read(git_stream *stream, void *data, size_t len) {
  poutine_socket_stream *st = (poutine_socket_stream *)stream;
  ssize_t got = recv(st->fd, data, len, 0);
  if (got < 0 && st->parent.timeout && (errno == EAGAIN || errno == EWOULDBLOCK)) {
    int ready = wait_for(st, POLLIN, "could not read from socket: timed out");
    if (ready != 1) return ready == GIT_TIMEOUT ? GIT_TIMEOUT : -1;
    got = recv(st->fd, data, len, 0);
  }
  if (got < 0) set_net_error("error receiving data from socket");
  return got < 0 ? -1 : got;
}

static ssize_t socket_write(git_stream *stream, const char *data, size_t len, int flags) {
  poutine_socket_stream *st = (poutine_socket_stream *)stream;
  (void)flags;
  ssize_t sent = send(st->fd, data, len, 0);
  if (sent < 0 && st->parent.timeout && (errno == EAGAIN || errno == EWOULDBLOCK)) {
    int ready = wait_for(st, POLLOUT, "could not write to socket: timed out");
    if (ready != 1) return ready == GIT_TIMEOUT ? GIT_TIMEOUT : -1;
    sent = send(st->fd, data, len, 0);
  }
  if (sent < 0) set_net_error("error sending data to socket");
  return sent < 0 ? -1 : sent;
}

static int socket_close(git_stream *stream) {
  poutine_socket_stream *st = (poutine_socket_stream *)stream;
  int error = st->fd >= 0 ? close(st->fd) : 0;
  st->fd = -1;
  return error;
}

static void socket_free(git_stream *stream) {
  poutine_socket_stream *st = (poutine_socket_stream *)stream;
  if (st->fd >= 0) close(st->fd);
  free(st->host);
  free(st->port);
  free(st);
}

static int server_timeout(git_libgit2_opt_t option) {
  int timeout = 0;
  return git_libgit2_opts(option, &timeout) == 0 ? timeout : 0;
}

static int socket_stream_new(git_stream **out, const char *host, const char *port) {
  poutine_socket_stream *st = calloc(1, sizeof(*st));
  if (!st) {
    git_error_set_oom();
    return -1;
  }
  st->host = strdup(host);
  st->port = strdup(port ? port : "80");
  if (!st->host || !st->port) {
    socket_free(&st->parent);
    git_error_set_oom();
    return -1;
  }
  st->fd = -1;
  st->parent.version = GIT_STREAM_VERSION;
  st->parent.timeout = server_timeout(GIT_OPT_GET_SERVER_TIMEOUT);
  st->parent.connect_timeout = server_timeout(GIT_OPT_GET_SERVER_CONNECT_TIMEOUT);
  st->parent.connect = socket_connect;
  st->parent.read = socket_read;
  st->parent.write = socket_write;
  st->parent.close = socket_close;
  st->parent.free = socket_free;
  *out = &st->parent;
  return 0;
}

// The guard: `io` (a socket, or TLS over one) read through the answer framer. Bytes past the end
// of an answer wait in `held` for the next read.
typedef struct {
  git_stream parent;
  git_stream *io;
  git_stream *owned_socket; // under `io` when `io` is TLS that does not own it
  int connect_socket;       // `owned_socket` is ours to connect
  poutine_http_framer *framer;
  unsigned char *held;
  size_t held_start;
  size_t held_len;
} poutine_guarded_stream;

static int guarded_connect(git_stream *stream) {
  poutine_guarded_stream *st = (poutine_guarded_stream *)stream;
  if (st->connect_socket && st->owned_socket->connect(st->owned_socket) < 0) return -1;
  return st->io->connect(st->io);
}

static int guarded_certificate(git_cert **out, git_stream *stream) {
  poutine_guarded_stream *st = (poutine_guarded_stream *)stream;
  return st->io->certificate(out, st->io);
}

static int guarded_set_proxy(git_stream *stream, const git_proxy_options *options) {
  poutine_guarded_stream *st = (poutine_guarded_stream *)stream;
  return st->io->set_proxy(st->io, options);
}

static ssize_t guarded_refuse(poutine_guarded_stream *st) {
  git_error_set_str(GIT_ERROR_NET, poutine_http_framer_error(st->framer));
  return -1;
}

static ssize_t guarded_read(git_stream *stream, void *data, size_t len) {
  poutine_guarded_stream *st = (poutine_guarded_stream *)stream;
  if (!poutine_http_framer_awaits_bytes(st->framer)) {
    if (!*poutine_http_framer_error(st->framer)) {
      git_error_set_str(GIT_ERROR_NET, "the server's HTTP answer was refused: a read went past its end");
      return -1;
    }
    return guarded_refuse(st);
  }
  size_t got;
  int held = st->held_len > 0;
  if (held) {
    got = st->held_len < len ? st->held_len : len;
    memcpy(data, st->held + st->held_start, got);
  } else {
    ssize_t received = st->io->read(st->io, data, len);
    if (received <= 0) return received;
    got = (size_t)received;
  }
  size_t taken = 0;
  if (poutine_http_framer_read(st->framer, data, got, &taken) == POUTINE_HTTP_ANSWER_REFUSED) {
    return guarded_refuse(st);
  }
  if (held) {
    st->held_start += taken;
    st->held_len -= taken;
  } else if (taken < got) {
    free(st->held);
    st->held = malloc(got - taken);
    if (!st->held) {
      git_error_set_oom();
      return -1;
    }
    memcpy(st->held, (unsigned char *)data + taken, got - taken);
    st->held_start = 0;
    st->held_len = got - taken;
  }
  return (ssize_t)taken;
}

// Bytes held after a complete answer came before this request: the server sent them unasked.
// Line breaks alone llhttp skips, so they are dropped.
static int held_bytes_unasked(poutine_guarded_stream *st) {
  if (st->held_len == 0 || poutine_http_framer_awaits_bytes(st->framer)) return 0;
  for (size_t i = 0; i < st->held_len; i++) {
    unsigned char byte = st->held[st->held_start + i];
    if (byte != '\r' && byte != '\n') return 1;
  }
  st->held_len = 0;
  return 0;
}

static ssize_t guarded_write(git_stream *stream, const char *data, size_t len, int flags) {
  poutine_guarded_stream *st = (poutine_guarded_stream *)stream;
  if (held_bytes_unasked(st)) {
    git_error_set(GIT_ERROR_NET,
                  "the server's HTTP answer was refused: it sent %zu bytes after its complete answer, before the next request",
                  st->held_len);
    return -1;
  }
  poutine_http_framer_wrote(st->framer, data, len);
  return st->io->write(st->io, data, len, flags);
}

static int guarded_close(git_stream *stream) {
  poutine_guarded_stream *st = (poutine_guarded_stream *)stream;
  int error = st->io->close(st->io);
  if (st->owned_socket && st->owned_socket->close(st->owned_socket) < 0) error = -1;
  return error;
}

static void guarded_free(git_stream *stream) {
  poutine_guarded_stream *st = (poutine_guarded_stream *)stream;
  st->io->free(st->io);
  if (st->owned_socket) st->owned_socket->free(st->owned_socket);
  poutine_http_framer_free(st->framer);
  free(st->held);
  free(st);
}

// Guard `io`. On failure `io` and `owned_socket` are freed.
static int guard(git_stream **out, git_stream *io, git_stream *owned_socket, int connect_socket) {
  poutine_guarded_stream *st = calloc(1, sizeof(*st));
  poutine_http_framer *framer = poutine_http_framer_new();
  if (!st || !framer) {
    free(st);
    poutine_http_framer_free(framer);
    io->free(io);
    if (owned_socket) owned_socket->free(owned_socket);
    git_error_set_oom();
    return -1;
  }
  st->io = io;
  st->owned_socket = owned_socket;
  st->connect_socket = connect_socket;
  st->framer = framer;
  st->parent.version = GIT_STREAM_VERSION;
  st->parent.encrypted = io->encrypted;
  st->parent.proxy_support = io->proxy_support;
  st->parent.timeout = io->timeout;
  st->parent.connect_timeout = io->connect_timeout;
  st->parent.connect = guarded_connect;
  st->parent.certificate = io->certificate ? guarded_certificate : NULL;
  st->parent.set_proxy = io->set_proxy ? guarded_set_proxy : NULL;
  st->parent.read = guarded_read;
  st->parent.write = guarded_write;
  st->parent.close = guarded_close;
  st->parent.free = guarded_free;
  *out = &st->parent;
  return 0;
}

static int guarded_socket_new(git_stream **out, const char *host, const char *port) {
  git_stream *socket = NULL;
  if (socket_stream_new(&socket, host, port) < 0) return -1;
  return guard(out, socket, NULL, 0);
}

#if defined(__APPLE__)
static int guarded_tls_new(git_stream **out, const char *host, const char *port) {
  git_stream *socket = NULL;
  git_stream *tls = NULL;
  if (socket_stream_new(&socket, host, port ? port : "443") < 0) return -1;
  if (git_stransport_stream_wrap(&tls, socket, host) < 0) {
    socket->free(socket);
    return -1;
  }
  return guard(out, tls, socket, 1);
}

// TLS through a proxy's CONNECT tunnel: `in` is the caller's.
static int guarded_tls_wrap(git_stream **out, git_stream *in, const char *host) {
  git_stream *tls = NULL;
  if (git_stransport_stream_wrap(&tls, in, host) < 0) return -1;
  return guard(out, tls, NULL, 0);
}
#endif

int poutine_git_guard_http_answers(void) {
  git_stream_registration standard = {GIT_STREAM_VERSION, guarded_socket_new, NULL};
  int error = git_stream_register(GIT_STREAM_STANDARD, &standard);
#if defined(__APPLE__)
  if (error == 0) {
    git_stream_registration tls = {GIT_STREAM_VERSION, guarded_tls_new, guarded_tls_wrap};
    error = git_stream_register(GIT_STREAM_TLS, &tls);
  }
#endif
  return error;
}

#endif
