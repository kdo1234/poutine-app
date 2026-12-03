#!/usr/bin/env node
/**
 * The vendored libgit2 and zlib of PoutineGitCore (swift/PoutineGitCore/Sources/Clibgit2, SEC-6).
 * Both are official releases: no backports. Two Linux build edits are pinned with the
 * files (src/util/fs_path.c, src/util/hash/rfc6234/sha.h). Re-apply them after a vendor run.
 *
 *   node scripts/vendor-libgit2.mjs --libgit2 <tag> --zlib <version> [--keep <dir>]
 *       (npm run libgit2:vendor) downloads the libgit2 release tarball from GitHub and the zlib
 *       tarball from zlib.net, verifies both, and replaces the vendored trees. It is the one
 *       command of an upgrade, and the only part of this script that reads the network: no gate
 *       or check runs it.
 *   node scripts/vendor-libgit2.mjs --check
 *       (npm run libgit2:check, part of generated:check) fails when a vendored file differs from
 *       the pin (`libgit2-version.json`), when a file is missing or was added, or when
 *       version.h / zlib.h name another version than the pin. It reads no network.
 *
 * Verification. libgit2 publishes neither a hash nor a signature for its release tarballs (the
 * GitHub release has no assets and the tag is not signed), so the tarball is checked against the
 * git objects GitHub serves for the tag: the commit id the archive carries in its pax header
 * (`git get-tar-commit-id`) must be the tag's commit, and the git tree hash of the unpacked
 * archive must be that commit's tree. The release must not be a draft or a pre-release. zlib is
 * checked against the SHA-256 zlib.net's front page publishes for the tarball.
 *
 * Only the files the SwiftPM target builds are copied (`libgit2Subset`, `zlibSubset`); the
 * Poutine-owned files (`poutineOwned`: README.md, the pin, include/module.modulemap and
 * configured/) are kept.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { shBin, tarBin } from './lib/systemBins.mjs'
import { gitBin } from './lib/gitBin.mjs'
import { hostPlatform } from '../electron/platform/host.ts'
import { writeIfChanged } from './lib/writeIfChanged.mjs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const clibgit2Dir = path.join(repoRoot, 'swift/PoutineGitCore/Sources/Clibgit2')
export const pinName = 'libgit2-version.json'
const zlibDir = 'deps/zlib'

/** Files under Clibgit2 that Poutine writes by hand; a vendoring run keeps them. */
export function poutineOwned(relPath) {
  return relPath === 'README.md' || relPath === pinName || relPath === 'include/module.modulemap' || relPath.startsWith('configured/')
}

const buildFile = (name) => name === 'CMakeLists.txt' || name.endsWith('.in')

/**
 * The libgit2 archive paths the target builds or ships: the licence, the public headers, the
 * library and util sources, and the bundled llhttp, xdiff and PCRE2 (Windows regex). Left out:
 * the CLI, tests, docs, CMake files, the Windows resource script, ntlmclient (no NTLM),
 * chromium-zlib (zlib comes from zlib.net) and PCRE2's fuzzing harness.
 */
export function libgit2Subset(relPath) {
  if (relPath === 'COPYING') return true
  const name = path.posix.basename(relPath)
  if (buildFile(name)) return false
  if (relPath.startsWith('include/')) return true
  if (relPath.startsWith('src/libgit2/')) return name !== 'git2.rc'
  if (relPath.startsWith('src/util/')) return true
  if (relPath.startsWith('deps/llhttp/') || relPath.startsWith('deps/xdiff/')) return true
  if (relPath.startsWith('deps/pcre2/')) return name !== 'pcre2_fuzzsupport.c'
  return false
}

/** The zlib archive paths libgit2 builds (its own deps/zlib set): no gz*.c, compress.c or uncompr.c. */
export function zlibSubset(relPath) {
  if (relPath === 'LICENSE') return true
  if (relPath.includes('/')) return false
  if (!/\.[ch]$/u.test(relPath)) return false
  return !/^gz.*\.c$/u.test(relPath) && relPath !== 'compress.c' && relPath !== 'uncompr.c'
}

/** The script's one write path: the copied sources, the pin, downloads and the scratch repo's attributes. */
function writeOutput(file, data) {
  writeIfChanged(file, data)
}

