#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
/**
 * Builds the Learn pack from `packs/ai/content/` and `python/learn/`:
 *
 * - `src/learn/pack/learnPack.generated.json` — steps + concepts in path
 *   order, with parsed v8 content (or a placeholder) and resolved code
 *   slices, plus the glossary and the bundled snapshots (design §10.2).
 * - `public/learn/` — a copy of the Python runtime (`gpt2_reference.py`,
 *   `lab.py`, `minitorch/`, …) and the snapshot JSON, served to the Pyodide
 *   worker at runtime (see docs/learn-module-design.md §4, §10.3). There is
 *   no model any more (v8): `packs/ai/content/model/` is never copied.
 *
 * - `src/learn/kernel/supportedApi.generated.json` — minitorch's public API
 *   (`torch.*`, `torch.nn.*`, `torch.nn.functional.*`, Tensor methods, `lab.*`),
 *   introspected with Python (`lab.supported_api()`), for the notebook's
 *   autocomplete (PLAN §14.3 S7). Needs a Python with numpy (`LEARN_PYTHON`,
 *   default `python3`); without one the file is left as it is, with a warning.
 *
 * Reuses `src/learn/domain/path.ts` (curriculum validation + path order) and
 * `src/learn/domain/conceptMarkdown.ts` (concept.md parsing) rather than
 * duplicating that logic — Node 26 can import `.ts` files directly via type
 * stripping, as long as every *value* (non type-only) relative import in
 * those modules carries an explicit `.ts` extension (plain Node ESM
 * resolution, unlike tsc/Vite, does not infer extensions).
 *
 * Run via `npm run learn:pack:build`. Fails the build (non-zero exit) on
 * any violation of docs/learn-module-design.md §7 / §10 (a v7-shaped page
 * fails to parse).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { writeIfChanged } from './lib/writeIfChanged.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'
import { parseConceptMarkdown } from '../src/learn/domain/conceptMarkdown.ts'
import { computePath, CurriculumValidationError } from '../src/learn/domain/path.ts'
import { snapshotIdFromFileName, validateAliases, validateContrasts, validateGlossary, validateReplay, validateStepRecaps } from '../src/learn/domain/packValidation.ts'
import { pipelineStations } from '../src/learn/domain/pipelineStations.ts'
import { BESPOKE_IDS, PRIMITIVES } from '../src/learn/viz/spec.ts'
import { MAX_EXCERPT_CODE_LINES, excerptCodeLines } from '../src/learn/domain/codeExcerpt.ts'
import { parseRebuildMarkdown } from '../src/learn/domain/rebuilds.ts'
import { packPaths, packPythonModules, runtimePythonDir } from './lib/learn-pack-paths.mjs'
import { PACK_SCHEMA_VERSION, packSupport, packRequirements, pythonApiNames } from '../src/learn/domain/packContract.ts'
import { createHash } from 'node:crypto'
import { pushToMapList } from '../src/domain/mapList.ts'
import { replaceTail } from './lib/textTails.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pack = packPaths()
const curriculumPath = path.join(pack.content, 'curriculum.toml')
const conceptsDir = path.join(pack.content, 'concepts')
const glossaryPath = path.join(pack.content, 'glossary.toml')
const contrastsPath = path.join(pack.content, 'contrasts.toml')
const rebuildsDir = path.join(pack.content, 'rebuilds')
const replayPath = path.join(pack.content, 'replay.toml')
const snapshotsDir = path.join(pack.content, 'snapshots')
const dataDir = path.join(pack.content, 'data')
const pythonLearnDir = pack.python
const runtimeDir = runtimePythonDir
const gpt2ReferencePath = path.join(pythonLearnDir, 'gpt2_reference.py')
const outputJsonPath = path.join(repoRoot, 'src/learn/pack/learnPack.generated.json')
const catalogPath = path.join(repoRoot, 'src/learn/pack/learnPackCatalog.generated.json')
const publicLearnDir = path.join(repoRoot, 'public/learn')
const supportedApiPath = path.join(repoRoot, 'src/learn/kernel/supportedApi.generated.json')

// The visual ids come from the viz spec itself (design §10.4), so the build can never drift from
// what the app can actually render.
const VIZ_PRIMITIVES = new Set(PRIMITIVES)
const VIZ_BESPOKE_IDS = new Set(BESPOKE_IDS)

/** One warning-level message per placeholder concept / missing file, printed but not fatal. */
const warnings = []
/** Fatal problems; if non-empty after the full pass, the build exits 1. */
const errors = []

