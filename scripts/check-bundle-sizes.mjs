#!/usr/bin/env node
import { promises as fs } from 'node:fs'
import path from 'node:path'

const repoRoot = process.cwd()
const MiB = 1024 * 1024
const KiB = 1024

// The vendored Pyodide runtime + staged Learn python/model/data files land
// under these two directories (public/pyodide/, public/learn/ — copied
// verbatim into dist/ by Vite, same as any other `public/` asset). They're
// a deliberately separate, offline-only runtime download, not part of the
// renderer bundle a normal app launch pays for, so they're excluded from
// the renderer-* limits below and get their own budget instead (both are
// gitignored/generated — `npm run learn:vendor` fetches Pyodide, and
// `npm run learn:pack:build` is the single step that stages the Learn
// python/model/data files *and* writes manifest.json, S12a; `learn:stage-python`
// is now just an alias to it — so the "learn-python-runtime" limit is
// optional and just skips when neither has been generated yet).
const LEARN_RUNTIME_DIRS = ['dist/pyodide', 'dist/learn']
// Listening-mode audio (public/learn-audio/, from `npm run learn:audio:build`; design doc V3) has
// its own budget and doesn't count toward the renderer's.
const LEARN_AUDIO_DIR = 'dist/learn-audio'
const RENDERER_EXCLUDE = [...LEARN_RUNTIME_DIRS, LEARN_AUDIO_DIR]

// renderer-total rationale (S12a): the Learn "Read"/"Run" tabs added
// KaTeX ($…$/$$…$$` math), react-markdown's `remark-math`/`rehype-katex`
// plugins, and CodeMirror's `@codemirror/lang-python` (Python syntax
// highlighting) — react-markdown + remark-gfm themselves are NOT new, they
// were already used elsewhere in the app. Measured directly off `dist/`
// (electron-vite build, this machine, S12a): the 59 KaTeX font files Vite
// actually emits (only the font subsets `katex.min.css`'s `@font-face`
// rules reference, not the full katex npm package) total ~1.02 MiB;
// removing katex+rehype-katex+remark-math from `ConceptMarkdown.tsx` and
// rebuilding shows their net JS+CSS contribution is ~526 KiB (main JS
// chunk) + ~28 KiB (CSS) = ~554 KiB. `@codemirror/lang-python` lives in its
// own lazily-loaded `CodeTextEditor-*.js` chunk (NotebookCell.tsx now loads
// CodeTextEditor via the shared `lazyEditors` chunk instead of statically,
// precisely so CodeMirror doesn't force its way into the main chunk) —
// that chunk is ~65 KiB total (CodeMirror core + the python and toml
// language packages together; `@codemirror/lang-python` alone is a ~60 KiB
// npm package, so it's the chunk's dominant contributor). All of this
// (~1.6 MiB, generously) still lands the actual measured renderer total at
// ~12.4 MiB against the existing 13 MiB budget (repo HEAD before S12a
// already carried most of this from earlier Learn slices S9/S10) — there is
// still headroom, so the limit is NOT raised here. If a future slice's
// content growth pushes renderer-total over 13 MiB, raise it by the
// *measured* delta (rebuild, diff `dist/`), not by a round number.
const RENDERER_TOTAL_MAX_BYTES = 13 * MiB

const limits = [
  {
    id: 'renderer-total',
    label: 'Renderer bundle total',
    roots: ['dist'],
    extensions: null,
    exclude: RENDERER_EXCLUDE,
    maxBytes: RENDERER_TOTAL_MAX_BYTES,
  },
  {
    id: 'renderer-js-largest',
    label: 'Largest renderer JS file',
    roots: ['dist'],
    extensions: new Set(['.js']),
    exclude: RENDERER_EXCLUDE,
    aggregate: 'largest',
    maxBytes: 5.75 * MiB,
  },
  {
    id: 'renderer-css-total',
    label: 'Renderer CSS total',
    roots: ['dist'],
    extensions: new Set(['.css']),
    exclude: RENDERER_EXCLUDE,
    maxBytes: 700 * KiB,
  },
  {
    id: 'renderer-wasm-total',
    label: 'Renderer WASM total',
    roots: ['dist'],
    extensions: new Set(['.wasm']),
    exclude: RENDERER_EXCLUDE,
    maxBytes: 900 * KiB,
  },
  {
    id: 'learn-python-runtime',
    label: 'Learn Python runtime (vendored Pyodide + numpy, staged python/model/data)',
    roots: LEARN_RUNTIME_DIRS,
    extensions: null,
    maxBytes: 20 * MiB,
    optional: true,
  },
  {
    id: 'learn-listening-audio',
    label: 'Learn listening audio (AAC-LC 64 kbps .m4a, design doc V3)',
    roots: [LEARN_AUDIO_DIR],
    extensions: new Set(['.m4a']),
    maxBytes: 600 * 1000 * 1000,
    optional: true,
  },
  {
    id: 'electron-main-total',
    label: 'Electron main/preload total',
    roots: ['out'],
    extensions: new Set(['.js', '.cjs']),
    maxBytes: 750 * KiB,
  },
  {
    id: 'lan-helper-release',
    label: 'LAN sync helper release binary',
    files: ['mac/BluetoothSyncHelper/.build/arm64-apple-macosx/release/PoutineLanSyncHelper'],
    aggregate: 'largest',
    maxBytes: 7 * MiB,
    optional: true,
  },
  {
    id: 'speech-helper-release',
    label: 'Speech helper release binary',
    files: ['mac/BluetoothSyncHelper/.build/arm64-apple-macosx/release/PoutineSpeechHelper'],
    aggregate: 'largest',
    maxBytes: 512 * KiB,
    optional: true,
  },
]