/** The script's one delete path: a replaced vendored file or its own scratch folders. */
function removePath(target) {
  fs.rmSync(target, { recursive: true, force: true })
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Every file under `dir`, as sorted POSIX paths relative to it. */
function listFiles(dir, prefix = '') {
  const out = []
  for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listFiles(dir, rel))
    else out.push(rel)
  }
  return out.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

function tool(command, args, options = {}) {
  return execFileSync(command, args, { maxBuffer: 64 * 1024 * 1024, ...options }).toString('utf8').trim()
}

/** The one folder a release tarball unpacks into, under a fresh directory. */
function unpack(tarball, into) {
  ensureDir(into)
  tool(tarBin, ['-xzf', tarball, '-C', into])
  const top = fs.readdirSync(into)
  if (top.length !== 1) throw new Error(`${tarball}: expected one top-level folder, found ${top.join(', ')}`)
  return path.join(into, top[0])
}

/** The commit id a `git archive` tarball (GitHub's release archives) records in its pax header. */
export function tarCommitId(tarball) {
  const env = { ...process.env }
  if (hostPlatform() === 'win32') {
    env.PATH = `${path.dirname(shBin)}${path.delimiter}${env.PATH ?? ''}`
  }
  return tool(shBin, ['-c', 'gzip -dc "$1" | git get-tar-commit-id', 'sh', tarball], { env })
}

/**
 * The git tree hash of `dir`'s files, byte for byte (no end-of-line or filter conversion),
 * computed in a throwaway bare repository with no user or system config.
 */
export function gitTreeHash(dir) {
  const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-libgit2-tree-'))
  try {
    const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...inherited } = process.env
    const base = { ...inherited, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
    tool(gitBin, ['init', '-q', '--bare', gitDir], { env: base })
    const env = { ...base, GIT_DIR: gitDir, GIT_WORK_TREE: dir }
    writeOutput(path.join(gitDir, 'info/attributes'), '* -text -filter -ident\n')
    const config = ['-c', 'core.bare=false', '-c', 'core.autocrlf=false', '-c', 'core.filemode=true', '-c', 'core.symlinks=true']
    tool(gitBin, [...config, 'add', '-A', '-f', '.'], { env, cwd: dir })
    return tool(gitBin, ['write-tree'], { env, cwd: dir })
  } finally {
    removePath(gitDir)
  }
}

/** The SHA-256 zlib.net's front page publishes for `zlib-<version>.tar.gz`, or null. */
export function zlibPublishedSha256(html, version) {
  const escaped = version.replace(/\./gu, '\\.')
  const match = new RegExp(`version ${escaped}, tar\\.gz format[^<]*SHA-256 hash <tt>([0-9a-f]{64})</tt>`, 'iu').exec(html)
  return match ? match[1].toLowerCase() : null
}

function headerDefine(file, name) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  return new RegExp(`^#define ${name}\\s+"([^"]+)"`, 'mu').exec(text)?.[1] ?? null
}

/**
 * Checks an unpacked libgit2 archive against the tag's commit and tree and its version.h, and
 * an unpacked zlib against its version; throws on any mismatch.
 */
export function verifySources({ libgit2Tarball, libgit2Root, tag, commit, tree, zlibTarball, zlibRoot, zlibVersion, zlibSha256 }) {
  const archiveCommit = tarCommitId(libgit2Tarball)
  if (archiveCommit !== commit) throw new Error(`${libgit2Tarball}: archive commit ${archiveCommit || '(none)'}, tag ${tag} is ${commit}`)
  const archiveTree = gitTreeHash(libgit2Root)
  if (archiveTree !== tree) throw new Error(`${libgit2Tarball}: unpacked tree ${archiveTree}, commit ${commit} has tree ${tree}`)
  const version = headerDefine(path.join(libgit2Root, 'include/git2/version.h'), 'LIBGIT2_VERSION')
  if (`v${version}` !== tag) throw new Error(`${libgit2Tarball}: version.h says ${version}, tag is ${tag}`)
  const zlibActual = sha256(fs.readFileSync(zlibTarball))
  if (zlibActual !== zlibSha256) throw new Error(`${zlibTarball}: SHA-256 ${zlibActual}, zlib.net publishes ${zlibSha256}`)
  const zlibHeader = headerDefine(path.join(zlibRoot, 'zlib.h'), 'ZLIB_VERSION')
  if (zlibHeader !== zlibVersion) throw new Error(`${zlibTarball}: zlib.h says ${zlibHeader}, expected ${zlibVersion}`)
}

