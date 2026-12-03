/**
 * THIRD_PARTY_NOTICES (Y9, DL4, DL5): the one owner of what the app says it contains.
 *
 * The notices file is generated, never hand-kept (scripts/generate-third-party-notices.mjs writes
 * public/THIRD_PARTY_NOTICES.txt, which the Mac app and the iOS app both ship and Settings ->
 * Acknowledgements shows). Its content:
 *   - the npm packages the app ships: every package-lock.json entry that is not dev-only and is
 *     installed on this machine (a platform package for another OS is not packed), each with its
 *     LICENSE/NOTICE/COPYING files verbatim (Apache NOTICE text included). scripts/after-pack-notices.mjs
 *     proves against the packed app.asar that no packed package is missing from this set.
 *   - the vendored libgit2 C tree (libgit2, zlib, llhttp, pcre2): the official releases, unmodified,
 *     so each is its upstream release source URL (libgit2-version.json) plus its licence file.
 *   - Swift packages, from the Package.resolved files and the SourcePackages checkouts.
 *   - Pyodide (MPL-2.0, source link), Electron (LICENSE; LICENSES.chromium.html ships beside the app),
 *     the bundled coding-agent tools, and the manual entries for packages with no licence file.
 *   - "Installed on demand": components and models Poutine can download, with their upstream licence
 *     name, not their text.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const APP_LICENSE = 'Apache-2.0'
const licenseFileName = /^(licen[sc]e|notice|copying)/iu
const gitCoreSources = 'swift/PoutineGitCore/Sources/Clibgit2'

/** Packages that carry no licence file; the entry is written here (DL4: format@0.2.2 is MIT per its README). */
export const manualNpmEntries = {
  format: { license: 'MIT', note: 'format@0.2.2 ships no licence file; its README declares MIT.', source: 'https://github.com/samsonjs/format' },
}

/** Tools bundled inside a package whose own licence file names only the package. */
export const bundledTools = [
  { name: 'ripgrep (bundled by the Codex CLI)', license: 'MIT or Unlicense', source: 'https://github.com/BurntSushi/ripgrep', note: 'Dual licensed; the Unlicense and MIT texts are in the ripgrep source.' },
  { name: 'Claude Code CLI (bundled with @anthropic-ai/claude-agent-sdk)', license: 'SEE LICENSE IN README.md', source: 'https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk', note: 'The claude binary ships inside the SDK package. Recheck Anthropic\'s redistribution terms before sharing a build.' },
  { name: 'Codex CLI (bundled with @openai/codex-sdk)', license: 'Apache-2.0', source: 'https://github.com/openai/codex', note: 'The codex binary ships inside the platform package. Recheck OpenAI\'s redistribution terms before sharing a build.' },
  { name: 'GitHub Copilot CLI (bundled by @github/copilot-sdk)', license: 'GitHub Copilot CLI License', source: 'https://github.com/github/copilot-cli', note: 'The copilot-runtime binary ships inside the SDK package. Recheck GitHub\'s redistribution terms before sharing a build.' },
]

/**
 * Upstream licence name of everything Poutine downloads or uses on demand, by component id (the
 * CMP registry, electron/components/componentRegistry.ts). A registry entry with no row fails
 * scripts/lib/thirdPartyNotices.test.mjs, so a new component names its licence in this table.
 */
export const onDemandLicenses = {
  'python-runtime': 'PSF-2.0 (CPython) and the licences of the wheels it installs',
  'ollama-models': 'per model, see the model list below',
  'mlx-lm': 'MIT',
  'mlx-whisper': 'MIT',
  'mlx-audio': 'MIT',
  'hf-mlx-community-qwen3-5-2b-4bit': 'Apache-2.0',
  'hf-mlx-community-qwen3-5-4b-4bit': 'Apache-2.0',
  'hf-mlx-community-qwen3-5-0-8b-4bit': 'Apache-2.0',
  'hf-mlx-community-qwen3-4b-4bit': 'Apache-2.0',
  'hf-mlx-community-gemma-4-e2b-it-4bit': 'Gemma Terms of Use',
  'hf-mlx-community-gemma-4-e4b-it-4bit': 'Gemma Terms of Use',
  'hf-mlx-community-gemma-3n-e4b-it-lm-4bit': 'Gemma Terms of Use',
  'hf-mlx-community-gemma-3-1b-it-qat-4bit': 'Gemma Terms of Use',
  'hf-mlx-community-llama-3-2-3b-instruct-4bit': 'Llama 3.2 Community License',
  'hf-mlx-community-whisper-large-v3-turbo': 'MIT',
  'hf-mlx-community-distil-whisper-large-v3': 'MIT',
  'hf-mediform-canary-1b-v2-mlx-q8': 'CC-BY-4.0 (attribution: NVIDIA, Canary 1B v2)',
  'hf-ibm-granite-granite-speech-4-1-2b-plus': 'Apache-2.0',
  'ggml-base-en': 'MIT (whisper.cpp ggml weights of OpenAI Whisper)',
  'ggml-distil-large-v3': 'MIT',
  'ollama-app': 'MIT (installed by the user)',
  docker: 'Apache-2.0 (installed by the user)',
  ffmpeg: 'LGPL-2.1-or-later or GPL-2.0-or-later, by build (installed by the user)',
  'whisper-cpp': 'MIT (installed by the user)',
  git: 'GPL-2.0-only (installed by the user)',
}
/** Registry entries that ship in the app or in macOS and so are not "installed on demand". */
export const notOnDemandKinds = new Set(['system', 'builtin'])

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function noticeFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => licenseFileName.test(name) && statSync(join(dir, name)).isFile())
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8').trim() }))
}

