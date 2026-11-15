#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Fails when code keeps a second form: a migration, a legacy or deprecated alias,
// an old-id map, a second poutine.<kind>.vN string, an in-place table change, a
// fallback read of a renamed key, a version branch, or a notice that shortcuts
// changed, that something is kept for API compatibility, or that a name is an Alias of another.
//
// The check looks at code, not prose. In code files every pattern runs on the code
// with its comments blanked (string literals stay), except `@deprecated`, which is
// a marker inside a comment. The compat-word pattern matches identifiers and words
// in string literals (legacyX, migrateY, compatZ, oldFormat), never comment text.
// Markdown gets only the structural patterns, and docs/archive and docs/audits are
// not scanned.
//
// Any hit fails: the repo holds 0. The allowlist (config/no-compat-allowlist.json) is a list of
// exempt files and must stay empty.
//
// Look-alikes are excluded by the patterns and the masks below, never by an
// allowlist entry. These do not match the patterns on their own: "OpenAI-compatible",
// AppCompat, packSupport, a third-party version (Jira REST v2,
// learn_audio_manifest.v2), and one poutine.<kind>.vN string for a kind.
//
//   node scripts/check-no-compat.mjs
//   node scripts/check-no-compat.mjs --root DIR --allowlist FILE
import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { walkRepoFiles } from './lib/scanExcludes.mjs'
import { argValue } from './lib/scriptBasics.mjs'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const roots = [
  'electron', 'scripts', 'src', 'ios', 'mac', 'swift', 'python', 'sandbox',
  'shared', 'kinds', 'config', 'docs',
]
// On top of the shared scan excludes (scripts/lib/scanExcludes.mjs): fixture data and the other
// public/ assets, and the vendored minitorch course code.
const extraSkipDirs = ['public', 'fixtures', '__fixtures__', 'minitorch']
// History and audit write-ups describe past code; they are not read as current rules. A Periphery
// baseline is a generated list of mangled symbol names: a symbol is scanned where it is declared.
const skipPaths = new Set(['docs/archive', 'docs/audits'])
const extensions = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.swift', '.py',
  '.md', '.yaml', '.yml', '.json', '.toml',
])
// The checker and the empty allowlist quote the patterns and the paths.
const selfFiles = new Set([
  'scripts/check-no-compat.mjs',
  'config/no-compat-allowlist.json',
])
// STORE-7 rebuilds a disposable index. Version comparisons in these files are that owner.
const store7VersionFiles = new Set([
  'sqliteIndex.ts',
  'indexService.ts',
  'DeviceIndexService.swift',
  'DeviceIndexOwner.swift',
  'indexWriter.ts',
])
// Git's on-disk index (DIRC) versions 2–4. Not a poutine form.
const gitIndexParser = 'GitRepoArchiveStore.swift'
// A write-generation counter, not a stored form.
const chaosGeneration = '/chaos/'