/**
 * Replaces the vendored trees in `dir` with the subsets of the unpacked archives and writes the
 * pin (versions, sources, and every vendored file's SHA-256). Poutine-owned files stay.
 */
export function installSources({ dir = clibgit2Dir, libgit2Root, zlibRoot, libgit2: libgit2Pin, zlib: zlibPin }) {
  const copies = [
    ...listFiles(libgit2Root).filter(libgit2Subset).map((rel) => [path.join(libgit2Root, rel), rel]),
    ...listFiles(zlibRoot).filter(zlibSubset).map((rel) => [path.join(zlibRoot, rel), `${zlibDir}/${rel}`]),
  ]
  if (fs.existsSync(dir)) {
    for (const rel of listFiles(dir)) if (!poutineOwned(rel)) removePath(path.join(dir, rel))
    removeEmptyDirs(dir)
  }
  const files = {}
  for (const [from, rel] of copies) {
    const to = path.join(dir, rel)
    const bytes = fs.readFileSync(from)
    writeOutput(to, bytes)
    files[rel] = sha256(bytes)
  }
  const pin = {
    $comment:
      'The pin of the vendored libgit2 and zlib (README.md here): official releases, no backports. Two Linux build edits are pinned with the files: src/util/fs_path.c initializes the iconv converter, and src/util/hash/rfc6234/sha.h prefixes the SHA enumerators so they do not collide with OpenSSL. Written by scripts/vendor-libgit2.mjs; npm run libgit2:check compares every file with it. Re-apply those two edits after a vendor run, then put their new hashes here.',
    libgit2: libgit2Pin,
    zlib: zlibPin,
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))),
  }
  writeOutput(path.join(dir, pinName), `${JSON.stringify(pin, null, 2)}\n`)
  return pin
}

function removeEmptyDirs(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const child = path.join(dir, entry.name)
    removeEmptyDirs(child)
    if (fs.readdirSync(child).length === 0) fs.rmdirSync(child)
  }
}

/** What differs between the vendored tree in `dir` and its pin; empty when they match. */
export function vendoredLibgit2Problems(dir = clibgit2Dir) {
  const pinPath = path.join(dir, pinName)
  if (!fs.existsSync(pinPath)) return [`${pinName} is missing`]
  const pin = JSON.parse(fs.readFileSync(pinPath, 'utf8'))
  const problems = []
  const present = new Set(listFiles(dir).filter((rel) => !poutineOwned(rel)))
  for (const [rel, expected] of Object.entries(pin.files)) {
    if (!present.delete(rel)) {
      problems.push(`${rel} is missing`)
      continue
    }
    const actual = sha256(fs.readFileSync(path.join(dir, rel)))
    if (actual !== expected) problems.push(`${rel}: SHA-256 ${actual}, pinned ${expected} (no local patches: upgrade with npm run libgit2:vendor)`)
  }
  for (const rel of present) problems.push(`${rel} is not in the pin (vendored trees hold only upstream files)`)
  const libgit2Version = headerDefine(path.join(dir, 'include/git2/version.h'), 'LIBGIT2_VERSION')
  if (`v${libgit2Version}` !== pin.libgit2.tag) problems.push(`include/git2/version.h LIBGIT2_VERSION ${libgit2Version}, pinned ${pin.libgit2.tag}`)
  const zlibVersion = headerDefine(path.join(dir, zlibDir, 'zlib.h'), 'ZLIB_VERSION')
  if (zlibVersion !== pin.zlib.version) problems.push(`${zlibDir}/zlib.h ZLIB_VERSION ${zlibVersion}, pinned ${pin.zlib.version}`)
  return problems
}

async function fetchOk(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'poutine-vendor-libgit2', accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response
}

/** The network side, injectable so the test runs offline. */
export const network = {
  json: async (url) => (await fetchOk(url)).json(),
  text: async (url) => (await fetchOk(url)).text(),
  download: async (url, file) => writeOutput(file, Buffer.from(await (await fetchOk(url)).arrayBuffer())),
}