/** Every non-dev lockfile package installed under `root`, name-sorted. */
export function shippedNpmPackages(root) {
  const lock = readJson(join(root, 'package-lock.json'))
  const packages = []
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path || entry.dev || entry.link || !existsSync(join(root, path, 'package.json'))) continue
    const manifest = readJson(join(root, path, 'package.json'))
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    const repository = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url ?? ''
    packages.push({
      name,
      path,
      version: entry.version ?? manifest.version ?? '',
      license: manualNpmEntries[name]?.license ?? (typeof manifest.license === 'string' ? manifest.license : entry.license ?? 'UNKNOWN'),
      repository: manualNpmEntries[name]?.source ?? repository.replace(/^git\+/u, ''),
      note: manualNpmEntries[name]?.note ?? '',
      files: noticeFiles(join(root, path)),
    })
  }
  return packages.sort((a, b) => a.path.localeCompare(b.path))
}

/** The vendored C tree: file lists come from libgit2-version.json, so a new vendored dependency is one pin edit. */
export function vendoredNativeComponents(root) {
  const base = join(root, gitCoreSources)
  if (!existsSync(join(base, 'libgit2-version.json'))) return []
  const pin = readJson(join(base, 'libgit2-version.json'))
  const entry = (name, version, license, source, licenseFiles, note = '') => ({
    name, version, license, source, note, files: licenseFiles.flatMap((file) => noticeFiles(join(base, file.dir)).filter((f) => f.name === file.name)),
  })
  return [
    entry('libgit2', pin.libgit2.tag, 'GPL-2.0-only with the libgit2 linking exception (plus the licences of its bundled code in the same file)', pin.libgit2.url, [{ dir: '.', name: 'COPYING' }], 'Official release, unmodified. xdiff is under this licence.'),
    entry('zlib', pin.zlib.version, 'Zlib', pin.zlib.url, [{ dir: 'deps/zlib', name: 'LICENSE' }], 'Official release, unmodified.'),
    entry('llhttp', 'bundled in libgit2', 'MIT', 'https://github.com/nodejs/llhttp', [{ dir: 'deps/llhttp', name: 'LICENSE-MIT' }]),
    entry('PCRE2', 'bundled in libgit2 (Windows build only)', 'BSD-3-Clause with the PCRE2 exemption', 'https://github.com/PCRE2Project/pcre2', [{ dir: 'deps/pcre2', name: 'LICENCE.md' }]),
  ]
}