// scope 'code': the code of a code file (comments blanked) and the text of a
// Markdown file. 'identifier': the code of a code file only. 'marker': the whole
// line of a code file, comments included.
const patterns = [
  { id: 'settings-migration', scope: 'code', source: '\\bmigrate(?:Settings|Shortcuts|AppSettings|KeyBindings|Keymap|Commands|Accelerators)\\w*', flags: 'g' },
  { id: 'settings-migration-split', scope: 'code', source: '[\'"]migrate[\'"]\\s*\\+\\s*[\'"](?:Settings|Shortcuts|AppSettings|KeyBindings|Commands)[\'"]', flags: 'g' },
  // A declared migration function or step: `function migrateRows`, `func migrateVault`,
  // `def migrate_v2`, `const migrations = [`, `MIGRATIONS:`.
  { id: 'migration-step', scope: 'code', source: '\\b(?:function\\*?|func|def|const|let|var)\\s+\\w*[Mm]igrat\\w*|\\b(?:migrations|MIGRATIONS|migrationSteps)\\s*[:=]', flags: 'g' },
  { id: 'compat-alias', scope: 'code', source: '\\b(?:legacy|compat|deprecated)(?:Command|Shortcut|Accelerator|Provider|Setting)(?:Id|Ids|Alias|Aliases|Map|Shim)?\\b', flags: 'g' },
  { id: 'compat-alias-split', scope: 'code', source: '[\'"](?:legacy|compat|deprecated)[\'"]\\s*\\+\\s*[\'"](?:Command|Shortcut|Accelerator|Provider|Setting)', flags: 'g' },
  { id: 'old-id-alias', scope: 'code', source: '\\b(?:oldIdAliases|legacyIdMap|deprecatedIds|compatIdMap|commandIdAliases)\\b', flags: 'g' },
  // A re-export under an old or compat name: `export { next as legacyName }`.
  { id: 'compat-reexport', scope: 'code', source: '\\bas\\s+(?:legacy|Legacy|compat|Compat|old[A-Z]|deprecated|Deprecated)\\w*', flags: 'g' },
  { id: 'compat-notice', scope: 'identifier', source: 'shortcuts changed|for backward compatibility|for API compatibility|kept for compatibility|backward-compat(?:ibility)? shim', flags: 'gi' },
  // Capital A: a label ("Alias of read_object"), not `for (const alias of ...)`.
  { id: 'compat-notice', scope: 'identifier', source: '\\bAlias of\\b', flags: 'g' },
  { id: 'compat-notice-split', scope: 'code', source: '[\'"]shortcuts[\'"]\\s*\\+\\s*[\'"] changed[\'"]', flags: 'g' },
  { id: 'deprecated-marker', scope: 'marker', source: '@deprecated\\b', flags: 'g' },
  // An identifier or a string word that names a second form. Comments are blanked first.
  { id: 'compat-word', scope: 'identifier', source: '\\b\\w*(?:[Ll]egacy|LEGACY|[Mm]igrat|MIGRAT|[Bb]ack(?:wards?)?[-_]?[Cc]ompat|[Dd]eprecated|DEPRECATED)\\w*|\\b[Cc]ompat(?:[A-Z_]\\w*)?\\b|\\bold(?:Format|Version|Schema|Layout|Shape|Form)s?\\b|\\bold_(?:format|version|schema|layout)s?\\b|\\bpre-?[Rr]ename\\w*', flags: 'g' },
  { id: 'registry-field', scope: 'code', source: '\\b(?:legacyKeys|legacyVaultDirectories|acceptedFormats|legacyListed|compatibilityTransforms|derivedIdRenames|jsonKeyRenames|jsonValueRenames)\\b', flags: 'g' },
  // `>` / `<` need a non-zero digit, so `<version>/` and `version > 0` (a counter) do not match.
  { id: 'version-branch', scope: 'code', source: '\\b\\w*[Vv]ersion\\b\\s*(?:>=|<=|>\\s*[1-9]|<\\s*[1-9]|===?\\s*[1-9])|\\bswitch\\s*\\(?\\s*[\\w.]*[Vv]ersion\\b', flags: 'g' },
  { id: 'alter-table', scope: 'code', source: '\\balter\\s+table\\b', flags: 'gi' },
  // A read that falls back to an old name: `oldX ??`, `legacyX ||`, `?? raw.legacyX`.
  { id: 'fallback-read', scope: 'code', source: '\\b(?:old|legacy|prev(?:ious)?)[A-Z_]\\w*\\s*\\?\\?|\\blegacy[A-Z_]\\w*\\s*\\|\\||(?:\\?\\?|\\|\\|)\\s*(?:[\\w.]*\\.)?legacy[A-Z_]\\w*', flags: 'g' },
  { id: 'store6-phrase', scope: 'identifier', source: 'must load, or migrate in place|kept loading|still read\\b(?!/)', flags: 'gi' },
]

const formatPattern = /(?<![\w.])poutine\.([A-Za-z_]+)\.v(\d+)/gi

function isTestPath(rel) {
  return /(?:^|\/)[^/]*\.(?:test|spec)\./u.test(rel)
    || /(?:^|\/)Tests?\//u.test(rel)
    || /Tests\.swift$/u.test(rel)
    || /(?:^|\/)test_[^/]*\.py$/u.test(rel)
    || /_test\.py$/u.test(rel)
}


