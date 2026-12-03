// swift-tools-version: 6.3

import Foundation
import PackageDescription

/// The macOS-only test files (config/swift-test-platforms.json), which Linux and Windows do not compile.
func darwinOnlyTests(_ target: String) -> [String] {
  let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../config/swift-test-platforms.json").standardizedFileURL
  let parsed: Any
  do { parsed = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) } catch { fatalError("cannot read \(url.path): \(error)") }
  guard let table = parsed as? [String: Any],
    let entry = table[target] as? [String: Any], let files = entry["darwinOnly"] as? [String: String]
  else { fatalError("cannot read \(url.path) for \(target)") }
  return files.keys.sorted()
}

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

/// `PoutineGitRemote` and the test targets of Windows and Linux. They differ in the vault path module only.
func portableHostTargets(vaultPaths: String, swiftSettings: [SwiftSetting], linker: [LinkerSetting]) -> [Target] {
  [
    .executableTarget(
      name: "PoutineGitRemote",
      dependencies: [
        "PoutineGitCore",
        .product(name: "PoutineSyncCore", package: "PoutineSyncCore"),
        .product(name: "PoutineJSHost", package: "PoutineSyncCore"),
        .product(name: vaultPaths, package: "PoutineSyncCore"),
      ],
      swiftSettings: swiftSettings,
      linkerSettings: linker
    ),
    .target(name: "PoutineChaosTestSupport"),
    .target(name: "PoutineTestSkip"),
    // The no-follow walk the restore tests inject (the name is the Apple edge's).
    .target(name: "PoutineGitRestoreApple"),
    .testTarget(
      name: "PoutineGitCoreTests",
      dependencies: [
        "PoutineGitCore",
        "PoutineChaosTestSupport",
        "PoutineTestSkip",
        "PoutineGitRestoreApple",
        .product(name: "PoutineJSHost", package: "PoutineSyncCore"),
        .product(name: vaultPaths, package: "PoutineSyncCore"),
        .product(name: "PoutineSyncTestSupport", package: "PoutineSyncCore"),
        .product(name: "Crypto", package: "swift-crypto"),
      ],
      exclude: darwinOnlyTests("PoutineGitCoreTests"),
      swiftSettings: swiftSettings,
      linkerSettings: linker
    ),
  ]
}

#if os(Windows)
// The tests hash with swift-crypto here; Apple's use CryptoKit.
let gitHostDependencies: [Package.Dependency] = [.package(url: "https://github.com/apple/swift-crypto.git", from: "4.5.0")]
// The Darwin chaos proxy, the Apple restore symlink walk, and the Apple LAN /
// JavaScriptCore test adapters are omitted. PoutineGitCore does not import
// Darwin. libgit2 itself is the vendored Clibgit2 target below, which this
// manifest compiles with the WinHTTP backend.
// PoutineGitRemote is the library's Windows entry (SYNC-9). It is not a second
// git program: it runs RemoteRelaySyncService and asks Electron for each merge.
let gitHostProducts: [Product] = [
  .executable(name: "PoutineGitRemote", targets: ["PoutineGitRemote"]),
]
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
  // MSVC has no POSIX ssize_t. A command-line macro covers every C target that
  // includes the public headers (Clibgit2 and the shim). intptr_t matches SSIZE_T.
  .define("ssize_t", to: "intptr_t"),
]
let shimCSettings: [CSetting] = [
  .define("ssize_t", to: "intptr_t"),
]
// The C target's -Dssize_t reaches cl.exe. Swift's clang module build of the
// public headers does not, and those headers use ssize_t (git2/sys/stream.h).
let gitCoreSwiftSettings: [SwiftSetting] = [
  .unsafeFlags(["-Xcc", "-Dssize_t=intptr_t"]),
]
let clibgit2Linker: [LinkerSetting] = [
  .linkedLibrary("winhttp"),
  .linkedLibrary("rpcrt4"),
  .linkedLibrary("crypt32"),
  .linkedLibrary("ole32"),
  .linkedLibrary("ws2_32"),
  .linkedLibrary("advapi32"),
]
// The executable imports PoutineGitCore, so its own clang module build of the
// public headers needs the same ssize_t define. The libraries link the exe.
let gitHostTargets = portableHostTargets(vaultPaths: "PoutineVaultPathWindows", swiftSettings: gitCoreSwiftSettings, linker: clibgit2Linker)
#elseif os(Linux)
// The tests hash with swift-crypto here; Apple's use CryptoKit.
let gitHostDependencies: [Package.Dependency] = [.package(url: "https://github.com/apple/swift-crypto.git", from: "4.5.0")]
// Linux is not the Apple build: no Security, no CoreFoundation, no SecureTransport.
// HTTPS is OpenSSL (git2_features.h). PoutineGitRemote is the same remote-git
// entry the Windows build uses. It is not a second git program.
let gitHostProducts: [Product] = [
  .executable(name: "PoutineGitRemote", targets: ["PoutineGitRemote"]),
  .library(name: "PoutineChaosTestSupport", targets: ["PoutineChaosTestSupport"]),
  .library(name: "PoutineTestSkip", targets: ["PoutineTestSkip"]),
  .library(name: "PoutineGitRestoreApple", targets: ["PoutineGitRestoreApple"]),
]
let clibgit2Excludes = ["src/util/win32", "deps/pcre2"] + clibgit2CommonExcludes
let clibgit2Settings: [CSetting] = clibgit2CommonSettings + [
  .define("_GNU_SOURCE"),
]
let clibgit2Linker: [LinkerSetting] = [
  .linkedLibrary("ssl"),
  .linkedLibrary("crypto"),
]
let shimCSettings: [CSetting] = []
let gitCoreSwiftSettings: [SwiftSetting] = []
let gitHostTargets = portableHostTargets(vaultPaths: "PoutineVaultPathPosix", swiftSettings: gitCoreSwiftSettings, linker: clibgit2Linker)
#else
let gitHostDependencies: [Package.Dependency] = []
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
      .product(name: "PoutineVaultPathPosix", package: "PoutineSyncCore"),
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
let shimCSettings: [CSetting] = []
let gitCoreSwiftSettings: [SwiftSetting] = []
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
  ] + gitHostDependencies,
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
      ],
      swiftSettings: gitCoreSwiftSettings
    ),
    // C shims for libgit2's variadic options API (SEC-6: no user/system git config).
    .target(
      name: "CPoutineGitShim",
      dependencies: ["Clibgit2"],
      cSettings: shimCSettings
    ),
  ] + gitHostTargets
)