/** Swift packages pinned by any Package.resolved under ios/, mac/ and swift/, with licence texts from SwiftPM checkouts. */
export function swiftPackages(root) {
  const resolved = []
  const walk = (dir, depth) => {
    if (depth > 6 || !existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.build', 'DerivedData', 'checkouts'].includes(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path, depth + 1)
      else if (entry.name === 'Package.resolved') resolved.push(path)
    }
  }
  for (const top of ['ios', 'mac', 'swift']) walk(join(root, top), 0)
  const checkoutRoots = []
  const findCheckouts = (dir, depth) => {
    if (depth > 7 || !existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules') continue
      const path = join(dir, entry.name)
      if (entry.name === 'checkouts') checkoutRoots.push(path)
      else findCheckouts(path, depth + 1)
    }
  }
  for (const top of ['ios', 'mac', 'swift']) findCheckouts(join(root, top), 0)
  const byIdentity = new Map()
  for (const file of resolved) {
    const body = readJson(file)
    for (const pin of body.pins ?? []) {
      const identity = pin.identity
      const version = pin.state?.version ?? pin.state?.revision?.slice(0, 12) ?? ''
      const known = byIdentity.get(identity)
      if (!known || known.version.localeCompare(version, undefined, { numeric: true }) < 0) {
        byIdentity.set(identity, { name: identity, version, license: 'see licence text', source: pin.location, files: [] })
      }
    }
  }
  for (const entry of byIdentity.values()) {
    for (const checkout of checkoutRoots) {
      // SwiftPM names a checkout after its repository (`EventSource`), an identity is lower case:
      // one folder on a Mac's disk, two on Linux's.
      const folder = readdirSync(checkout).find((name) => name.toLowerCase() === entry.name.toLowerCase())
      if (!folder) continue
      const files = noticeFiles(join(checkout, folder))
      if (files.length) { entry.files = files; break }
    }
  }
  return [...byIdentity.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function pyodideEntry(root) {
  const pin = readJson(join(root, 'scripts/learn-vendor-pyodide.sha256.json'))
  return { name: 'Pyodide', version: pin.version, license: 'MPL-2.0', source: 'https://github.com/pyodide/pyodide', files: [], note: `Mozilla Public License 2.0, https://www.mozilla.org/MPL/2.0/. The source of v${pin.version} is the release tag at the link; Poutine ships the unmodified release files, each verified against scripts/learn-vendor-pyodide.sha256.json.` }
}

function electronEntry(root) {
  const dir = join(root, 'node_modules/electron')
  const version = existsSync(join(dir, 'package.json')) ? readJson(join(dir, 'package.json')).version : ''
  return { name: 'Electron', version, license: 'MIT', source: 'https://github.com/electron/electron', files: noticeFiles(dir).filter((f) => /^licen/iu.test(f.name)), note: 'The licences of Chromium and the code inside it are in LICENSES.chromium.html, shipped next to the app (Contents/Resources).' }
}

/** Swift packages the notices name with no licence text: their SwiftPM checkout is missing (run `swift package resolve`). */
export function swiftPackagesWithoutText(root) {
  return swiftPackages(root).filter((entry) => !entry.files.length).map((entry) => entry.name)
}

/**
 * The release-notices path: the Swift package directories (a Package.swift next to a Package.resolved) whose
 * `swift package resolve` fetches the SwiftPM checkouts the licence texts come from. Empty when every pin has text.
 */
export function swiftResolveDirs(root) {
  const dirs = []
  if (!swiftPackagesWithoutText(root).length) return dirs
  const walk = (dir, depth) => {
    if (depth > 6 || !existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.build', 'DerivedData', 'checkouts'].includes(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path, depth + 1)
      else if (entry.name === 'Package.resolved' && existsSync(join(dir, 'Package.swift'))) dirs.push(dir)
    }
  }
  for (const top of ['ios', 'mac', 'swift']) walk(join(root, top), 0)
  return dirs
}

/** The whole model the file is rendered from. `onDemand` rows are { label, license, kind } from the CMP registry and the model catalog. */
export function noticeModel(root, onDemand = []) {
  return {
    npm: shippedNpmPackages(root),
    native: vendoredNativeComponents(root),
    swift: swiftPackages(root),
    extra: [pyodideEntry(root), electronEntry(root)],
    onDemand,
  }
}

const rule = '='.repeat(78)

/** One text per distinct licence body, each listing every package that uses it. */
function renderGrouped(entries, lines) {
  const texts = new Map()
  const textless = []
  for (const entry of entries) {
    const label = `${entry.name}${entry.version ? ` ${entry.version}` : ''}`
    lines.push(`- ${label} (${entry.license})${entry.source || entry.repository ? ` ${entry.source ?? entry.repository}` : ''}`)
    if (entry.note) lines.push(`    ${entry.note}`)
    if (!entry.files.length) textless.push(entry)
    for (const file of entry.files) {
      const key = createHash('sha256').update(file.text).digest('hex')
      const known = texts.get(key) ?? { text: file.text, labels: [] }
      known.labels.push(label)
      texts.set(key, known)
    }
  }
  if (textless.length) {
    lines.push('', `No licence text file in the package or checkout for: ${textless.map((e) => e.name).join(', ')}. Each is under the licence named above; copyright is the author's, see the source link.`)
  }
  for (const { text, labels } of [...texts.values()].sort((a, b) => a.labels[0].localeCompare(b.labels[0]))) {
    lines.push('', '-'.repeat(78), `Applies to: ${labels.join(', ')}`, '-'.repeat(78), text)
  }
}

export function renderNotices(model, appName = 'Poutine') {
  const lines = [`${appName} third-party notices`, '', `${appName} itself is ${APP_LICENSE}. It includes the software below. This file is generated by scripts/generate-third-party-notices.mjs from the packed app's contents.`]
  const section = (title, entries) => {
    lines.push('', rule, title, rule, '')
    renderGrouped(entries, lines)
  }
  section('Packages in the app (npm)', [...model.npm, ...bundledTools.map((tool) => ({ ...tool, version: '', files: [] }))])
  section('Code vendored in the app (libgit2 and its bundled code)', model.native)
  section('Pyodide and Electron', model.extra)
  section('Swift packages', model.swift)
  lines.push('', rule, 'Installed on demand (upstream licence names; the texts come with each download)', rule, '')
  for (const row of model.onDemand) lines.push(`- ${row.label}: ${row.license}`)
  return `${lines.join('\n')}\n`
}

/** The on-demand rows: every downloadable/user-installed registry entry and every catalog model. */
export function onDemandRows(registry, catalogModels) {
  const rows = registry
    .filter((entry) => !notOnDemandKinds.has(entry.kind))
    .map((entry) => ({ label: entry.label, license: onDemandLicenses[entry.id] ?? 'UNKNOWN' }))
  for (const model of catalogModels) rows.push({ label: `${model.label} (model)`, license: model.licence })
  return rows
}

/**
 * Problems for the third-party-notices concern (scripts/check-concern-owners.mjs): the rendered notices name
 * every shipped npm package and every vendored licence file, the app declares its licence, and every
 * build-time fetch is pinned and hashed. Skips a root whose package.json has no electron-builder `build` section (a fixture tree).
 */
export function thirdPartyNoticeProblems(root) {
  if (!existsSync(join(root, 'package.json'))) return []
  const pkg = readJson(join(root, 'package.json'))
  if (!pkg.build) return []
  const problems = []
  if (pkg.license !== APP_LICENSE) problems.push(`third-party-notices: package.json "license" must be "${APP_LICENSE}" (DL5)`)
  const rendered = renderNotices(noticeModel(root))
  for (const entry of shippedNpmPackages(root)) {
    if (!rendered.includes(`- ${entry.name} ${entry.version} (`)) problems.push(`third-party-notices: ${entry.path} is not in the notices`)
    if (!entry.files.length && !manualNpmEntries[entry.name] && !entry.license.startsWith('SEE LICENSE') && !/^(MIT|ISC|BSD|Apache|Unlicense|0BSD|BlueOak|Python)/u.test(entry.license)) {
      problems.push(`third-party-notices: ${entry.path} (${entry.license}) has no licence file and no manual entry`)
    }
  }
  const vendored = existsSync(join(root, gitCoreSources, 'libgit2-version.json'))
  if (vendored) {
    const natives = vendoredNativeComponents(root)
    for (const native of natives) if (!native.files.length) problems.push(`third-party-notices: vendored ${native.name} has no licence file in the notices`)
    const depsDir = join(root, gitCoreSources, 'deps')
    for (const dep of readdirSync(depsDir)) {
      if (dep !== 'xdiff' && !natives.some((n) => n.name.toLowerCase() === dep)) problems.push(`third-party-notices: ${gitCoreSources}/deps/${dep} is vendored but not in vendoredNativeComponents`)
    }
  }
  // A tree with no SwiftPM checkout at all (a fresh export) is not judged here; the release path (generate-third-party-notices.mjs) resolves them and is strict.
  const resolved = swiftPackages(root).some((entry) => entry.files.length)
  for (const name of resolved ? swiftPackagesWithoutText(root) : []) problems.push(`third-party-notices: Swift package ${name} has no licence text (no SwiftPM checkout; run swift package resolve in its package)`)
  const pyodidePin = join(root, 'scripts/learn-vendor-pyodide.sha256.json')
  if (existsSync(pyodidePin)) {
    const pin = readJson(pyodidePin)
    if (!pin.version || !Object.keys(pin.files ?? {}).length) problems.push('third-party-notices: the Pyodide pin has no version or file hashes')
    for (const [file, hash] of Object.entries(pin.files ?? {})) if (!/^[0-9a-f]{64}$/u.test(hash)) problems.push(`third-party-notices: Pyodide ${file} is not pinned by a sha256`)
  }
  return problems
}