function maskLookalikes(line, rel) {
  let masked = line
  const blank = (re) => {
    masked = masked.replace(re, (match) => ' '.repeat(match.length))
  }
  // Refactor ratchet name, not a data migration.
  blank(/\bmigrationBaseline\b/g)
  // Move code onto the new owner. Not a reader of an older form.
  blank(/\bmigrate callers\b/gi)
  // Package name. The hyphen would let `\blegacy\b` match.
  blank(/\blegacy-modes\b/gi)
  // pdfjs-dist's Node entry. The modern build throws on the pinned Node. Not a second Poutine form.
  blank(/pdfjs-dist\/legacy\/build\/pdf\.mjs/g)
  // This check's own name (npm script, config files, test names).
  blank(/\bno-?[Cc]ompat\w*/g)
  // Index generation counter (STORE-7), not a stored form.
  blank(/\bindexVersion\b/g)
  // Restoring onto a new device (it keeps the repo id and rotates the device id), not a stored form.
  blank(/\b\w*DeviceMigration\w*/g)
  // Local binding that rejects old chat keys. A schema field is `legacyKeys:` or `.legacyKeys`.
  blank(/\b(?:const|let|var)\s+legacyKeys\b/g)
  blank(/\blegacyKeys\s*\.\s*(?:length|join|filter|map)\b/g)
  // The line says a migration does not happen.
  if (/\b(?:no migration|without migration|never migrate|must never migrate|does not migrate|do not migrate|don't migrate|not a migration)\b/i.test(line)) {
    blank(/\bmigrat\w*/gi)
  }
  // Object-mutation ratchet vocabulary (code moves, not a stored form).
  if (basename(rel) === 'audit-object-mutation-surface.mjs') {
    blank(/\bneeds-migration\b/g)
    blank(/\bmigration baseline\b/gi)
    blank(/\blegacy migration\b/gi)
  }
  // This audit's rule ids name the old forms it refuses.
  if (basename(rel) === 'audit-canonical-object-paths.mjs') {
    blank(/\b(?:legacy-(?:object-id-prefix|chat-file-prefix|object-directory)|deprecated-id-terminology)\b/g)
  }
  return masked
}

function dedupe(spans) {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end)
  const kept = []
  for (const span of sorted) {
    const prev = kept.at(-1)
    if (prev && span.start < prev.end) {
      prev.end = Math.max(prev.end, span.end)
      prev.ids.add(span.id)
      continue
    }
    kept.push({ start: span.start, end: span.end, ids: new Set([span.id]) })
  }
  return kept
}

function skipVersionBranch(rel) {
  return store7VersionFiles.has(basename(rel))
    || basename(rel) === gitIndexParser
    || rel.includes(chaosGeneration)
}

const slashCommentExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.swift'])
const hashCommentExtensions = new Set(['.py', '.yaml', '.yml', '.toml'])
const tripleDouble = '"'.repeat(3)
const tripleSingle = "'".repeat(3)

/**
 * Blanks the comments of a code file's lines, keeping string literals:
 * `//` and block comments for JS/TS/Swift, `#` for Python, YAML and TOML, and
 * Python triple-quoted docstrings (prose). JSON has no comments. A regex literal
 * is read as code, so a quote inside one can only blank to the end of that line.
 * @returns {string[]}
 */
export function blankComments(lines, ext) {
  const slash = slashCommentExtensions.has(ext)
  const hash = hashCommentExtensions.has(ext)
  if (!slash && !hash) return lines
  const out = []
  // code, block (comment), docstring (Python), or a string that spans lines
  // (a JS template literal or a Swift multi-line string), which is kept.
  let state = 'code'
  let delimiter = ''
  for (const line of lines) {
    let result = ''
    let quote = ''
    let i = 0
    while (i < line.length) {
      if (state !== 'code') {
        const end = line.indexOf(delimiter, i)
        const stop = end === -1 ? line.length : end + delimiter.length
        const piece = line.slice(i, stop)
        result += state === 'string' ? piece : ' '.repeat(piece.length)
        i = stop
        if (end !== -1) state = 'code'
        continue
      }
      const ch = line[i]
      if (quote) {
        result += ch
        if (ch === '\\') {
          result += line[i + 1] ?? ''
          i += 2
          continue
        }
        if (ch === quote) quote = ''
        i += 1
        continue
      }
      const two = line.slice(i, i + 2)
      const three = line.slice(i, i + 3)
      if ((slash && two === '//') || (hash && ch === '#')) {
        result += ' '.repeat(line.length - i)
        break
      }
      const opened = slash && two === '/*' ? ['block', '*/', 2]
        : ext === '.py' && (three === tripleDouble || three === tripleSingle) ? ['block', three, 3]
          : ext === '.swift' && three === tripleDouble ? ['string', three, 3]
            : slash && ch === '`' ? ['string', '`', 1]
              : null
      if (opened) {
        const [next, close, width] = opened
        result += next === 'string' ? line.slice(i, i + width) : ' '.repeat(width)
        i += width
        state = next
        delimiter = close
        continue
      }
      // An apostrophe after a word character in YAML/TOML prose is not a quote.
      const prose = ch === "'" && hash && ext !== '.py' && /\w/u.test(line[i - 1] ?? '')
      if ((ch === '"' || ch === "'") && !prose) quote = ch
      result += ch
      i += 1
    }
    out.push(result)
  }
  return out
}

