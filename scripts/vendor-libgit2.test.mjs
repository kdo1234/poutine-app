import { execFileSync } from 'node:child_process'
import { tarBin } from './lib/systemBins.mjs'
import { gitBin } from './lib/gitBin.mjs'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { libgit2Subset, pinName, vendoredLibgit2Problems, vendorLibgit2, zlibPublishedSha256, zlibSubset } from './vendor-libgit2.mjs'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

// Offline: every download and API answer comes from the fixture (`net` below).
const roots = []
function fixture() {
  const root = temp.make('vendor-libgit2-')
  roots.push(root)
  return root
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

function writeTree(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
}

const git = (cwd, ...args) =>
  execFileSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  })
    .toString('utf8')
    .trim()

const upstreamFiles = {
  COPYING: 'libgit2 licence\n',
  'include/git2.h': '#include "git2/version.h"\n',
  'include/git2/version.h': '#define LIBGIT2_VERSION "9.9.9"\n',
  'src/libgit2/index.c': 'int index;\n',
  'src/libgit2/CMakeLists.txt': 'cmake\n',
  'src/libgit2/git2.rc': 'rc\n',
  'src/libgit2/experimental.h.in': 'in\n',
  'src/util/util.c': 'int util;\n',
  'src/util/git2_features.h.in': 'in\n',
  'src/cli/main.c': 'int main;\n',
  'deps/llhttp/llhttp.c': 'int llhttp;\n',
  'deps/xdiff/xpatience.c': 'int xdiff;\n',
  'deps/pcre2/pcre2_compile.c': 'int pcre2;\n',
  'deps/pcre2/pcre2_fuzzsupport.c': 'int fuzz;\n',
  'deps/ntlmclient/ntlm.c': 'int ntlm;\n',
  'deps/zlib/inflate.c': 'libgit2 copy of zlib\n',
  'tests/index.c': 'int test;\n',
}
const vendoredLibgit2 = ['COPYING', 'include/git2.h', 'include/git2/version.h', 'src/libgit2/index.c', 'src/util/util.c', 'deps/llhttp/llhttp.c', 'deps/xdiff/xpatience.c', 'deps/pcre2/pcre2_compile.c']
const zlibFiles = {
  'zlib.h': '#define ZLIB_VERSION "9.9"\n',
  'zconf.h': '/* zconf */\n',
  'inflate.c': 'zlib.net inflate\n',
  'gzlib.c': 'gz\n',
  'compress.c': 'compress\n',
  'uncompr.c': 'uncompr\n',
  LICENSE: 'zlib licence\n',
  Makefile: 'make\n',
  'contrib/minizip/zip.c': 'zip\n',
}
const vendoredZlib = ['zlib.h', 'zconf.h', 'inflate.c', 'LICENSE']
const owned = { 'README.md': 'ours\n', 'include/module.modulemap': 'module Clibgit2 {}\n', 'configured/git2_features.h': '#define GIT_THREADS 1\n' }

/** An upstream git repo archived the way GitHub archives a tag, a zlib tarball, and a Clibgit2 folder with stale files. */
function releaseFixture() {
  const root = fixture()
  const upstream = join(root, 'upstream')
  writeTree(upstream, upstreamFiles)
  git(upstream, 'init', '-q')
  git(upstream, 'add', '-A')
  git(upstream, 'commit', '-q', '-m', 'v9.9.9')
  const commit = git(upstream, 'rev-parse', 'HEAD')
  const tree = git(upstream, 'rev-parse', 'HEAD^{tree}')
  const libgit2Tarball = join(root, 'libgit2.tar.gz')
  git(upstream, 'archive', '--format=tar.gz', '--prefix=libgit2-9.9.9/', '-o', libgit2Tarball, 'HEAD')
  writeTree(join(root, 'zlib-src', 'zlib-9.9'), zlibFiles)
  const zlibTarball = join(root, 'zlib.tar.gz')
  execFileSync(tarBin, ['-czf', zlibTarball, '-C', join(root, 'zlib-src'), 'zlib-9.9'])
  const zlibSha256 = createHash('sha256').update(readFileSync(zlibTarball)).digest('hex')
  const dir = join(root, 'Clibgit2')
  writeTree(dir, { ...owned, 'src/index.c': 'old 1.3.0\n', 'patches/0001.patch': 'a backport\n', 'deps/http-parser/http_parser.c': 'old\n' })
  const api = {
    release: { draft: false, prerelease: false },
    ref: { object: { type: 'commit', sha: commit } },
    commit: { tree: { sha: tree } },
    zlibPage: `<B>zlib</B> source code, version 9.9, tar.gz format (1K,\n    SHA-256 hash <tt>${zlibSha256}</tt>):`,
  }
  const net = {
    json: async (url) => {
      if (url.endsWith('/releases/tags/v9.9.9')) return api.release
      if (url.endsWith('/git/ref/tags/v9.9.9')) return api.ref
      if (url.endsWith(`/git/commits/${commit}`)) return api.commit
      throw new Error(`unexpected ${url}`)
    },
    text: async () => api.zlibPage,
    download: async (url, file) => copyFileSync(url.includes('zlib.net') ? zlibTarball : libgit2Tarball, file),
  }
  return { dir, commit, tree, zlibSha256, api, net }
}

