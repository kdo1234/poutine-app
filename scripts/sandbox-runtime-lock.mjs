#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Regenerates the component locks: the only definition of WHAT the component
// owner (electron/components/) installs (COMPONENTS SPEC CMP1 step 2).
//
//   node scripts/sandbox-runtime-lock.mjs [--component <id> | --all] [--python 3.13.15 --release 20260924]
//     One Python component per lock: the pinned standalone CPython build plus every
//     wheel (URL + sha256) of its requirements file, for the Macs it supports.
//   node scripts/sandbox-runtime-lock.mjs --weights
//     components/locks/huggingface-weights.lock.json: each Hugging Face weight set of
//     the MLX / speech catalog at a 40-hex revision, every file with its sha256.
//   node scripts/sandbox-runtime-lock.mjs --ollama
//     Per Ollama tag in src/config/onDeviceModelCatalog.json, from the reviewed choice in
//     components/locks/ollama-huggingface.in.json: `huggingFace`, the GGUF file(s) at Ollama's
//     quantisation on the chosen Hugging Face repo at a revision (sha256 + size per file) and
//     the template, parameters, licence, renderer and parser of Ollama's own tag.
//   node scripts/sandbox-runtime-lock.mjs --ollama-digests   (only the pinned manifest digests)
//   node scripts/sandbox-runtime-lock.mjs --ollama-check   (npm run ollama:pins:check)
//     Reads every tag's manifest from Ollama's registry again and reports each tag whose
//     template, parameters, licence, renderer, parser or quantisation no longer match the
//     catalog: "Ollama has updated <tag>; this app's pinned version no longer matches".
//
// Dev-time only: it uses `uv pip compile` to resolve each wheel set, then reads
// each wheel's URL + sha256 from PyPI and the CPython build's sha256 from the
// python-build-standalone GitHub release. The app itself never needs uv,
// pip-from-the-network, Homebrew or a shell PATH.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Every Python component: its top-level pins, its lock and the Macs it runs on (MLX:
 * Apple silicon only). `macos` is the oldest macOS its wheels must run on (the MLX
 * wheels are built per macOS release); without it any wheel up to macOS 26 is taken.
 */
const pythonComponents = {
  'python-runtime': {
    requirements: 'sandbox/runtime-requirements.in',
    lock: 'sandbox/runtime-lock.json',
    arches: ['arm64', 'x64'],
    verifyImports: ['pydantic_ai', 'numpy', 'pandas', 'matplotlib', 'dateutil'],
  },
  'python-runtime-linux': {
    requirements: 'sandbox/runtime-requirements.in',
    lock: 'electron/platform/linux/cpython-aarch64.lock.json',
    arches: ['arm64', 'x64'],
    linux: true,
    // Linux installs the versions the Mac lock names, so both run the same code.
    sameVersionsAs: 'sandbox/runtime-lock.json',
    verifyImports: ['pydantic_ai', 'numpy', 'pandas', 'matplotlib', 'dateutil'],
  },
  // Windows keeps one lock per arch (electron/platform/win32/components.ts selects it).
  'python-runtime-windows': {
    requirements: 'sandbox/runtime-requirements.in',
    lock: 'electron/platform/win32/cpython-x64.lock.json',
    arches: ['x64'],
    windows: true,
    sameVersionsAs: 'sandbox/runtime-lock.json',
    verifyImports: ['pydantic_ai', 'numpy', 'pandas', 'matplotlib', 'dateutil'],
  },
  'python-runtime-windows-arm64': {
    requirements: 'sandbox/runtime-requirements.in',
    lock: 'electron/platform/win32/cpython-arm64.lock.json',
    arches: ['arm64'],
    windows: true,
    sameVersionsAs: 'sandbox/runtime-lock.json',
    verifyImports: ['pydantic_ai', 'numpy', 'pandas', 'matplotlib', 'dateutil'],
  },
  'mlx-lm': { requirements: 'components/locks/mlx-lm.requirements.in', lock: 'components/locks/mlx-lm.lock.json', arches: ['arm64'], macos: '14.0', verifyImports: ['mlx_lm', 'mlx_lm.server'] },
  'mlx-whisper': { requirements: 'components/locks/mlx-whisper.requirements.in', lock: 'components/locks/mlx-whisper.lock.json', arches: ['arm64'], macos: '14.0', verifyImports: ['mlx_whisper'] },
  'mlx-audio': { requirements: 'components/locks/mlx-audio.requirements.in', lock: 'components/locks/mlx-audio.lock.json', arches: ['arm64'], macos: '14.0', verifyImports: ['mlx_audio.stt'] },
}

