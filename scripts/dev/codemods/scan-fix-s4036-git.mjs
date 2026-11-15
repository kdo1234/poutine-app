#!/usr/bin/env node
/**
 * SCAN-FIX javascript:S4036: a script spawn of the bare command `git`
 * takes `gitBin` (`/usr/bin/git`) instead of searching PATH. Argument
 * lists and options stay. A plain `execSync('git …')` or `exec('git …')`
 * with no shell syntax becomes `execFileSync` / `execFile` and the same
 * arguments. Other programs stay. Dry run by default; `--write` applies.
 *
 *   node scripts/dev/codemods/scan-fix-s4036-git.mjs
 *   node scripts/dev/codemods/scan-fix-s4036-git.mjs --write
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const callers = new Set(['execFileSync', 'execFile', 'spawnSync', 'spawn', 'execSync', 'exec'])
const shellCaller = { execSync: 'execFileSync', exec: 'execFile' }
const skipDirs = new Set(['node_modules', 'dist', 'out', 'coverage', '.git', 'public', 'DerivedData', 'build', '.codex'])
const sourceExt = new Set(['.js', '.mjs', '.cjs', '.jsx'])

/** Already on gitBin, or not this slice. The walker does not edit these. */
export const protectedFiles = new Set([
  'scripts/check-public-export.mjs',
  'scripts/dev/cfg-proof.mjs',
  'scripts/dev/codemods/41-c1-openai-compatible.mjs',
  'scripts/dev/codemods/scan-fix-s4036-git.mjs',
  'scripts/dev/codemods/scan-fix-s4036-git.test.mjs',
  'scripts/dev/deny-guard.mjs',
  'scripts/release-mac.mjs',
  'scripts/lib/thirdPartyNotices.mjs',
  'scripts/dev/slow-tests.mjs',
  'scripts/lib/runWithTimeout.test.mjs',
  'scripts/git-hooks/commit-msg',
])

/**
 * @param {string} rel repo-relative path of the file that will import gitBin
 */
export function gitBinSpecifier(rel) {
  let spec = relative(dirname(rel), 'scripts/lib/gitBin.mjs').split('\\').join('/')
  if (!spec.startsWith('.')) spec = `./${spec}`
  return spec
}

/**
 * @param {string} rel
 */