function warn(message) {
  warnings.push(message)
}

function fail(message) {
  errors.push(message)
}

function readCurriculum() {
  if (!fs.existsSync(curriculumPath)) {
    throw new Error(`Missing ${path.relative(repoRoot, curriculumPath)}`)
  }
  const parsed = parseToml(fs.readFileSync(curriculumPath, 'utf8'))
  if (!Array.isArray(parsed.step) || !Array.isArray(parsed.concept)) {
    throw new Error('curriculum.toml must have [[step]] and [[concept]] arrays.')
  }
  return parsed
}

/**
 * Extracts `# <concept:ID> ... # </concept:ID>` slices from gpt2_reference.py, keyed by marker id.
 * Markers nest (an outer slice contains inner marker lines, which are dropped from its text) and may
 * repeat (a concept used in two places); repeated slices are joined with a `# ...` separator line.
 */
function extractCodeMarkers(source) {
  const open = /^\s*# <concept:([A-Za-z0-9_-]+)>\s*$/u
  const close = /^\s*# <\/concept:([A-Za-z0-9_-]+)>\s*$/u
  const slices = new Map()
  const stack = []
  const lines = source.split(/\r?\n/u)
  lines.forEach((line, index) => {
    const opened = open.exec(line)
    const closed = close.exec(line)
    if (opened) {
      stack.push({ id: opened[1], lines: [], startIndex: index })
    } else if (closed) {
      const top = stack.pop()
      if (!top || top.id !== closed[1]) fail(`unbalanced code marker "${closed[1]}" at gpt2_reference.py:${index + 1}`)
      const context = enclosingContext(lines, top.startIndex)
      const body = dedent(top.lines).join('\n').trimEnd()
      pushToMapList(slices, top.id, { context, body })
    } else {
      for (const frame of stack) frame.lines.push(line)
    }
  })
  if (stack.length > 0) fail(`unclosed code marker "${stack.at(-1).id}" in gpt2_reference.py`)
  // A region's `# in def …:` header is dropped when the previous region of the same slice had the
  // same one, so two nearby regions of one function read as one excerpt with a `# ...` gap.
  return new Map(
    [...slices].map(([id, parts]) => [
      id,
      parts
        .map(({ context, body }, i) => (context && context !== parts[i - 1]?.context ? `${context}\n${body}` : body))
        .join('\n# ...\n'),
    ]),
  )
}

/**
 * A marked region is often a few lines from inside a method (`probs = F.softmax(logits, dim=-1)`),
 * which reads as a floating fragment on its own. This walks outward to the enclosing `def`/`class`
 * headers and returns them as a comment, so the Run tab shows where the excerpt lives.
 */
