// Tests that walk a repo directory (readdir, the source-file scanner, `git ls-files`) read every
// file under it. `vitest related` follows imports and the gate's path match follows named files,
// so neither finds such a test for a new, moved or edited file there: a guard that scans
// `electron/` for lazy native requires, or `src/config` JSON for old object ids, then fails only
// at merge. The gate selects a walking test for any change under a repo directory its text names
// as a path ('electron' passed to sourceFiles, 'ios/App/App/App'). A quoted word that only happens
// to equal a directory (`assets`, `config`, `components` in a temp folder or a git subcommand)
// does not. Pure: scripts/gate.mjs supplies the files.
import { markdownTextLines } from '../../src/domain/markdownLineEndings.ts'

/** A call that lists a directory: the test reads files it does not name. */
const walkNames = 'readdirSync|readdir|opendirSync|globSync|readScannedFiles|sourceFiles|sourceFilesUnder|walkRepoFiles'
const walkCall = new RegExp(String.raw`\b(?:${walkNames})\s*\(|\bls-files\b`, 'u')
/** The same calls as a `git grep -E` pattern, to find the candidate tests without reading every test. */
export const walkCallGrepPattern = String.raw`(${walkNames})[[:space:]]*\(|ls-files`
const walkCallGlobal = new RegExp(String.raw`\b(?:${walkNames})\s*\(`, 'gu')
const pathLiteral = /(['"`])([\w.@-]+(?:\/[\w.@-]+)*)\/?\1/gu

/** Every directory that holds a tracked file, from `git ls-files` output. */
export function repoDirectories(trackedFiles) {
  const directories = new Set()
  for (const file of trackedFiles) {
    const parts = file.split('/')
    for (let end = 1; end < parts.length; end += 1) directories.add(parts.slice(0, end).join('/'))
  }
  return directories
}

const skipKey = /\b(?:skip\w*|exclude\w*|ignore\w*)\s*:\s*[A-Za-z_][\w]*/g
const bindingDecl = /(?:const|let|var)\s+([A-Za-z_][\w]*)\s*=\s*(\[[\s\S]{0,500}?\]|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/g

/** The argument list of one call, from the `(` at `openIndex`. */
function argumentSpan(text, openIndex) {
  let depth = 0
  let quote = ''
  const end = Math.min(text.length, openIndex + 800)
  for (let index = openIndex; index < end; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === '\\') { index += 1; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return { start: openIndex, end: index }
    }
  }
  return { start: openIndex, end }
}

/** Argument lists of directory walks, excluding a walk of a temp directory. */
function walkArgSpans(text) {
  const spans = []
  for (const match of text.matchAll(walkCallGlobal)) {
    const span = argumentSpan(text, match.index + match[0].length - 1)
    if (!/\b(?:mkdtempSync|mkdtemp|tmpdir)\b/u.test(text.slice(span.start, span.end))) spans.push(span)
  }
  return spans
}

/** Identifiers a walk receives as paths, not as a skip or exclude option. */
function pathIdents(spanText) {
  const cleaned = spanText.replace(skipKey, '')
  return [...cleaned.matchAll(/\b[A-Za-z_][\w]*/g)].map((match) => match[0])
}

/** `name = 'dir'` and `name = ['dir', ...]` in `text`. */
function bindings(text) {
  const map = new Map()
  for (const match of text.matchAll(bindingDecl)) {
    pathLiteral.lastIndex = 0
    map.set(match[1], [...match[2].matchAll(pathLiteral)].map((literal) => literal[2]))
  }
  return map
}

/**
 * The repo directories a walking test names; none when the test lists no directory.
 * A single-segment name (`assets`, `config`, `components`) counts only as a path: an argument
 * of a walk, a binding that walk receives, or an `ls-files` pathspec. A quoted word that merely
 * equals a repo directory does not. A literal that contains `/` is a path on its own.
 */
export function scannedRoots(text, directories) {
  if (!walkCall.test(text)) return []
  const acceptedSingle = new Set()
  const bound = bindings(text)
  for (const span of walkArgSpans(text)) {
    const slice = text.slice(span.start, span.end)
    for (const match of slice.matchAll(pathLiteral)) if (!match[2].includes('/')) acceptedSingle.add(match[2])
    for (const name of pathIdents(slice)) {
      for (const literal of bound.get(name) ?? []) if (!literal.includes('/')) acceptedSingle.add(literal)
    }
  }
  for (const line of markdownTextLines(text)) {
    if (!/\bls-files\b/u.test(line)) continue
    for (const match of line.matchAll(pathLiteral)) if (!match[2].includes('/')) acceptedSingle.add(match[2])
  }
  const roots = new Set()
  for (const match of text.matchAll(pathLiteral)) {
    const literal = match[2]
    if (!directories.has(literal)) continue
    if (literal.includes('/') || acceptedSingle.has(literal)) roots.add(literal)
  }
  return [...roots].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/** True when a change to `file` is under one of `roots`. */
export function underScannedRoot(file, roots) {
  return roots.some((dir) => file.startsWith(`${dir}/`))
}

/** The tests whose `rootsOf` text names a directory holding one of `changed`. */
function testsReading(changed, tests, directories, rootsOf) {
  return tests
    .filter((test) => {
      const roots = rootsOf(test.text, directories)
      return roots.length > 0 && changed.some((file) => underScannedRoot(file, roots))
    })
    .map((test) => test.path)
    .sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/** The tests (`[{ path, text }]`) that walk a directory holding one of `changed`. */
export function treeScanTestsFor(changed, tests, directories) {
  return testsReading(changed, tests, directories, scannedRoots)
}

/** A read whose path is built, not a walk. `git grep -E` uses this to find the candidate tests. */
const readNames = 'readFileSync|readFile|existsSync|statSync|lstatSync|openSync|accessSync'
const readCallGlobal = new RegExp(String.raw`\b(?:${readNames})\s*\(`, 'gu')
export const computedReadGrepPattern = 'join[[:space:]]*\\((repoRoot|repo|process\\.cwd)|(readFileSync|existsSync|statSync)[[:space:]]*\\(`'

/** Top-level comma-separated arguments, quotes and nested calls included. */
function topLevelArgs(inner) {
  const args = []
  let start = 0
  let depth = 0
  let quote = ''
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index]
    if (quote) {
      if (char === '\\') { index += 1; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue }
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === ',' && depth === 0) {
      args.push(inner.slice(start, index).trim())
      start = index + 1
    }
  }
  const last = inner.slice(start).trim()
  if (last) args.push(last)
  return args
}

/** The directory before a final computed segment, or null when the hole is not last. */
function templateDirectory(body) {
  const hole = body.indexOf('${')
  if (hole === -1) return null
  const after = body.slice(body.indexOf('}', hole) + 1)
  if (after.includes('/')) return null
  const prefix = body.slice(0, hole).replace(/\/$/u, '')
  return prefix || null
}

/**
 * The repo directory `join` reads a computed path under, from the repo root. A full literal
 * path, a temp directory, or a dynamic segment before the last one is not that read.
 */
function computedJoinDirectory(args, directories) {
  const first = args[0]?.replace(/\s+/gu, '') ?? ''
  if (first !== 'repoRoot' && first !== 'repo' && first !== 'process.cwd()') return null
  let dir = ''
  let dynamic = false
  for (const arg of args.slice(1)) {
    const quoted = arg.match(/^(['"])([\w.@/-]*)\1$/u)
    if (quoted) {
      if (dynamic) return null
      const part = quoted[2].replace(/^\/|\/$/gu, '')
      if (part) dir = dir ? `${dir}/${part}` : part
      continue
    }
    const ticked = arg.match(/^`([^`\\]*)`$/u)
    if (ticked && ticked[1].includes('${')) {
      const prefix = templateDirectory(ticked[1])
      if (prefix === null || dynamic) return null
      if (prefix) dir = dir ? `${dir}/${prefix}` : prefix
      dynamic = true
      continue
    }
    if (dynamic) return null
    dynamic = true
  }
  return dynamic && directories.has(dir) ? dir : null
}

/**
 * Repo directories a test reads with a computed path (`join(repoRoot, 'dir', name)`,
 * `` `dir/${name}` ``). A literal path stays with the path-name match.
 */
export function computedReadRoots(text, directories) {
  const roots = new Set()
  for (const match of text.matchAll(readCallGlobal)) {
    const span = argumentSpan(text, match.index + match[0].length - 1)
    const slice = text.slice(span.start, span.end)
    if (/\b(?:mkdtempSync|mkdtemp|tmpdir)\b/u.test(slice)) continue
    for (const template of slice.matchAll(/`([^`\\]*)`/gu)) {
      const prefix = templateDirectory(template[1])
      if (prefix && directories.has(prefix)) roots.add(prefix)
    }
    for (const joinMatch of slice.matchAll(/\bjoin\s*\(/gu)) {
      const joinSpan = argumentSpan(slice, joinMatch.index + joinMatch[0].length - 1)
      const inner = slice.slice(joinSpan.start + 1, joinSpan.end)
      const dir = computedJoinDirectory(topLevelArgs(inner), directories)
      if (dir) roots.add(dir)
    }
  }
  return [...roots].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/** The tests (`[{ path, text }]`) that read a computed path under a directory holding one of `changed`. */
export function computedReadTestsFor(changed, tests, directories) {
  return testsReading(changed, tests, directories, computedReadRoots)
}
