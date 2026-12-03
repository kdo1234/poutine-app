#ifndef INCLUDE_features_h__
#define INCLUDE_features_h__

/* Hand-written stand-in for the header libgit2's CMake generates from
 * src/util/git2_features.h.in (Sources/Clibgit2/README.md). On macOS it matches
 * what CMake writes for -DUSE_HTTPS=SecureTransport -DUSE_SSH=OFF
 * -DUSE_SHA1=CollisionDetection -DUSE_SHA256=builtin -DREGEX_BACKEND=regcomp_l
 * -DUSE_BUNDLED_ZLIB=ON -DUSE_HTTP_PARSER=builtin -DUSE_NTLMCLIENT=OFF
 * -DUSE_GSSAPI=OFF. HTTPS only: SecureTransport on Apple, WinHTTP on Windows, OpenSSL on Linux.
 * No SSH, NTLM or GSS. SHA1 is the bundled collision-detection code and SHA256
 * the bundled RFC 6234 code on every platform. */

#define GIT_THREADS 1
#define GIT_HTTPS 1
#define GIT_HTTPPARSER_BUILTIN 1
#define GIT_SHA1_COLLISIONDETECT 1
#define GIT_SHA256_BUILTIN 1
#define GIT_COMPRESSION_BUILTIN 1

#if defined(__LP64__) || defined(_WIN64) || defined(__aarch64__) || defined(__x86_64__)
#define GIT_ARCH_64 1
#else
#define GIT_ARCH_32 1
#endif

#if defined(_WIN32)
#define GIT_WINHTTP 1
#define GIT_REGEX_BUILTIN 1
#define GIT_QSORT_MSC
#define GIT_IO_WSAPOLL 1
#elif defined(__linux__)
#define GIT_OPENSSL 1
#define GIT_USE_ICONV 1
#define GIT_USE_NSEC 1
#define GIT_USE_STAT_MTIM 1
#define GIT_USE_FUTIMENS 1
#define GIT_QSORT_GNU 1
#define GIT_RAND_GETLOADAVG 1
#define GIT_IO_POLL 1
#define GIT_IO_SELECT 1
#define GIT_REGEX_REGCOMP
#else
#define GIT_SECURE_TRANSPORT 1
#define GIT_USE_ICONV 1
#define GIT_USE_NSEC 1
#define GIT_USE_STAT_MTIMESPEC 1
#define GIT_USE_FUTIMENS 1
#define GIT_QSORT_BSD
#define GIT_RAND_GETLOADAVG 1
#define GIT_IO_POLL 1
#define GIT_IO_SELECT 1
/* regcomp_l is macOS only. iOS (and the simulator) mark it unavailable and
 * provide regcomp, which is the same POSIX backend without a locale argument. */
#if defined(__APPLE__)
#include <TargetConditionals.h>
#if TARGET_OS_OSX
#define GIT_REGEX_REGCOMP_L
#else
#define GIT_REGEX_REGCOMP
#endif
#else
#define GIT_REGEX_REGCOMP
#endif
#endif

#endif