const weightsInputPath = join(root, 'components/locks/huggingface-weights.in.json')
const weightsLockPath = join(root, 'components/locks/huggingface-weights.lock.json')
const ollamaInputPath = join(root, 'components/locks/ollama-huggingface.in.json')
const catalogPath = join(root, 'src/config/onDeviceModelCatalog.json')

const arches = {
  arm64: { uvPlatform: 'aarch64-apple-darwin', pbs: 'aarch64-apple-darwin', wheelArch: 'arm64' },
  x64: { uvPlatform: 'x86_64-apple-darwin', pbs: 'x86_64-apple-darwin', wheelArch: 'x86_64' },
}

// The Linux Python agent: the same pinned requirements, glibc wheels (manylinux up to `glibc`).
const linuxArches = {
  arm64: { uvPlatform: 'aarch64-manylinux_2_28', pbs: 'aarch64-unknown-linux-gnu', wheelArch: 'aarch64' },
  x64: { uvPlatform: 'x86_64-manylinux_2_28', pbs: 'x86_64-unknown-linux-gnu', wheelArch: 'x86_64' },
}
const glibc = [2, 35]

const windowsArches = {
  arm64: { uvPlatform: 'aarch64-pc-windows-msvc', pbs: 'aarch64-pc-windows-msvc', wheelArch: 'win_arm64' },
  x64: { uvPlatform: 'x86_64-pc-windows-msvc', pbs: 'x86_64-pc-windows-msvc', wheelArch: 'win_amd64' },
}

const huggingFace = 'https://huggingface.co'
const ollamaRegistry = 'https://registry.ollama.ai'

function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag)
  return index >= 0 ? process.argv[index + 1] : fallback
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch {
    // best-effort: a sandbox lock that cannot be read is absent
    return null
  }
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

async function fetchOk(url, headers = {}) {
  const response = await fetch(url, { headers: { 'user-agent': 'poutine-component-lock', ...headers } })
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
  return response
}

const JSON_HEADERS = { accept: 'application/json' }

async function fetchJson(url, headers = JSON_HEADERS) {
  return (await fetchOk(url, headers)).json()
}

// ---------------------------------------------------------------------------
// Python components

/** A constraints file naming every version of `lockPath`, or nothing. */
function constraintArgs(lockPath, folder) {
  if (!lockPath) return []
  const file = join(folder, 'constraints.txt')
  writeFileSync(file, `${readJson(join(root, lockPath)).packages.map((entry) => `${entry.name}==${entry.version}`).join('\n')}\n`)
  return ['--constraint', file]
}

function resolveFor(requirementsPath, pythonMinor, uvPlatform, macos, constraints = []) {
  const output = execFileSync('uv', [
    'pip', 'compile', requirementsPath,
    ...constraints,
    '--python-version', pythonMinor,
    '--python-platform', uvPlatform,
    '--only-binary', ':all:',
    '--no-header', '--no-annotate', '--quiet',
  ], { encoding: 'utf8', env: { ...process.env, ...(macos ? { MACOSX_DEPLOYMENT_TARGET: macos } : {}) } })
  return splitLines(output).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [name, version] = line.split('==')
      return { name: name.toLowerCase(), version }
    })
}

