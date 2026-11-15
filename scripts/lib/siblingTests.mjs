/**
 * V10 `files-without-sibling-test`: production TypeScript under src, electron and shared with no
 * test beside it (`<name>.test.ts` or `<name>.test.tsx` in the same folder). Declarations, test
 * helpers (`test/`, `tests/`), fixtures and generated files are not production. The count is files
 * with real logic only: a types-only file is not counted, and neither is a path on the checked-in
 * list of files tested through another test (`config/sibling-test-covered-elsewhere.json`). That
 * list cannot be derived, so it is checked in, and it may only shrink. A new file with real logic
 * still needs a sibling test. A count that only falls, in place of a coverage percentage (cc-11).
 */
import { spawnSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'
import { splitLines } from './splitLines.mjs'
import { scriptKindFor } from './voidCalls.mjs'

/** Checked-in paths whose tests live in another file. May only shrink. */
export const coveredElsewhereListRel = 'config/sibling-test-covered-elsewhere.json'

const coveredElsewhereListPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', coveredElsewhereListRel)

/** @param {string} rel */
function isProductionSource(rel) {
  return /^(?:src|electron|shared)\/.*\.tsx?$/u.test(rel)
    && !/\.d\.ts$/u.test(rel)
    && !/\.(?:test|spec)\.tsx?$/u.test(rel)
    && !/(?:^|\/)(?:test|tests|testFixtures|__fixtures__|fixtures)\//u.test(rel)
    && !rel.includes('.generated.')
}

/** @param {ts.Node} node */
function isAmbient(node) {
  return (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient) !== 0
}

/** @param {ts.ImportDeclaration | ts.ExportDeclaration} node */
function specifierIsTypeOnly(node) {
  if (node.isTypeOnly) return true
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause
    if (!clause) return false
    if (clause.isTypeOnly) return true
    if (clause.name || (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))) return false
    const named = clause.namedBindings
    return ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly)
  }
  const clause = node.exportClause
  if (clause && ts.isNamedExports(clause)) return clause.elements.every((element) => element.isTypeOnly)
  return false
}

/**
 * One statement emits no JavaScript. Anything else, including a form this does not recognise,
 * counts as real logic so a new file is not silently dropped.
 * @param {ts.Statement} node
 */
function statementIsTypeOnly(node) {
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEmptyStatement(node)) return true
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && specifierIsTypeOnly(node)) return true
  if (isAmbient(node)) return true
  if (ts.isEnumDeclaration(node) && (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Const) !== 0) return true
  if (ts.isImportEqualsDeclaration(node)) return node.isTypeOnly === true
  if (ts.isModuleDeclaration(node)) {
    const body = node.body
    if (!body || ts.isIdentifier(body)) return true
    if (ts.isModuleBlock(body)) return body.statements.every(statementIsTypeOnly)
    return statementIsTypeOnly(body)
  }
  return false
}

/**
 * True when the file has no runtime logic: types, type-only imports and exports, ambient
 * declarations, const enums, or nothing at all.
 * @param {string} rel
 * @param {string} text
 */
export function isTypesOnlySource(rel, text) {
  const kind = scriptKindFor(rel) ?? ts.ScriptKind.TS
  const source = parsedSource(rel, text, kind)
  return source.statements.every(statementIsTypeOnly)
}

/**
 * @param {readonly (string | { rel: string, text?: string })[]} files
 * @param {{ coveredElsewhere?: readonly string[] }} [options]
 * @returns {string[]} the production files with real logic and no sibling test
 */
export function filesWithoutSiblingTest(files, options = {}) {
  const rows = files.map((file) => (typeof file === 'string' ? { rel: file, text: undefined } : file))
  const present = new Set(rows.map((row) => row.rel))
  const covered = new Set(options.coveredElsewhere ?? readCoveredElsewhereFiles(coveredElsewhereListPath))
  return rows.filter((row) => {
    if (!isProductionSource(row.rel) || covered.has(row.rel)) return false
    if (row.text !== undefined && isTypesOnlySource(row.rel, row.text)) return false
    const stem = row.rel.replace(/\.tsx?$/u, '')
    return !present.has(`${stem}.test.ts`) && !present.has(`${stem}.test.tsx`)
  }).map((row) => row.rel)
}

