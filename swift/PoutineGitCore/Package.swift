// swift-tools-version: 6.3

import PackageDescription

// Every platform leaves out the unused hash backends (collision detection is the one SHA1 and
// the bundled RFC 6234 code the one SHA256) and the tree's docs, licences and pin
// (Sources/Clibgit2/README.md).
let clibgit2CommonExcludes = [
  "src/util/hash/openssl.c",
  "src/util/hash/common_crypto.c",
  "src/util/hash/mbedtls.c",
  "src/util/hash/win32.c",
  "README.md",
  "libgit2-version.json",
  "COPYING",
  "deps/zlib/LICENSE",
  "deps/llhttp/LICENSE-MIT",
]

// The defines libgit2's CMake passes, for the one SwiftPM target that holds libgit2, its util
// library and the bundled llhttp, xdiff and zlib. zlib stays unmodified: Z_PREFIX (so its symbols
// do not clash with a system libz) and the defines libgit2's zlib CMake file passes come from
// here, not from an edited zconf.h.
let clibgit2CommonSettings: [CSetting] = [
  .headerSearchPath("configured"),
  .headerSearchPath("src/libgit2"),
  .headerSearchPath("src/util"),
  .headerSearchPath("deps/llhttp"),
  .headerSearchPath("deps/xdiff"),
  .headerSearchPath("deps/zlib"),
  .define("SHA1DC_NO_STANDARD_INCLUDES", to: "1"),
  .define("SHA1DC_CUSTOM_INCLUDE_SHA1_C", to: "\"git2_util.h\""),
  .define("SHA1DC_CUSTOM_INCLUDE_UBC_CHECK_C", to: "\"git2_util.h\""),
  .define("Z_PREFIX"),
  .define("NO_VIZ"),
  .define("NO_GZIP"),
  .define("STDC"),
  .define("HAVE_SYS_TYPES_H"),
  .define("HAVE_STDINT_H"),
  .define("HAVE_STDDEF_H"),
  .define("_FILE_OFFSET_BITS", to: "64"),
  // No deprecated libgit2 API is compiled, so a call to one fails to link.
  .define("GIT_DEPRECATE_HARD"),
  // libgit2 builds without clang modules, as its CMake build does. With them, the C library
  // module's hidden `struct entry` (search.h) clashes with the file-local `struct entry` of
  // indexer.c and xdiff/xpatience.c (the old tree renamed them in a local patch).
  .unsafeFlags(["-fno-modules"]),
]