/** Scores a wheel filename for one arch; -1 = unusable. Higher is better. */
function linuxPlatformScore(platTags, wheelArch) {
  let score = -1
  for (const plat of platTags) {
    if (plat === 'any') score = Math.max(score, 1)
    const match = /^manylinux_(\d+)_(\d+)_(\w+)$/u.exec(plat)
    if (match && match[3] === wheelArch && (Number(match[1]) < glibc[0] || (Number(match[1]) === glibc[0] && Number(match[2]) <= glibc[1]))) score = Math.max(score, 3)
  }
  return score
}

function wheelScore(filename, wheelArch, cpTag, maxMacos = 26, system = 'macos') {
  const parts = filename.replace(/\.whl$/, '').split('-')
  if (parts.length < 5) return -1
  const [pyTags, abiTags, platTags] = parts.slice(-3).map((tag) => tag.split('.'))
  const pyOk = pyTags.some((tag) => tag === cpTag || tag === 'py3' || tag === 'py2' || (tag === 'cp3' ))
    || (abiTags.includes('abi3') && pyTags.some((tag) => /^cp3\d+$/.test(tag) && Number(tag.slice(3)) <= Number(cpTag.slice(3))))
  if (!pyOk) return -1
  const abiScore = abiTags.includes(cpTag) ? 3 : abiTags.includes('abi3') ? 2 : abiTags.includes('none') ? 1 : -1
  if (abiScore < 0) return -1
  if (system === 'linux') {
    const score = linuxPlatformScore(platTags, wheelArch)
    return score < 0 ? -1 : abiScore * 10 + score
  }
  if (system === 'windows') {
    const score = platTags.includes(wheelArch) ? 3 : platTags.includes('any') ? 1 : -1
    return score < 0 ? -1 : abiScore * 10 + score
  }
  let platScore = -1
  for (const plat of platTags) {
    if (plat === 'any') platScore = Math.max(platScore, 1)
    const match = /^macosx_(\d+)_(\d+)_(\w+)$/.exec(plat)
    if (!match || Number(match[1]) > maxMacos) continue
    if (match[3] === wheelArch) platScore = Math.max(platScore, 3)
    else if (match[3] === 'universal2') platScore = Math.max(platScore, 2)
  }
  if (platScore < 0) return -1
  return abiScore * 10 + platScore
}

async function wheelFor(name, version, wheelArch, cpTag, maxMacos, system) {
  const json = await fetchJson(`https://pypi.org/pypi/${name}/${version}/json`)
  const candidates = (json.urls ?? [])
    .filter((file) => file.packagetype === 'bdist_wheel')
    .map((file) => ({ file, score: wheelScore(file.filename, wheelArch, cpTag, maxMacos, system) }))
    .filter((entry) => entry.score >= 0)
    .sort((left, right) => right.score - left.score)
  const best = candidates[0]?.file
  if (!best) throw new Error(`No ${cpTag} ${system} ${wheelArch} wheel for ${name}==${version}`)
  return { filename: best.filename, url: best.url, sha256: best.digests.sha256, size: best.size }
}

async function pythonArtifacts(pythonVersion, pythonRelease, archNames, table) {
  const release = await fetchJson(`https://api.github.com/repos/astral-sh/python-build-standalone/releases/tags/${pythonRelease}`)
  const result = {}
  for (const arch of archNames) {
    const name = `cpython-${pythonVersion}+${pythonRelease}-${table[arch].pbs}-install_only_stripped.tar.gz`
    const asset = release.assets.find((candidate) => candidate.name === name)
    if (!asset?.digest?.startsWith('sha256:')) throw new Error(`Release ${pythonRelease} has no sha256 for ${name}`)
    result[arch] = { filename: name, url: asset.browser_download_url, sha256: asset.digest.slice('sha256:'.length), size: asset.size }
  }
  return result
}