function enclosingContext(lines, startIndex) {
  const indentOf = (line) => /^[ \t]*/u.exec(line)[0].length
  const headers = []
  let needed = indentOf(lines[startIndex])
  for (let i = startIndex - 1; i >= 0 && needed > 0; i -= 1) {
    const line = lines[i]
    if (!line.trim() || indentOf(line) >= needed) continue
    if (/^\s*(def|class)\s/u.test(line)) {
      const header = replaceTail(line.trim(), /#/u).trimEnd()
      // A signature split over several lines ends in "," on its first line: show it as name(...).
      headers.unshift(header.endsWith(':') ? header.slice(0, -1) : replaceTail(header, /\(/u, '(...)'))
      needed = indentOf(line)
    }
  }
  return headers.length > 0 ? `# in ${headers.join(' → ')}:` : ''
}

function dedent(lines) {
  const indents = lines.filter((line) => line.trim()).map((line) => /^[ \t]*/u.exec(line)[0].length)
  const shared = indents.length > 0 ? Math.min(...indents) : 0
  return lines.map((line) => line.slice(shared))
}

// Reference files whose `# <concept:ID>` slices feed the Run tab: Phases 1–2 live in
// gpt2_reference.py, Phases 3–4 in the post-training / modern-architecture files. Only
// gpt2_reference.py is required; the others are picked up when present (the python lane
// adds modern_llms.py in v8; the Phase 5 trail's code is multimodal.py; PLAN.md §18 adds
// self_supervised.py (JEPA), scenes3d.py (Gaussian splatting) and decisions.py (decision models)).
// Every teaching module in the pack's python/ folder: adding a module needs no registration here.
const referenceFiles = packPythonModules(pack.id)

function loadCodeMarkers() {
  if (!fs.existsSync(gpt2ReferencePath)) {
    warn(`${path.relative(repoRoot, gpt2ReferencePath)} not found (arrives via the runtime lane) — code slices will be empty.`)
    return new Map()
  }
  const merged = new Map()
  for (const name of referenceFiles) {
    const file = path.join(pythonLearnDir, name)
    if (!fs.existsSync(file)) continue
    for (const [id, body] of extractCodeMarkers(fs.readFileSync(file, 'utf8'))) {
      merged.set(id, merged.has(id) ? `${merged.get(id)}\n# ...\n${body}` : body)
    }
  }
  return merged
}

function validateViz(conceptId, viz, label = 'viz') {
  if (!viz) return
  const hasPrimitive = typeof viz.primitive === 'string'
  const hasBespoke = typeof viz.bespoke === 'string'
  if (hasPrimitive === hasBespoke) {
    fail(`"${conceptId}": ${label} must set exactly one of primitive or bespoke`)
    return
  }
  if (hasPrimitive && !VIZ_PRIMITIVES.has(viz.primitive)) {
    fail(`"${conceptId}": ${label}.primitive "${viz.primitive}" is not one of ${[...VIZ_PRIMITIVES].join(' | ')}`)
  }
  if (hasBespoke && !VIZ_BESPOKE_IDS.has(viz.bespoke)) {
    fail(`"${conceptId}": ${label}.bespoke "${viz.bespoke}" is not one of ${[...VIZ_BESPOKE_IDS].join(' | ')}`)
  }
}

function resolveCodeSlices(conceptId, requestedIds, markersById) {
  const ids = requestedIds ?? (markersById.has(conceptId) ? [conceptId] : [])
  const slices = []
  for (const id of ids) {
    const source = markersById.get(id)
    if (source === undefined) {
      if (markersById.size === 0) {
        // gpt2_reference.py is entirely absent — already warned once, above.
        continue
      }
      fail(`"${conceptId}": code marker "${id}" not found in the reference files`)
      continue
    }
    const codeLines = excerptCodeLines(source)
    if (codeLines > MAX_EXCERPT_CODE_LINES) {
      fail(`"${conceptId}": code excerpt "${id}" is ${codeLines} lines of code (limit ${MAX_EXCERPT_CODE_LINES}); narrow its # <concept:${id}> markers`)
    }
    slices.push({ id, source })
  }
  return slices
}

function placeholderContent() {
  return {
    review: 'draft',
    tier: 'core',
    cards: [],
    sentence: '',
    picture: '',
    how: '',
    workedExample: '',
    nameNote: '',
    tryIt: '',
    breakIt: [],
    exercises: [],
    code: [],
    placeholder: true,
  }
}

function loadConceptContent(concept, markersById) {
  const conceptDir = path.join(conceptsDir, concept.id)
  const conceptMdPath = path.join(conceptDir, 'concept.md')
  if (!fs.existsSync(conceptMdPath)) {
    warn(`"${concept.id}": no concept.md yet — emitting a placeholder.`)
    return placeholderContent()
  }

  let parsed
  try {
    parsed = parseConceptMarkdown(fs.readFileSync(conceptMdPath, 'utf8'))
  } catch (error) {
    fail(`"${concept.id}": ${error.message}`)
    return placeholderContent()
  }

  if (parsed.frontmatter.slug !== concept.id) {
    fail(`"${concept.id}": concept.md frontmatter slug "${parsed.frontmatter.slug}" does not match the directory/curriculum id`)
  }
  validateViz(concept.id, parsed.frontmatter.viz)
  // v9 `picture` cards (design §11.1) carry their own visual; same primitive/bespoke rules.
  parsed.frontmatter.cards.forEach((card, index) => {
    if (card.viz) validateViz(concept.id, card.viz, `cards[${index}].viz`)
  })
  // PLAN.md §20: at most 3 outside explainers, no repeated link.
  const explainerUrls = (parsed.frontmatter.explainers ?? []).map((entry) => entry.url)
  if (explainerUrls.length > 3) fail(`"${concept.id}": ${explainerUrls.length} [[explainers]] (limit 3)`)
  if (new Set(explainerUrls).size !== explainerUrls.length) fail(`"${concept.id}": [[explainers]] repeats a URL`)
  if (concept.kind === 'project' && parsed.exercises.length === 0) {
    fail(`"${concept.id}": kind = "project" concepts must have at least one exercise`)
  }

  return {
    review: parsed.frontmatter.review,
    tier: parsed.frontmatter.tier,
    paper: parsed.frontmatter.paper,
    source: parsed.frontmatter.source,
    realCode: parsed.realCode,
    viz: parsed.frontmatter.viz,
    cards: parsed.frontmatter.cards,
    sentence: parsed.sentence,
    picture: parsed.picture,
    how: parsed.how,
    workedExample: parsed.workedExample,
    nameNote: parsed.nameNote,
    tryIt: parsed.tryIt,
    breakIt: parsed.breakIt,
    why: parsed.frontmatter.why,
    pretest: parsed.frontmatter.pretest,
    keyPoints: parsed.frontmatter.keyPoints,
    mistake: parsed.frontmatter.mistake,
    explainers: parsed.frontmatter.explainers,
    exercises: parsed.exercises,
    code: resolveCodeSlices(concept.id, parsed.frontmatter.code, markersById),
    placeholder: false,
  }
}

function buildPack() {
  const curriculum = readCurriculum()

  let pathResult
  try {
    pathResult = computePath(curriculum)
  } catch (error) {
    if (error instanceof CurriculumValidationError) {
      for (const issue of error.issues) fail(issue)
      return null
    }
    throw error
  }
  for (const issue of validateAliases(curriculum)) fail(issue)
  for (const issue of validateStepRecaps(curriculum)) fail(issue)

  const markersById = loadCodeMarkers()
  const byConceptId = new Map(curriculum.concept.map((concept) => [concept.id, concept]))

  const concepts = pathResult.concepts
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((entry) => {
      const concept = byConceptId.get(entry.id)
      const content = loadConceptContent(concept, markersById)
      // Explicit key order so the emitted JSON is stable across runs/machines.
      const packConcept = {
        id: concept.id,
        title: concept.title,
        kind: concept.kind,
        year: concept.year,
        origin: concept.origin,
        needs: concept.needs,
        aliases: concept.aliases ?? [],
        ...(entry.course ? { course: entry.course } : {}),
        order: entry.order,
        step: entry.step,
        phase: entry.phase,
        depth: entry.depth,
        neededBy: entry.neededBy,
        review: content.review,
        tier: content.tier,
      }
      if (content.paper !== undefined) packConcept.paper = content.paper
      if (content.source !== undefined) packConcept.source = content.source
      if (content.viz !== undefined) packConcept.viz = content.viz
      packConcept.cards = content.cards
      packConcept.exercises = content.exercises
      packConcept.code = content.code
      packConcept.sentence = content.sentence
      packConcept.picture = content.picture
      packConcept.how = content.how
      packConcept.workedExample = content.workedExample
      packConcept.nameNote = content.nameNote
      if (content.realCode) packConcept.realCode = content.realCode
      packConcept.tryIt = content.tryIt
      if (content.breakIt.length > 0) packConcept.breakIt = content.breakIt
      if (content.why) packConcept.why = content.why
      if (content.pretest) packConcept.pretest = content.pretest
      if (content.keyPoints?.length) packConcept.keyPoints = content.keyPoints
      if (content.mistake) packConcept.mistake = content.mistake
      if (content.explainers && content.explainers.length > 0) packConcept.explainers = content.explainers
      packConcept.placeholder = content.placeholder
      return packConcept
    })

  // PLAN.md §21: the courses, in path order (camelCase in the pack).
  const courses = (curriculum.course ?? []).map((course) => ({
    id: course.id,
    title: course.title,
    short: course.short,
    blurb: course.blurb,
    stepBase: course.step_base,
    phaseBase: course.phase_base,
  }))
  const steps = curriculum.step
    .slice()
    .sort((a, b) => a.n - b.n)
    .map((step) => ({
      ...(courses.length > 0 ? { course: step.course ?? courses[0].id } : {}),
      phase: step.phase,
      n: step.n,
      title: step.title,
      uses: step.uses,
      recap: { know: step.know, open: step.open },
    }))

  return { ...(courses.length > 0 ? { courses } : {}), steps, concepts, glossary: loadGlossary(curriculum), contrasts: loadContrasts(concepts), rebuilds: loadRebuilds(concepts, steps), replay: loadReplay(), snapshots: loadSnapshots() }
}

/** `packs/ai/content/glossary.toml` → the pack's `glossary` (criticality audit §6; design §10.2). */
function loadGlossary(curriculum) {
  if (!fs.existsSync(glossaryPath)) {
    fail(`missing ${path.relative(repoRoot, glossaryPath)}`)
    return []
  }
  const { glossary, issues } = validateGlossary(parseToml(fs.readFileSync(glossaryPath, 'utf8')), curriculum)
  for (const issue of issues) fail(issue)
  return glossary
}

/** `packs/ai/content/contrasts.toml` → the pack's `contrasts` (PLAN.md §17 item 4). */
function loadContrasts(concepts) {
  if (!fs.existsSync(contrastsPath)) return []
  const orderById = new Map(concepts.map((concept) => [concept.id, concept.order]))
  const { contrasts, issues } = validateContrasts(parseToml(fs.readFileSync(contrastsPath, 'utf8')), orderById)
  for (const issue of issues) fail(issue)
  return contrasts
}

/** `packs/ai/content/rebuilds/*.md` → the pack's `rebuilds` (PLAN.md §17 item 5), by phase then owner. */
function loadRebuilds(concepts, steps) {
  if (!fs.existsSync(rebuildsDir)) return []
  const orderById = new Map(concepts.map((concept) => [concept.id, concept.order]))
  const exerciseIds = new Set(concepts.flatMap((concept) => concept.exercises.map((exercise) => exercise.id)))
  const phases = new Set(steps.map((step) => step.phase))
  const rebuilds = []
  for (const name of fs.readdirSync(rebuildsDir).filter((file) => file.endsWith('.md')).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))) {
    const id = name.slice(0, -3)
    let parsed
    try {
      parsed = parseRebuildMarkdown(fs.readFileSync(path.join(rebuildsDir, name), 'utf8'), id)
    } catch (error) {
      fail(error.message)
      continue
    }
    const missing = parsed.pages.filter((page) => !orderById.has(page))
    if (missing.length > 0) fail(`rebuilds/${name}: unknown page(s) ${missing.join(', ')}`)
    if (!phases.has(parsed.phase)) fail(`rebuilds/${name}: phase ${parsed.phase} is not a curriculum phase`)
    if (exerciseIds.has(id)) fail(`rebuilds/${name}: id "${id}" is also an exercise id`)
    if (missing.length > 0) continue
    const pages = parsed.pages.slice().sort((a, b) => orderById.get(a) - orderById.get(b))
    rebuilds.push({ ...parsed, pages, owner: pages[pages.length - 1] })
  }
  return rebuilds.sort((a, b) => a.phase - b.phase || orderById.get(a.owner) - orderById.get(b.owner))
}

