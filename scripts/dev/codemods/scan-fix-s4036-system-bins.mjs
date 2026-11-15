#!/usr/bin/env node
/**
 * SCAN-FIX javascript:S4036: a script spawn of a bare macOS system program
 * takes the binding in scripts/lib/systemBins.mjs instead of searching PATH.
 * Argument lists and options stay. Only an executable argument that is exactly
 * that bare name is rewritten (execFileSync, execFile, spawn, spawnSync,
 * execSync, exec). Other programs, shell command strings, and local helpers
 * such as run() stay. Dry run by default; --write applies.
 *
 *   node scripts/dev/codemods/scan-fix-s4036-system-bins.mjs
 *   node scripts/dev/codemods/scan-fix-s4036-system-bins.mjs --write
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { systemBinBinding } from '../../lib/systemBins.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const callers = new Set(['execFileSync', 'execFile', 'spawnSync', 'spawn', 'execSync', 'exec'])
const skipDirs = new Set(['node_modules', 'dist', 'out', 'coverage', '.git', 'public', 'DerivedData', 'build', '.codex'])
const sourceExt = new Set(['.js', '.mjs', '.cjs', '.jsx'])

/** The walker does not edit these. */
export const protectedFiles = new Set([
  'scripts/check-public-export.mjs',
  'scripts/dev/cfg-proof.mjs',
  'scripts/dev/codemods/41-c1-openai-compatible.mjs',
  'scripts/dev/codemods/scan-fix-s4036-system-bins.mjs',
  'scripts/dev/codemods/scan-fix-s4036-system-bins.test.mjs',
  'scripts/dev/deny-guard.mjs',
  'scripts/dev/slow-tests.mjs',
  'scripts/git-hooks/commit-msg',
  'scripts/lib/runWithTimeout.test.mjs',
  'scripts/lib/systemBins.mjs',
  'scripts/lib/systemBins.test.mjs',
  'scripts/lib/thirdPartyNotices.mjs',
  'scripts/release-mac.mjs',
])

/**
 * @param {string} rel repo-relative path of the file that will import systemBins
 */
export function systemBinSpecifier(rel) {
  let spec = relative(dirname(rel), 'scripts/lib/systemBins.mjs').split('\\').join('/')
  if (!spec.startsWith('.')) spec = `./${spec}`
  return spec
}

/**
 * @param {string} rel
 */
function scriptKind(rel) {
  if (rel.endsWith('.jsx')) return ts.ScriptKind.JSX
  return ts.ScriptKind.JS
}

/**
 * @param {string} text
 * @param {string} rel
 */
function parse(text, rel) {
  return ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, scriptKind(rel))
}

/**
 * @param {ts.Expression} node
 */
function unwrap(node) {
  let current = node
  while (ts.isParenthesizedExpression(current)) current = current.expression
  return current
}

/**
 * The bare command name when the executable argument is exactly that name.
 * @param {ts.Expression} node
 */
function bareCommand(node) {
  const inner = unwrap(node)
  if (!ts.isStringLiteral(inner) && !ts.isNoSubstitutionTemplateLiteral(inner)) return null
  return Object.hasOwn(systemBinBinding, inner.text) ? inner.text : null
}

/**
 * @param {string} text
 * @param {{ start: number, end: number, text: string }[]} edits
 */
function applyEdits(text, edits) {
  const ordered = [...edits].sort((left, right) => right.start - left.start || right.end - left.end)
  let out = text
  let floor = text.length
  for (const edit of ordered) {
    if (edit.start < 0 || edit.end > out.length || edit.start > edit.end || edit.end > floor) {
      throw new Error(`overlapping edit ${edit.start}-${edit.end}`)
    }
    out = `${out.slice(0, edit.start)}${edit.text}${out.slice(edit.end)}`
    floor = edit.start
  }
  return out
}

/**
 * @param {string} text
 * @param {ts.Node} stmt
 * @param {ts.SourceFile} sf
 */
function quoteOf(text, stmt, sf) {
  const specStart = stmt.moduleSpecifier.getStart(sf)
  const quote = text[specStart]
  return quote === '"' || quote === "'" ? quote : "'"
}

/**
 * @param {string} text
 * @param {string} rel
 * @param {Set<string>} ids
 */