const githubApi = 'https://api.github.com/repos/libgit2/libgit2'

/** The tag's commit and tree, refusing a draft or pre-release. */
async function libgit2Release(tag, net) {
  const release = await net.json(`${githubApi}/releases/tags/${tag}`)
  if (release.draft || release.prerelease) throw new Error(`libgit2 ${tag} is a ${release.draft ? 'draft' : 'pre-release'}`)
  let object = (await net.json(`${githubApi}/git/ref/tags/${tag}`)).object
  if (object.type === 'tag') object = (await net.json(`${githubApi}/git/tags/${object.sha}`)).object
  if (object.type !== 'commit') throw new Error(`libgit2 ${tag} points at a ${object.type}`)
  const commit = await net.json(`${githubApi}/git/commits/${object.sha}`)
  return { commit: object.sha, tree: commit.tree.sha }
}

/** Downloads, verifies and installs; nothing in `dir` changes when a check fails. */
export async function vendorLibgit2({ tag, zlibVersion, dir = clibgit2Dir, keep, net = network }) {
  const work = keep ?? fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-libgit2-'))
  ensureDir(work)
  try {
    const libgit2Url = `https://github.com/libgit2/libgit2/archive/refs/tags/${tag}.tar.gz`
    const zlibUrl = `https://zlib.net/zlib-${zlibVersion}.tar.gz`
    const libgit2Tarball = path.join(work, `libgit2-${tag}.tar.gz`)
    const zlibTarball = path.join(work, `zlib-${zlibVersion}.tar.gz`)
    const { commit, tree } = await libgit2Release(tag, net)
    const zlibSha256 = zlibPublishedSha256(await net.text('https://zlib.net/'), zlibVersion)
    if (!zlibSha256) throw new Error(`zlib.net does not list zlib ${zlibVersion} with a SHA-256 (only the current release is listed)`)
    await net.download(libgit2Url, libgit2Tarball)
    await net.download(zlibUrl, zlibTarball)
    const unpacked = fs.mkdtempSync(path.join(work, 'unpacked-'))
    const libgit2Root = unpack(libgit2Tarball, path.join(unpacked, 'libgit2'))
    const zlibRoot = unpack(zlibTarball, path.join(unpacked, 'zlib'))
    verifySources({ libgit2Tarball, libgit2Root, tag, commit, tree, zlibTarball, zlibRoot, zlibVersion, zlibSha256 })
    const archiveSha256 = sha256(fs.readFileSync(libgit2Tarball))
    return installSources({
      dir,
      libgit2Root,
      zlibRoot,
      libgit2: { tag, url: libgit2Url, commit, tree, archiveSha256, verified: 'archive commit id and unpacked git tree match the tag (libgit2 publishes no hash or signature)' },
      zlib: { version: zlibVersion, url: zlibUrl, sha256: zlibSha256, verified: 'SHA-256 published on https://zlib.net/' },
    })
  } finally {
    if (!keep) removePath(work)
  }
}

if (import.meta.main) {
  const option = (flag) => {
    const index = process.argv.indexOf(flag)
    return index > 0 ? process.argv[index + 1] : undefined
  }
  if (process.argv.includes('--check')) {
    const problems = vendoredLibgit2Problems()
    if (problems.length > 0) {
      console.error(`Vendored libgit2 (swift/PoutineGitCore/Sources/Clibgit2):\n${problems.map((p) => `  - ${p}`).join('\n')}`)
      process.exit(1)
    }
    console.log('Vendored libgit2 and zlib match their pin.')
  } else {
    const [tag, zlibVersion, keep] = ['--libgit2', '--zlib', '--keep'].map(option)
    if (!tag || !zlibVersion) {
      console.error('usage: node scripts/vendor-libgit2.mjs --libgit2 <tag, e.g. v1.9.7> --zlib <version, e.g. 1.3.2> [--keep <download dir>]\n       node scripts/vendor-libgit2.mjs --check')
      process.exit(64)
    }
    try {
      const pin = await vendorLibgit2({ tag, zlibVersion, keep })
      console.log(`Vendored libgit2 ${pin.libgit2.tag} (${pin.libgit2.commit}) and zlib ${pin.zlib.version}: ${Object.keys(pin.files).length} files.`)
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exit(1)
    }
  }
}