async function writePythonLock(id) {
  const component = pythonComponents[id]
  if (!component) throw new Error(`Unknown Python component ${id}; known: ${Object.keys(pythonComponents).join(', ')}`)
  const lockPath = join(root, component.lock)
  const previous = readJson(lockPath)
  const pythonVersion = argValue('--python', previous?.python?.version ?? '3.13.15')
  const pythonRelease = argValue('--release', previous?.python?.release ?? '20260924')
  const pythonMinor = pythonVersion.split('.').slice(0, 2).join('.')
  const cpTag = `cp${pythonMinor.replace('.', '')}`

  const system = component.windows ? 'windows' : component.linux ? 'linux' : 'macos'
  const table = { windows: windowsArches, linux: linuxArches, macos: arches }[system]
  const folder = mkdtempSync(join(tmpdir(), 'poutine-lock-'))
  const constraints = constraintArgs(component.sameVersionsAs, folder)
  const resolved = new Map()
  for (const arch of component.arches) {
    for (const pin of resolveFor(join(root, component.requirements), pythonMinor, table[arch].uvPlatform, component.macos, constraints)) {
      const key = `${pin.name}==${pin.version}`
      const entry = resolved.get(key) ?? { ...pin, arches: new Set() }
      entry.arches.add(arch)
      resolved.set(key, entry)
    }
  }
  const packages = []
  for (const entry of [...resolved.values()].sort((left, right) => left.name.localeCompare(right.name))) {
    const artifacts = {}
    for (const arch of entry.arches) artifacts[arch] = await wheelFor(entry.name, entry.version, table[arch].wheelArch, cpTag, component.macos ? Number(component.macos.split('.')[0]) : undefined, system)
    packages.push({ name: entry.name, version: entry.version, artifacts })
  }
  writeJson(lockPath, {
    $comment: `Generated by scripts/sandbox-runtime-lock.mjs from ${component.requirements}. The app installs exactly this set, verifying every sha256.`,
    // An unchanged CPython keeps its recorded artifacts (the release lookup is only for a new one).
    python: previous?.python?.version === pythonVersion && previous.python.release === pythonRelease
      ? previous.python
      : { version: pythonVersion, release: pythonRelease, artifacts: await pythonArtifacts(pythonVersion, pythonRelease, component.arches, table) },
    packages,
    // Imported after install to prove the set works (import names, not dist names).
    verifyImports: previous?.verifyImports ?? component.verifyImports,
  })
  console.log(`[component-lock] wrote ${packages.length} packages + CPython ${pythonVersion} (${pythonRelease}) to ${component.lock}`)
}

// ---------------------------------------------------------------------------
// Hugging Face weight sets

/** The component id of a Hugging Face repo's weight set (src/domain/componentRequirements.ts). */
function huggingFaceWeightId(repo) {
  return `hf-${repo.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')}`
}

const skippedFiles = /^(?:\.gitattributes|README\.md|.*\.(?:png|jpe?g|gif|webp|svg))$/iu