function matchPattern(pattern, text, spans) {
  const re = new RegExp(pattern.source, pattern.flags)
  for (const match of text.matchAll(re)) {
    spans.push({ start: match.index, end: match.index + match[0].length, id: pattern.id })
  }
}

/**
 * @param {string} line the whole line
 * @param {string | null} code the line with comments blanked; null for Markdown
 */
function spansOnLine(line, code, rel, dualKinds) {
  const markdown = code === null
  const maskedLine = maskLookalikes(line, rel)
  const maskedCode = markdown ? maskedLine : maskLookalikes(code, rel)
  const spans = []
  for (const pattern of patterns) {
    if (pattern.id === 'version-branch' && skipVersionBranch(rel)) continue
    if (markdown && pattern.scope !== 'code') continue
    matchPattern(pattern, pattern.scope === 'marker' ? maskedLine : maskedCode, spans)
  }
  const formats = new RegExp(formatPattern.source, formatPattern.flags)
  for (const match of (markdown ? line : code).matchAll(formats)) {
    if (!dualKinds.has(match[1].toLowerCase())) continue
    spans.push({ start: match.index, end: match.index + match[0].length, id: 'dual-format' })
  }
  return dedupe(spans)
}

function readSources(root) {
  const files = []
  for (const { path, rel, ext } of walkRepoFiles(root, roots, { extensions, skipDirNames: extraSkipDirs })) {
    if ([...skipPaths].some((skip) => rel === skip || rel.startsWith(`${skip}/`))) continue
    if (isTestPath(rel) || rel.includes('.generated.') || selfFiles.has(rel)) continue
    let text
    try {
      text = readFileSync(path, 'utf8')
    } catch {
      // best-effort: a file that cannot be read is skipped
      continue
    }
    const lines = splitLines(text)
    files.push({ rel, lines, code: ext === '.md' ? null : blankComments(lines, ext) })
  }
  return files
}

function dualFormatKinds(files) {
  const versions = new Map()
  for (const file of files) {
    const formats = new RegExp(formatPattern.source, formatPattern.flags)
    for (const match of (file.code ?? file.lines).join('\n').matchAll(formats)) {
      const kind = match[1].toLowerCase()
      const found = versions.get(kind) ?? new Set()
      found.add(match[2])
      versions.set(kind, found)
    }
  }
  return new Set([...versions].filter(([, found]) => found.size > 1).map(([kind]) => kind))
}

/** @returns {{ file: string, count: number, ids: Record<string, number> }[]} */
export function collectCompatHits(root) {
  const files = readSources(root)
  const dualKinds = dualFormatKinds(files)
  const hits = []
  for (const file of files) {
    /** @type {Record<string, number>} */
    const ids = {}
    let count = 0
    for (const [index, line] of file.lines.entries()) {
      for (const span of spansOnLine(line, file.code?.[index] ?? null, file.rel, dualKinds)) {
        count += 1
        for (const id of span.ids) ids[id] = (ids[id] ?? 0) + 1
      }
    }
    if (count > 0) hits.push({ file: file.rel, count, ids })
  }
  hits.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  return hits
}

function readAllowlist(file) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== 'string')) {
    throw new Error('no-compat allowlist must be a JSON array of file paths')
  }
  return parsed
}

export function evaluateNoCompat(root, allowlistFile) {
  const problems = []
  const allowlist = readAllowlist(allowlistFile)
  if (allowlist.length > 0) {
    problems.push(`no-compat: the allowlist must be empty (found ${allowlist.length}: ${allowlist.join(', ')})`)
  }
  const hits = collectCompatHits(root)
  for (const hit of hits) {
    problems.push(`no-compat: second form: ${hit.file} (${hit.count})`)
    for (const [id, idCount] of Object.entries(hit.ids).sort(([a], [b]) => (a < b ? -1 : 1))) {
      problems.push(`no-compat: ${id}: ${hit.file} (${idCount})`)
    }
  }
  return { problems, total: hits.reduce((sum, hit) => sum + hit.count, 0) }
}

export function checkNoCompat(root, allowlistFile) {
  return evaluateNoCompat(root, allowlistFile).problems
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const root = argValue(argv, '--root') ?? repo
  const allowlist = argValue(argv, '--allowlist') ?? join(root, 'config/no-compat-allowlist.json')
  const { problems, total } = evaluateNoCompat(root, allowlist)
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem)
    process.exit(1)
  }
  console.log(`no-compat: allowlist empty, ${total} hits`)
}