/** `packs/ai/content/replay.toml` → the pack's `replay` (PLAN.md §17 item 7). */
function loadReplay() {
  if (!fs.existsSync(replayPath)) return []
  const { replay, issues } = validateReplay(parseToml(fs.readFileSync(replayPath, 'utf8')), pipelineStations)
  for (const issue of issues) fail(issue)
  return replay
}

/** Every `packs/ai/content/snapshots/<id>.json`, keyed by id (design §10.3). Absent folder → `{}`. */
function snapshotFiles() {
  if (!fs.existsSync(snapshotsDir)) return []
  return fs
    .readdirSync(snapshotsDir)
    .filter((name) => name.endsWith('.json'))
    .sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

function loadSnapshots() {
  const snapshots = {}
  for (const name of snapshotFiles()) {
    const id = snapshotIdFromFileName(name)
    if (!id) {
      warn(`snapshots/${name} is not a known snapshot id (design §10.3) — skipped.`)
      continue
    }
    try {
      snapshots[id] = JSON.parse(fs.readFileSync(path.join(snapshotsDir, name), 'utf8'))
    } catch (error) {
      fail(`snapshots/${name}: invalid JSON (${error.message})`)
    }
  }
  return snapshots
}

// Never needed by the in-browser kernel: bytecode caches, test suites, and
// docs would otherwise ride along with `minitorch/` into the shipped
// public/learn/ bundle (and the 20 MiB budget in check-bundle-sizes.mjs).
const RUNTIME_ASSET_EXCLUDES = new Set(['__pycache__', '.pytest_cache', 'tests'])

function shouldSkipRuntimeAsset(entryPath) {
  const base = path.basename(entryPath)
  return RUNTIME_ASSET_EXCLUDES.has(base) || base.endsWith('.md')
}

function copyIfExists(source, destination) {
  if (!fs.existsSync(source)) return false
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.cpSync(source, destination, { recursive: true, filter: (src) => !shouldSkipRuntimeAsset(src) })
  return true
}

/** Every file under `root`, relative to it, POSIX-separated and sorted — the shape `manifest.json` needs (design doc §4: the kernel worker fetches each of these under `${baseUrl}learn/`). */
function listFilesRelativeTo(root) {
  const out = []
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'))
    }
  }
  if (fs.existsSync(root)) visit(root)
  return out.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/**
 * Single source of truth for everything the Pyodide kernel worker needs at
 * runtime (design doc §4/§9): stages the Python reference files + minitorch
 * (`python/learn/`) and the snapshot + data files (`packs/ai/content/`) into
 * `public/learn/`, then writes `public/learn/manifest.json` listing every
 * staged file so `kernel.worker.ts`'s `stageLearnFiles` knows what to fetch.
 * `scripts/learn-stage-python.mjs` used to own the manifest half of this
 * (kept only as a thin alias now) while this script owned the file copies —
 * two staggers, one manifest gap. This is the one script both `learn:vendor`
 * and the kernel's manifest fetch now depend on.
 */