/** @param {string} path */
function readCoveredElsewhereFiles(path) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'))
  if (!parsed || !Array.isArray(parsed.files) || parsed.files.some((file) => typeof file !== 'string')) {
    throw new Error(`${coveredElsewhereListRel}: files must be an array of repo-relative paths`)
  }
  return parsed.files
}

/**
 * The checked-in list may only shrink, and every entry must still be real logic with no sibling
 * test. `committed` is the list at HEAD; null skips the shrink check (the list is not committed yet).
 * @param {readonly string[]} entries
 * @param {{ files: readonly { rel: string, text: string }[], committed?: readonly string[] | null }} input
 * @returns {string[]}
 */
export function coveredElsewhereProblems(entries, { files, committed = null }) {
  const problems = []
  const sorted = [...entries].toSorted((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  if (entries.some((entry, index) => entry !== sorted[index])) problems.push('covered-elsewhere list is not sorted')
  if (new Set(entries).size !== entries.length) problems.push('covered-elsewhere list has a duplicate')
  const textOf = new Map(files.map((file) => [file.rel, file.text]))
  const present = new Set(files.map((file) => file.rel))
  for (const entry of entries) {
    if (!isProductionSource(entry)) {
      problems.push(`${entry}: not a production source file`)
      continue
    }
    if (!textOf.has(entry)) {
      problems.push(`${entry}: not in the scan; remove it`)
      continue
    }
    const stem = entry.replace(/\.tsx?$/u, '')
    if (present.has(`${stem}.test.ts`) || present.has(`${stem}.test.tsx`)) problems.push(`${entry}: has a sibling test; remove it`)
    if (isTypesOnlySource(entry, textOf.get(entry) ?? '')) problems.push(`${entry}: types-only; the counter already skips it; remove it`)
  }
  if (committed) {
    const allowed = new Set(committed)
    for (const entry of entries) {
      if (!allowed.has(entry)) problems.push(`${entry}: the covered-elsewhere list may only shrink`)
    }
  }
  return problems
}

/**
 * @param {string} [root]
 * @returns {string[]}
 */
export function repoCoveredElsewhereProblems(root = process.cwd()) {
  const listPath = join(root, coveredElsewhereListRel)
  const entries = readCoveredElsewhereFiles(listPath)
  /** @type {{ rel: string, text: string }[]} */
  const files = []
  for (const entry of entries) {
    const absolute = join(root, entry)
    if (!existsSync(absolute)) continue
    files.push({ rel: entry, text: readFileSync(absolute, 'utf8') })
    const stem = entry.replace(/\.tsx?$/u, '')
    for (const suffix of ['.test.ts', '.test.tsx']) {
      const sibling = `${stem}${suffix}`
      if (existsSync(join(root, sibling))) files.push({ rel: sibling, text: '' })
    }
  }
  const shown = spawnSync(gitBin, ['show', `HEAD:${coveredElsewhereListRel}`], { cwd: root, encoding: 'utf8' })
  /** @type {string[] | null} */
  let committed = null
  if (shown.status === 0) committed = readCoveredElsewhereFilesFromText(shown.stdout)
  else if (!/does not exist|exists on disk, but not in/u.test(shown.stderr ?? '')) {
    return [`covered-elsewhere: cannot read the committed list (${splitLines(shown.stderr ?? '')[0]})`]
  }
  return coveredElsewhereProblems(entries, { files, committed })
}

/** @param {string} text */
function readCoveredElsewhereFilesFromText(text) {
  const parsed = JSON.parse(text)
  if (!parsed || !Array.isArray(parsed.files)) throw new Error(`${coveredElsewhereListRel}: files must be an array of repo-relative paths`)
  return parsed.files
}