function scriptKind(rel) {
  if (rel.endsWith('.jsx')) return ts.ScriptKind.JSX
  if (rel.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (rel.endsWith('.ts')) return ts.ScriptKind.TS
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
 * @param {ts.Expression} node
 */
function gitLiteral(node) {
  const inner = unwrap(node)
  if (!ts.isStringLiteral(inner) && !ts.isNoSubstitutionTemplateLiteral(inner)) return null
  return inner.text === 'git' ? inner : null
}

/**
 * A shell command that is only `git` and plain arguments, or null when it
 * must stay (shell syntax, quotes, globs).
 * @param {ts.Expression} node
 */
function plainGitShell(node) {
  const inner = unwrap(node)
  if (!ts.isStringLiteral(inner) && !ts.isNoSubstitutionTemplateLiteral(inner)) return null
  const value = inner.text
  if (!/^git(?:\s|$)/u.test(value)) return null
  if (/[|&;<>`$\\*?"'~\n]/u.test(value)) return null
  const parts = value.split(/\s+/u).filter(Boolean)
  if (parts[0] !== 'git' || parts.some((part) => !/^[\w./:@%+=,~-]+$/u.test(part))) return null
  return parts.slice(1)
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
 * @param {string} rel
 * @param {ts.SourceFile} sf
 */
function fixChildProcessImport(text, sf) {
  const used = new Set()
  /** @param {ts.Node} node */
  function visit(node) {
    if (ts.isImportDeclaration(node)) return
    if (ts.isIdentifier(node)) used.add(node.text)
    ts.forEachChild(node, visit)
  }
  for (const stmt of sf.statements) visit(stmt)
  /** @type {{ start: number, end: number, text: string }[]} */
  const edits = []
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause?.namedBindings) continue
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue
    if (stmt.moduleSpecifier.text !== 'node:child_process' && stmt.moduleSpecifier.text !== 'child_process') continue
    const named = stmt.importClause.namedBindings
    if (!ts.isNamedImports(named)) continue
    const kept = []
    const locals = new Set()
    let changed = false
    for (const element of named.elements) {
      const imported = (element.propertyName ?? element.name).text
      const local = element.name.text
      const next = shellCaller[imported]
      if (next && !used.has(local) && used.has(next)) {
        changed = true
        continue
      }
      kept.push(text.slice(element.getStart(sf), element.end))
      locals.add(local)
    }
    for (const name of ['execFileSync', 'execFile']) {
      if (used.has(name) && !locals.has(name)) {
        kept.push(name)
        changed = true
      }
    }
    if (changed) edits.push({ start: named.getStart(sf), end: named.end, text: `{ ${kept.join(', ')} }` })
  }
  return edits.length ? applyEdits(text, edits) : text
}

/**
 * @param {string} text
 * @param {string} rel
 */
function addGitBinImport(text, rel) {
  const sf = parse(text, rel)
  let used = false
  let imported = false
  /** @param {ts.Node} node */
  function visit(node) {
    if (ts.isIdentifier(node) && node.text === 'gitBin') used = true
    ts.forEachChild(node, visit)
  }
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) {
      visit(stmt)
      continue
    }
    const named = stmt.importClause?.namedBindings
    if (named && ts.isNamedImports(named) && named.elements.some((element) => element.name.text === 'gitBin')) imported = true
  }
  if (!used || imported) return text
  let at = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0
  let quote = "'"
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    at = stmt.end
    const specStart = stmt.moduleSpecifier.getStart(sf)
    if (text[specStart] === '"' || text[specStart] === "'") quote = text[specStart]
    if (stmt.moduleSpecifier.text === 'node:child_process' || stmt.moduleSpecifier.text === 'child_process') break
  }
  const line = `import { gitBin } from ${quote}${gitBinSpecifier(rel)}${quote}`
  const prefix = at === 0 ? '' : '\n'
  const suffix = at === 0 && !text.startsWith('\n') ? '\n' : ''
  return `${text.slice(0, at)}${prefix}${line}${suffix}${text.slice(at)}`
}

/**
 * Rewrite bare `git` program arguments in `text`. `rel` is the repo-relative
 * path, used for the gitBin import and for parse errors.
 * @param {string} text
 * @param {string} rel
 */
export function rewriteGitCalls(text, rel) {
  const sf = parse(text, rel)
  if (sf.parseDiagnostics?.length) {
    const diag = sf.parseDiagnostics[0]
    const line = diag.start == null ? 1 : sf.getLineAndCharacterOfPosition(diag.start).line + 1
    return { text, replacements: 0, unclassified: [`${rel}:${line} parse error`] }
  }
  /** @type {{ start: number, end: number, text: string }[]} */
  const edits = []
  /** @type {string[]} */
  const unclassified = []
  /** @param {ts.Node} node */
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const info = ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)
        ? { name: ts.isIdentifier(callee) ? callee.text : callee.name.text, start: ts.isIdentifier(callee) ? callee.getStart(sf) : callee.name.getStart(sf), end: ts.isIdentifier(callee) ? callee.end : callee.name.end }
        : null
      const arg0 = node.arguments[0]
      if (info && callers.has(info.name) && arg0) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
        if (gitLiteral(arg0)) {
          edits.push({ start: arg0.getStart(sf), end: arg0.end, text: 'gitBin' })
        } else if (shellCaller[info.name]) {
          const args = plainGitShell(arg0)
          if (args) {
            const list = args.map((arg) => `'${arg}'`).join(', ')
            edits.push({ start: info.start, end: info.end, text: shellCaller[info.name] })
            edits.push({ start: arg0.getStart(sf), end: arg0.end, text: `gitBin, [${list}]` })
          } else {
            const raw = text.slice(arg0.getStart(sf), arg0.end)
            if (/\bgit\b/u.test(raw)) unclassified.push(`${rel}:${line} ${raw.slice(0, 80)}`)
          }
        } else {
          const raw = text.slice(arg0.getStart(sf), arg0.end)
          if (/(^|[^.\w])git([^.\w]|$)/u.test(raw)) unclassified.push(`${rel}:${line} ${raw.slice(0, 80)}`)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (edits.length === 0) return { text, replacements: 0, unclassified }
  let next = applyEdits(text, edits)
  next = fixChildProcessImport(next, parse(next, rel))
  next = addGitBinImport(next, rel)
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
    if (!text.includes('git')) continue
    const rewritten = rewriteGitCalls(text, rel)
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
  console.log(`git calls: ${calls}`)
  console.log(`files: ${files.length}`)
  console.log(`unclassified: ${unclassified.length}`)
  console.log(`protected: ${protectedHits.length}`)
  for (const line of files) console.log(line)
  for (const line of unclassified) console.log(`unclassified ${line}`)
  for (const line of protectedHits) console.log(`protected ${line}`)
  console.log(write ? 'wrote' : 'dry-run')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