function publishRuntimeAssets() {
  fs.rmSync(publicLearnDir, { recursive: true, force: true })

  const pythonDest = path.join(publicLearnDir, 'python')
  const copied = []
  const missing = []
  // The runtime (shared by every pack) and the pack's teaching modules land in one folder, which
  // the kernel puts on sys.path.
  for (const name of ['lab.py', 'minitorch']) {
    if (copyIfExists(path.join(runtimeDir, name), path.join(pythonDest, name))) copied.push(`python/learn/${name}`)
    else missing.push(`python/learn/${name}`)
  }
  for (const name of referenceFiles) {
    if (copyIfExists(path.join(pythonLearnDir, name), path.join(pythonDest, name))) copied.push(`packs/${pack.id}/python/${name}`)
  }
  if (!referenceFiles.includes('gpt2_reference.py')) missing.push(`packs/${pack.id}/python/gpt2_reference.py`)

  // v8: no model files. Snapshots are served at /learn/snapshots/ for `lab.snapshot(id)` (design §10.3).
  const snapshotNames = snapshotFiles().filter((name) => snapshotIdFromFileName(name))
  for (const name of snapshotNames) {
    fs.mkdirSync(path.join(publicLearnDir, 'snapshots'), { recursive: true })
    fs.copyFileSync(path.join(snapshotsDir, name), path.join(publicLearnDir, 'snapshots', name))
  }
  if (snapshotNames.length > 0) copied.push(`packs/${pack.id}/content/snapshots/*.json (${snapshotNames.length})`)

  if (fs.existsSync(dataDir)) {
    fs.cpSync(dataDir, path.join(publicLearnDir, 'data'), { recursive: true })
    copied.push(`packs/${pack.id}/content/data/*`)
  }

  for (const name of missing) warn(`${name} not found — skipped copying into public/learn/.`)

  const files = listFilesRelativeTo(publicLearnDir)
  writeIfChanged(path.join(publicLearnDir, 'manifest.json'), `${JSON.stringify({ files }, null, 2)}\n`)

  return { copied, fileCount: files.length }
}