async function sha256Of(url) {
  const bytes = Buffer.from(await (await fetchOk(url)).arrayBuffer())
  return { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
}

async function repoRevision(repo, pinned) {
  if (pinned) return pinned
  return (await fetchJson(`${huggingFace}/api/models/${repo}/revision/main`)).sha
}

async function repoTree(repo, revision) {
  return fetchJson(`${huggingFace}/api/models/${repo}/tree/${revision}?recursive=1`)
}

async function writeWeightsLock() {
  const input = readJson(weightsInputPath)
  if (!Array.isArray(input)) throw new Error(`${weightsInputPath} must list the weight sets`)
  const sets = []
  for (const spec of input) {
    const revision = await repoRevision(spec.repo, spec.revision)
    const tree = (await repoTree(spec.repo, revision)).filter((entry) => entry.type === 'file')
    const wanted = spec.files
      ? spec.files.map((name) => tree.find((entry) => entry.path === name) ?? (() => { throw new Error(`${spec.repo}@${revision} has no ${name}`) })())
      : tree.filter((entry) => !skippedFiles.test(entry.path.split('/').pop()))
    const files = []
    for (const entry of wanted) {
      // LFS files carry their sha256 (the LFS oid); small git files are hashed here.
      const pinned = entry.lfs ? { sha256: entry.lfs.oid, size: entry.lfs.size } : await sha256Of(`${huggingFace}/${spec.repo}/resolve/${revision}/${entry.path}`)
      files.push({ name: entry.path, ...pinned })
    }
    sets.push({ id: spec.id ?? huggingFaceWeightId(spec.repo), label: spec.label, repo: spec.repo, revision, files })
    console.log(`[component-lock] ${spec.repo}@${revision.slice(0, 8)}: ${files.length} files`)
  }
  writeJson(weightsLockPath, {
    $comment: 'Generated by scripts/sandbox-runtime-lock.mjs --weights from components/locks/huggingface-weights.in.json. Each weight set is installed at exactly this revision, verifying every sha256.',
    sets,
  })
}

// ---------------------------------------------------------------------------
// Ollama tags: a Hugging Face GGUF at Ollama's quantisation with Ollama's own behaviour (items 9.2b, 9.2c)

const manifestAccept = 'application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json'

async function ollamaBlob(name, digest) {
  return (await fetchOk(`${ollamaRegistry}/v2/library/${name}/blobs/${digest}`)).text()
}

async function ollamaManifest(tag) {
  const [name, reference = 'latest'] = tag.split(':')
  const response = await fetchOk(`${ollamaRegistry}/v2/library/${name}/manifests/${reference}`, { accept: manifestAccept })
  // The registry's ollama-content-digest header (HEAD only) is the sha256 of these exact bytes, and it is what
  // the local Ollama reports for a pulled tag (its /api/tags digest).
  const bytes = Buffer.from(await response.arrayBuffer())
  return { name, manifest: JSON.parse(bytes.toString('utf8')), digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
}

/** The template, parameters, system prompt, licence, renderer, parser and minimum version Ollama records for the tag. */
async function ollamaBehaviour(name, manifest) {
  const text = {}
  const licences = []
  for (const layer of manifest.layers) {
    const kind = layer.mediaType.split('.').pop()
    if (kind === 'template' || kind === 'system') text[kind] = await ollamaBlob(name, layer.digest)
    else if (kind === 'params') text.parameters = JSON.parse(await ollamaBlob(name, layer.digest))
    else if (kind === 'license') licences.push(await ollamaBlob(name, layer.digest))
  }
  const config = JSON.parse(await ollamaBlob(name, manifest.config.digest))
  for (const field of ['renderer', 'parser', 'requires']) if (typeof config[field] === 'string' && config[field]) text[field] = config[field]
  return { quant: config.file_type, text: { ...text, ...(licences.length ? { license: licences.join('\n\n') } : {}) } }
}

/** The fields of a mapping that come from Ollama's tag (what --ollama-check compares). */
const ollamaFields = ['quant', 'template', 'system', 'license', 'parameters', 'renderer', 'parser', 'requires']

const compact = (value) => value.toLowerCase().replace(/[^a-z0-9]/gu, '')

/**
 * A reviewed mapping names a Hugging Face repo, its files per role (model, projector) and
 * why that uploader. Every model file must carry Ollama's quantisation in its name
 * (Q4_K_M, F16): same quantisation, not necessarily the same bytes. Each file is pinned
 * at the repo's revision by its LFS sha256 and size.
 */
async function ollamaMapping(tag, spec, name, manifest) {
  const { quant, text } = await ollamaBehaviour(name, manifest)
  const revision = await repoRevision(spec.repo, spec.revision)
  const tree = new Map((await repoTree(spec.repo, revision)).filter((entry) => entry.lfs).map((entry) => [entry.path, entry]))
  const files = []
  for (const [role, names] of Object.entries(spec.files ?? {})) {
    if (!['model', 'projector'].includes(role)) throw new Error(`${tag}: unknown file role ${role}`)
    for (const path of names) {
      const entry = tree.get(path)
      if (!entry) throw new Error(`${tag}: ${spec.repo}@${revision} has no LFS file ${path}`)
      if (role === 'model' && quant && !compact(path).includes(compact(quant))) throw new Error(`${tag}: ${path} is not Ollama's quantisation ${quant}`)
      files.push({ name: path, sha256: entry.lfs.oid, size: entry.lfs.size, role })
    }
  }
  if (!files.some((file) => file.role === 'model')) throw new Error(`${tag}: the mapping names no model file`)
  const layerDigests = new Set(manifest.layers.map((layer) => layer.digest.slice('sha256:'.length)))
  const identical = files.every((file) => layerDigests.has(file.sha256))
  return { mapping: { repo: spec.repo, revision, why: spec.why, files, ...(quant ? { quant } : {}), ...text }, identical }
}

function ollamaSpecs() {
  const input = readJson(ollamaInputPath)
  if (!input || typeof input !== 'object') throw new Error(`${ollamaInputPath} must map every Ollama tag to a Hugging Face repo`)
  return input
}

async function writeOllamaMappings() {
  const input = ollamaSpecs()
  const catalog = readJson(catalogPath)
  for (const entry of catalog.models) {
    if (entry.runtime !== 'ollama') continue
    const spec = input[entry.id]
    if (!spec?.repo || !spec.why) throw new Error(`${entry.id}: ${ollamaInputPath} needs its repo, files and why`)
    const { name, manifest, digest } = await ollamaManifest(entry.id)
    const { mapping, identical } = await ollamaMapping(entry.id, spec, name, manifest)
    entry.ollamaDigest = digest
    entry.huggingFace = mapping
    console.log(`[component-lock] ${entry.id}: ${spec.repo}@${mapping.revision.slice(0, 8)} (${mapping.files.length} files, ${identical ? 'identical to' : 'same quantisation as'} Ollama's)`)
  }
  writeJson(catalogPath, catalog)
}

/** Moves only the pinned manifest digests (what a pulled tag is compared with); the Hugging Face mappings stay. */
async function writeOllamaDigests() {
  const catalog = readJson(catalogPath)
  for (const entry of catalog.models) {
    if (entry.runtime !== 'ollama') continue
    entry.ollamaDigest = (await ollamaManifest(entry.id)).digest
    console.log(`[component-lock] ${entry.id}: ${entry.ollamaDigest.slice(0, 19)}`)
  }
  writeJson(catalogPath, catalog)
}

async function checkOllamaMappings() {
  const catalog = readJson(catalogPath)
  let drifted = 0
  for (const entry of catalog.models) {
    if (entry.runtime !== 'ollama') continue
    const { name, manifest, digest } = await ollamaManifest(entry.id)
    const { quant, text } = await ollamaBehaviour(name, manifest)
    const now = { ...(quant ? { quant } : {}), ...text }
    const changed = ollamaFields.filter((field) => JSON.stringify(now[field]) !== JSON.stringify(entry.huggingFace?.[field]))
    if (digest !== entry.ollamaDigest) changed.push('ollamaDigest')
    if (changed.length === 0) {
      console.log(`OK     ${entry.id}`)
      continue
    }
    drifted += 1
    console.log(`drift  ${entry.id}: Ollama has updated ${entry.id}; this app's pinned version no longer matches (${changed.join(', ')})`)
  }
  console.log(drifted === 0 ? 'Every Ollama tag matches the catalog.' : `${drifted} tag(s) drifted; refresh them with npm run sandbox:runtime:lock -- --ollama.`)
  if (drifted > 0) process.exitCode = 1
}

if (process.argv.includes('--weights')) await writeWeightsLock()
else if (process.argv.includes('--ollama-check')) await checkOllamaMappings()
else if (process.argv.includes('--ollama-digests')) await writeOllamaDigests()
else if (process.argv.includes('--ollama')) await writeOllamaMappings()
else if (process.argv.includes('--all')) for (const id of Object.keys(pythonComponents)) await writePythonLock(id)
else await writePythonLock(argValue('--component', 'python-runtime'))