#if os(Windows)
// The Darwin chaos proxy, the Apple restore symlink walk, and the Apple LAN /
// JavaScriptCore test adapters are omitted. PoutineGitCore does not import
// Darwin. libgit2 itself is the vendored Clibgit2 target below, which this
// manifest compiles with the WinHTTP backend.
let gitHostProducts: [Product] = []
let gitHostTargets: [Target] = []
let clibgit2Excludes = ["src/util/unix", "deps/pcre2/LICENCE.md"] + clibgit2CommonExcludes
// Windows regex is the bundled PCRE2. Its config.h values (deps/pcre2/CMakeLists.txt) come in
// as defines, so the tree needs no generated config.h.
let clibgit2Settings: [CSetting] = clibgit2CommonSettings + [
  .headerSearchPath("deps/pcre2"),
  .define("PCRE2_STATIC"),
  .define("PCRE2_EXPORT", to: ""),
  .define("PCRE2_EXP_DECL", to: ""),
  .define("PCRE2_EXP_DEFN", to: ""),
  .define("PCRE2_CODE_UNIT_WIDTH", to: "8"),
  .define("SUPPORT_PCRE2_8"),
  .define("SUPPORT_UNICODE"),
  .define("HAVE_ASSERT_H"),
  .define("HAVE_WINDOWS_H"),
  .define("LINK_SIZE", to: "2"),
  .define("HEAP_LIMIT", to: "20000000"),
  .define("MATCH_LIMIT", to: "10000000"),
  .define("MATCH_LIMIT_DEPTH", to: "MATCH_LIMIT"),
  .define("MAX_VARLOOKBEHIND", to: "255"),
  .define("NEWLINE_DEFAULT", to: "2"),
  .define("PARENS_NEST_LIMIT", to: "250"),
  .define("MAX_NAME_SIZE", to: "128"),
  .define("MAX_NAME_COUNT", to: "10000"),
  .define("WIN32"),
  .define("_WIN32_WINNT", to: "0x0600"),
  .define("_CRT_SECURE_NO_DEPRECATE"),
  .define("_CRT_NONSTDC_NO_DEPRECATE"),
  .define("_SCL_SECURE_NO_WARNINGS"),
  .define("_CRT_SECURE_NO_WARNINGS"),
]
let clibgit2Linker: [LinkerSetting] = [
  .linkedLibrary("winhttp"),
  .linkedLibrary("rpcrt4"),
  .linkedLibrary("crypt32"),
  .linkedLibrary("ole32"),
  .linkedLibrary("ws2_32"),
  .linkedLibrary("advapi32"),
]
#else
let gitHostProducts: [Product] = [
  // Test support shared with mac/BluetoothSyncHelper's chaos tests (loopback fault proxy).
  .library(name: "PoutineChaosTestSupport", targets: ["PoutineChaosTestSupport"]),
  // TestSkip: the one way a package test skips (Y11); under CI a skip is a failure.
  .library(name: "PoutineTestSkip", targets: ["PoutineTestSkip"]),
  // O_NOFOLLOW walk for in-place restore. The iOS plugin injects it (SYNC-5).
  .library(name: "PoutineGitRestoreApple", targets: ["PoutineGitRestoreApple"]),
]
let gitHostTargets: [Target] = [
  .target(name: "PoutineChaosTestSupport"),
  .target(name: "PoutineTestSkip"),
  .target(name: "PoutineGitRestoreApple"),
  .testTarget(
    name: "PoutineGitCoreTests",
    dependencies: [
      "PoutineGitCore",
      "PoutineChaosTestSupport",
      "PoutineTestSkip",
      "PoutineGitRestoreApple",
      // The merge engine's JavaScriptCore runtime (SYNC-5: injected at the edge, here the tests).
      .product(name: "PoutineJSHostJSC", package: "PoutineSyncCore"),
      .product(name: "PoutineLanApple", package: "PoutineSyncCore"),
      .product(name: "PoutineVaultPathApple", package: "PoutineSyncCore"),
      .product(name: "PoutineSyncTestSupport", package: "PoutineSyncCore"),
    ]
  ),
]
// Apple regex is POSIX (regcomp_l on macOS, regcomp on iOS). Bundled PCRE2 stays out.
// Win32 sources stay out.
let clibgit2Excludes = ["src/util/win32", "deps/pcre2"] + clibgit2CommonExcludes
let clibgit2Settings: [CSetting] = clibgit2CommonSettings + [
  .define("_GNU_SOURCE"),
]
let clibgit2Linker: [LinkerSetting] = [
  .linkedLibrary("iconv"),
  .linkedFramework("Security"),
  .linkedFramework("CoreFoundation"),
]
#endif

let package = Package(
  name: "PoutineGitCore",
  platforms: [
    .iOS("26.5"),
    .macOS(.v15),
  ],
  products: [
    .library(name: "PoutineGitCore", targets: ["PoutineGitCore"]),
  ] + gitHostProducts,
  dependencies: [
    .package(path: "../PoutineSyncCore"),
    .package(path: "../PoutineFileProtection"),
  ],
  targets: [
    // libgit2 (the official release that Sources/Clibgit2/libgit2-version.json pins, unmodified;
    // see that README), built from source. `import Clibgit2` names it.
    .target(
      name: "Clibgit2",
      exclude: clibgit2Excludes,
      publicHeadersPath: "include",
      cSettings: clibgit2Settings,
      linkerSettings: clibgit2Linker
    ),
    .target(
      name: "PoutineGitCore",
      dependencies: [
        "CPoutineGitShim",
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        .product(name: "PoutineJSHost", package: "PoutineSyncCore"),
        .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
        "Clibgit2",
      ]
    ),
    // C shims for libgit2's variadic options API (SEC-6: no user/system git config).
    .target(
      name: "CPoutineGitShim",
      dependencies: ["Clibgit2"]
    ),
  ] + gitHostTargets
)