function addSystemBinImport(text, rel, ids) {
  if (ids.size === 0) return text
  const sf = parse(text, rel)
  const spec = systemBinSpecifier(rel)
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    if (stmt.moduleSpecifier.text !== spec) continue
    const named = stmt.importClause?.namedBindings
    if (!named || !ts.isNamedImports(named)) return text
    const have = named.elements.map((element) => element.name.text)
    const merged = [...new Set([...have, ...ids])].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
    if (merged.length === have.length && merged.every((name, index) => name === have[index])) return text
    return `${text.slice(0, named.getStart(sf))}{ ${merged.join(', ')} }${text.slice(named.end)}`
  }
  let at = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0
  let quote = "'"
  let semi = false
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    at = stmt.end
    quote = quoteOf(text, stmt, sf)
    semi = text[stmt.end - 1] === ';'
    if (stmt.moduleSpecifier.text === 'node:child_process' || stmt.moduleSpecifier.text === 'child_process') break
  }
  const line = `import { ${[...ids].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join(', ')} } from ${quote}${spec}${quote}${semi ? ';' : ''}`
  const prefix = at === 0 ? '' : '\n'
  const suffix = at === 0 && text.length > 0 && !text.startsWith('\n') ? '\n' : ''
  return `${text.slice(0, at)}${prefix}${line}${suffix}${text.slice(at)}`
}

/**
 * Rewrite bare system-program arguments in `text`. `rel` is the repo-relative path.
 * @param {string} text
 * @param {string} rel
 */
export function rewriteSystemBinCalls(text, rel) {
  const sf = parse(text, rel)
  if (sf.parseDiagnostics?.length) {
    const diag = sf.parseDiagnostics[0]
    const line = diag.start == null ? 1 : sf.getLineAndCharacterOfPosition(diag.start).line + 1
    return { text, replacements: 0, unclassified: [`${rel}:${line} parse error`] }
  }
  /** @type {{ start: number, end: number, text: string }[]} */
  const edits = []
  /** @type {Set<string>} */
  const ids = new Set()
  /** @type {string[]} */
  const unclassified = []
  /** @param {ts.Node} node */
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null
      const arg0 = node.arguments[0]
      if (name && callers.has(name) && arg0) {
        const command = bareCommand(arg0)
        if (command) {
          edits.push({ start: arg0.getStart(sf), end: arg0.end, text: systemBinBinding[command] })
          ids.add(systemBinBinding[command])
        } else if (callers.has(name) && (name === 'execSync' || name === 'exec')) {
          const inner = unwrap(arg0)
          if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
            const head = inner.text.split(/\s+/u)[0]
            if (Object.hasOwn(systemBinBinding, head) && inner.text !== head) {
              const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
              unclassified.push(`${rel}:${line} ${inner.text.slice(0, 80)}`)
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (edits.length === 0) return { text, replacements: 0, unclassified }
  let next = applyEdits(text, edits)
  next = addSystemBinImport(next, rel, ids)
  if (!next.includes('systemBins.mjs')) throw new Error(`missing systemBins import in ${rel}`)
  return { text: next, replacements: edits.length, unclassified }
}

/**
 * @param {string} dir
 * @param {string[]} out
 */
function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (skipDirs.has(name)) continue
    const path = join(dir, name)
    const st = statSync(path)
    if (st.isDirectory()) walk(path, out)
    else {
      const dot = name.lastIndexOf('.')
      if (dot >= 0 && sourceExt.has(name.slice(dot))) out.push(path)
    }
  }
  return out
}

function main() {
  const write = process.argv.includes('--write')
  /** @type {string[]} */
  const files = []
  /** @type {string[]} */
  const protectedHits = []
  /** @type {string[]} */
  const unclassified = []
  let calls = 0
  for (const path of walk(repoRoot, [])) {
    const rel = relative(repoRoot, path)
    const text = readFileSync(path, 'utf8')
    const rewritten = rewriteSystemBinCalls(text, rel)
    if (rewritten.replacements === 0 && rewritten.unclassified.length === 0) continue
    if (protectedFiles.has(rel)) {
      if (rewritten.replacements > 0) protectedHits.push(`${rel} ${rewritten.replacements}`)
      continue
    }
    calls += rewritten.replacements
    unclassified.push(...rewritten.unclassified)
    if (rewritten.replacements > 0) {
      files.push(`${rel} ${rewritten.replacements}`)
      if (write && rewritten.text !== text) writeFileSync(path, rewritten.text)
    }
  }
  files.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  console.log(`system bin calls: ${calls}`)
  console.log(`files: ${files.length}`)
  console.log(`unclassified: ${unclassified.length}`)
  console.log(`protected: ${protectedHits.length}`)
  for (const line of files) console.log(line)
  for (const line of unclassified) console.log(`unclassified ${line}`)
  for (const line of protectedHits) console.log(`protected ${line}`)
  console.log(write ? 'wrote' : 'dry-run')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