/**
 * `lab.supported_api()` as the JSON text of `supportedApi.generated.json`, or `null` (with a
 * warning) when no Python with numpy is available — the committed file is then left untouched.
 */
function introspectSupportedApi() {
  const python = process.env.LEARN_PYTHON || 'python3'
  const script = 'import json, sys; sys.path.insert(0, sys.argv[1]); import lab; print(json.dumps(lab.supported_api()))'
  const result = spawnSync(python, ['-c', script, runtimeDir], { encoding: 'utf8' })
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : splitLines((result.stderr || '').trim()).pop()
    warn(`supported API not introspected (${python}: ${reason}) — ${path.relative(repoRoot, supportedApiPath)} left as is. Set LEARN_PYTHON to a Python with numpy.`)
    return null
  }
  return `${JSON.stringify(JSON.parse(result.stdout), null, 2)}\n`
}

const checkOnly = process.argv.includes('--check')

/**
 * The pack's manifest (docs/learn/pack-contract.md §3): identity from pack.toml; everything else
 * computed. `version` hashes everything the pack ships — the built pack and its Python modules — so it
 * changes exactly when content does, and nobody maintains it. The build fails if the pack needs a
 * visual or a Python name this app doesn't provide.
 */
function withManifest(pack) {
  const identity = parseToml(fs.readFileSync(packPaths().manifest, 'utf8'))
  const moduleSources = referenceFiles.map((name) => fs.readFileSync(path.join(pythonLearnDir, name), 'utf8'))
  const hash = createHash('sha256')
  hash.update(JSON.stringify(pack))
  referenceFiles.forEach((name, i) => hash.update(`\0${name}\0${moduleSources[i]}`))
  const manifest = {
    id: identity.id,
    title: identity.title,
    description: identity.description,
    schemaVersion: PACK_SCHEMA_VERSION,
    version: hash.digest('hex').slice(0, 12),
    requires: packRequirements(pack, moduleSources),
    stats: {
      courses: (pack.courses ?? []).length,
      pages: pack.concepts.length,
      cards: pack.concepts.reduce((sum, concept) => sum + concept.cards.length, 0),
    },
  }
  if (identity.id !== packPaths().id) fail(`pack.toml id "${identity.id}" doesn't match its folder "${packPaths().id}"`)
  const supported = JSON.parse(fs.readFileSync(supportedApiPath, 'utf8'))
  const support = packSupport(manifest, { viz: new Set([...VIZ_PRIMITIVES, ...VIZ_BESPOKE_IDS]), pythonApi: pythonApiNames(supported) })
  for (const problem of support.problems) fail(`the pack needs what this app doesn't provide: ${problem}`)
  return { manifest, ...pack }
}