const args = new Set(process.argv.slice(2))
const json = args.has('--json')

function formatBytes(bytes) {
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(2)} MiB`
  if (bytes >= KiB) return `${(bytes / KiB).toFixed(1)} KiB`
  return `${bytes} B`
}

async function fileExists(file) {
  try {
    await fs.access(file)
    return true
  } catch {
    // best-effort: a bundle file that cannot be accessed is absent
    return false
  }
}

async function listFiles(root, excludeAbsoluteDirs = []) {
  const absoluteRoot = path.join(repoRoot, root)
  if (!(await fileExists(absoluteRoot))) return []
  const output = []
  async function visit(directory) {
    if (excludeAbsoluteDirs.includes(directory)) return
    const entries = await fs.readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(fullPath)
        continue
      }
      if (entry.isFile()) output.push(fullPath)
    }
  }
  await visit(absoluteRoot)
  return output
}

async function filesForLimit(limit) {
  if (limit.files) {
    const existing = []
    for (const file of limit.files) {
      const fullPath = path.join(repoRoot, file)
      if (await fileExists(fullPath)) existing.push(fullPath)
    }
    return existing
  }
  const excludeAbsoluteDirs = (limit.exclude ?? []).map((dir) => path.join(repoRoot, dir))
  const files = (await Promise.all(limit.roots.map((root) => listFiles(root, excludeAbsoluteDirs)))).flat()
  if (!limit.extensions) return files
  return files.filter((file) => limit.extensions.has(path.extname(file)))
}

async function measure(limit) {
  const files = await filesForLimit(limit)
  if (files.length === 0) {
    return {
      ...limit,
      bytes: 0,
      fileCount: 0,
      largestFile: null,
      skipped: Boolean(limit.optional),
      passed: Boolean(limit.optional),
    }
  }
  const stats = await Promise.all(files.map(async (file) => ({
    file: path.relative(repoRoot, file),
    bytes: (await fs.stat(file)).size,
  })))
  const largest = stats.toSorted((a, b) => b.bytes - a.bytes)[0] ?? null
  const bytes = limit.aggregate === 'largest'
    ? largest?.bytes ?? 0
    : stats.reduce((sum, stat) => sum + stat.bytes, 0)
  return {
    ...limit,
    bytes,
    fileCount: stats.length,
    largestFile: largest,
    skipped: false,
    passed: bytes <= limit.maxBytes,
  }
}

const results = await Promise.all(limits.map(measure))
const failures = results.filter((result) => !result.passed)

if (json) {
  console.log(JSON.stringify({
    passed: failures.length === 0,
    results: results.map((result) => ({
      id: result.id,
      label: result.label,
      bytes: result.bytes,
      maxBytes: result.maxBytes,
      fileCount: result.fileCount,
      largestFile: result.largestFile,
      skipped: result.skipped,
      passed: result.passed,
    })),
  }, null, 2))
} else {
  console.log('Bundle size limits:')
  for (const result of results) {
    const status = result.skipped ? 'SKIP' : result.passed ? 'PASS' : 'FAIL'
    const largest = result.largestFile ? `; largest ${result.largestFile.file} (${formatBytes(result.largestFile.bytes)})` : ''
    console.log(`${status} ${result.label}: ${formatBytes(result.bytes)} / ${formatBytes(result.maxBytes)} (${result.fileCount} files${largest})`)
  }
}

if (failures.length > 0) process.exit(1)