const vendor = ({ dir, net }) => vendorLibgit2({ tag: 'v9.9.9', zlibVersion: '9.9', dir, net })

describe('vendor-libgit2', () => {
  it('replaces the vendored trees with the release subsets, keeps the Poutine files, and pins every file', async () => {
    const release = releaseFixture()
    const pin = await vendor(release)
    const expected = [...vendoredLibgit2, ...vendoredZlib.map((name) => `deps/zlib/${name}`)].sort()
    expect(Object.keys(pin.files)).toEqual(expected)
    for (const rel of Object.keys(owned)) expect(readFileSync(join(release.dir, rel), 'utf8')).toBe(owned[rel])
    for (const stale of ['src/index.c', 'patches', 'deps/http-parser']) expect(existsSync(join(release.dir, stale))).toBe(false)
    expect(readFileSync(join(release.dir, 'deps/zlib/inflate.c'), 'utf8')).toBe('zlib.net inflate\n')
    expect(pin.libgit2).toMatchObject({ tag: 'v9.9.9', commit: release.commit, tree: release.tree })
    expect(pin.zlib).toMatchObject({ version: '9.9', sha256: release.zlibSha256 })
    expect(JSON.parse(readFileSync(join(release.dir, pinName), 'utf8'))).toEqual(pin)
    expect(vendoredLibgit2Problems(release.dir)).toEqual([])
  })

  it.each([
    ['a pre-release', (api) => (api.release.prerelease = true), /is a pre-release/u],
    ['an archive of another commit', (api) => (api.ref.object.sha = 'f'.repeat(40)), /archive commit/u],
    ['a tree that differs from the tag', (api) => (api.commit.tree.sha = 'e'.repeat(40)), /unpacked tree/u],
    ['a zlib tarball that differs from zlib.net', (api) => (api.zlibPage = api.zlibPage.replace(/<tt>[0-9a-f]+/u, `<tt>${'0'.repeat(64)}`)), /zlib\.net publishes/u],
    ['a zlib version zlib.net does not list', (api) => (api.zlibPage = 'nothing'), /does not list zlib 9\.9/u],
  ])('refuses %s and leaves the vendored tree alone', async (_name, tamper, message) => {
    const release = releaseFixture()
    tamper(release.api)
    if (release.api.ref.object.sha !== release.commit) {
      const moved = release.api.ref.object.sha
      const json = release.net.json
      release.net.json = async (url) => (url.endsWith(`/git/commits/${moved}`) ? release.api.commit : json(url))
    }
    await expect(vendor(release)).rejects.toThrow(message)
    expect(readFileSync(join(release.dir, 'patches/0001.patch'), 'utf8')).toBe('a backport\n')
    expect(existsSync(join(release.dir, pinName))).toBe(false)
  })

  it.each([
    ['a local patch', (dir) => writeFileSync(join(dir, 'src/libgit2/index.c'), 'int index; /* backport */\n'), /src\/libgit2\/index\.c: SHA-256 .*no local patches/u],
    ['an added file', (dir) => writeTree(dir, { 'patches/0001.patch': 'x\n' }), /patches\/0001\.patch is not in the pin/u],
    ['a missing file', (dir) => rmSync(join(dir, 'deps/xdiff/xpatience.c')), /deps\/xdiff\/xpatience\.c is missing/u],
    ['another libgit2 version', (dir) => writeFileSync(join(dir, 'include/git2/version.h'), '#define LIBGIT2_VERSION "1.3.0"\n'), /LIBGIT2_VERSION 1\.3\.0, pinned v9\.9\.9/u],
  ])('--check fails on %s', async (_name, plant, message) => {
    const release = releaseFixture()
    await vendor(release)
    plant(release.dir)
    expect(vendoredLibgit2Problems(release.dir).join('\n')).toMatch(message)
  })

  it('reads the published SHA-256 of one zlib version from the zlib.net page', () => {
    const page = '<B>zlib</B> source code, version 1.3.2, tar.gz format (1468K,\n    SHA-256 hash <tt>BB329A0A2CD0274D05519D61C667C062E06990D72E125EE2DFA8DE64F0119D16</tt>):'
    expect(zlibPublishedSha256(page, '1.3.2')).toBe('bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16')
    expect(zlibPublishedSha256(page, '1.3.1')).toBeNull()
  })

  it('selects only the files the SwiftPM target builds', () => {
    expect(Object.keys(upstreamFiles).filter(libgit2Subset)).toEqual(vendoredLibgit2)
    expect(Object.keys(zlibFiles).filter(zlibSubset)).toEqual(vendoredZlib)
  })
})