function main() {
  const pack = buildPack()

  const builtPack = pack ? withManifest(pack) : null

  if (errors.length > 0) {
    for (const message of warnings) console.warn(`[learn-pack-build] warning: ${message}`)
    console.error(`[learn-pack-build] ${errors.length} error(s):`)
    for (const message of errors) console.error(`  - ${message}`)
    process.exit(1)
  }

  const jsonText = `${JSON.stringify(builtPack, null, 2)}\n`
  const catalogText = `${JSON.stringify([builtPack.manifest], null, 2)}\n`

  if (checkOnly) {
    // `learnPack.generated.json` is committed (like the other checked-in generated
    // artifacts in this repo) so the pack is available to `import()` without every
    // checkout needing to run the content-lane build first. This just verifies it
    // is not stale; it never touches public/learn/, which is gitignored build output.
    const existing = fs.existsSync(outputJsonPath) ? fs.readFileSync(outputJsonPath, 'utf8') : ''
    if (existing !== jsonText) {
      console.error(
        `[learn-pack-build] ${path.relative(repoRoot, outputJsonPath)} is out of date. Run npm run learn:pack:build.`,
      )
      process.exit(1)
    }
    const existingCatalog = fs.existsSync(catalogPath) ? fs.readFileSync(catalogPath, 'utf8') : ''
    if (existingCatalog !== catalogText) {
      console.error(`[learn-pack-build] ${path.relative(repoRoot, catalogPath)} is out of date. Run npm run learn:pack:build.`)
      process.exit(1)
    }
    const apiText = introspectSupportedApi()
    const existingApi = fs.existsSync(supportedApiPath) ? fs.readFileSync(supportedApiPath, 'utf8') : ''
    if (apiText !== null && existingApi !== apiText) {
      console.error(
        `[learn-pack-build] ${path.relative(repoRoot, supportedApiPath)} is out of date. Run npm run learn:pack:build.`,
      )
      process.exit(1)
    }
    if (apiText === null) console.warn(`[learn-pack-build] warning: ${warnings[warnings.length - 1]}`)
    console.log(`[learn-pack-build] ${path.relative(repoRoot, outputJsonPath)}${apiText === null ? '' : ` and ${path.relative(repoRoot, supportedApiPath)}`} ${apiText === null ? 'is' : 'are'} up to date.`)
    return
  }

  writeIfChanged(outputJsonPath, jsonText)
  writeIfChanged(catalogPath, catalogText)

  const { copied: copiedAssets, fileCount } = publishRuntimeAssets()

  const apiText = introspectSupportedApi()
  if (apiText !== null) writeIfChanged(supportedApiPath, apiText)

  for (const message of warnings) console.warn(`[learn-pack-build] warning: ${message}`)

  const placeholderCount = pack.concepts.filter((concept) => concept.placeholder).length
  console.log(
    `[learn-pack-build] wrote ${path.relative(repoRoot, outputJsonPath)}: ${pack.concepts.length} concepts ` +
      `(${pack.concepts.length - placeholderCount} with content, ${placeholderCount} placeholder), ` +
      `${pack.glossary.length} glossary terms, ${pack.contrasts.length} contrasts, ${pack.rebuilds.length} rebuilds, ${pack.replay.length} replay steps, ${Object.keys(pack.snapshots).length} snapshots.`,
  )
  console.log(
    `[learn-pack-build] copied to public/learn/: ${copiedAssets.length > 0 ? copiedAssets.join(', ') : '(nothing yet)'} ` +
      `— manifest.json lists ${fileCount} files.`,
  )
}

main()
