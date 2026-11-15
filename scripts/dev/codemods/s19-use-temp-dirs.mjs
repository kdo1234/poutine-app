// One-shot: test files that call mkdtemp on the OS temp directory use useTempDirs
// (src/test/tempDirs.ts). Production scratch (electron/main.ts, the learn kernel,
// the sandbox broker, agent scratch) is not a test file and is left alone.
// Existing rm/finally stays, so a directory still disappears when the test removed it;
// useTempDirs({ until: 'all' }) removes it at the end if that cleanup did not run.
// Run from the repo root: node scripts/dev/codemods/s19-use-temp-dirs.mjs --write
import { createRequire } from 'node:module'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const ts = createRequire(import.meta.url)('typescript')
const roots = ['src', 'electron', 'tests', 'scripts']

export function isTestFile(file) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file)
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (isTestFile(path) && !path.endsWith(`${join('tests', 'electron')}`)) out.push(path)
  }
  return out
}

function testFiles() {
  return roots.flatMap((root) => walk(root, []))
}

function calleeName(node) {
  if (ts.isIdentifier(node)) return node.text
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  return null
}

function isTmpdir(node) {
  return ts.isCallExpression(node) && calleeName(node.expression) === 'tmpdir' && node.arguments.length === 0
}

/** The prefix expression of join(tmpdir(), prefix), or null when this is not that call. */
function tmpdirPrefix(node, sourceFile) {
  if (!ts.isCallExpression(node) || calleeName(node.expression) !== 'join' || node.arguments.length !== 2) return null
  if (!isTmpdir(node.arguments[0])) return null
  return node.arguments[1].getText(sourceFile)
}

function sourceOf(text, file) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.mjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
}

function isImportedName(node) {
  const parent = node.parent
  return ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)
}

function identifierUses(text, file, name) {
  const sourceFile = sourceOf(text, file)
  let count = 0
  function visit(node) {
    if (ts.isIdentifier(node) && node.text === name && !isImportedName(node)) count += 1
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return count
}

function mkdtempSpans(text, file) {
  const sourceFile = sourceOf(text, file)
  const spans = []
  let skipped = null
  function visit(node) {
    if (skipped) return
    if (ts.isCallExpression(node) && (calleeName(node.expression) === 'mkdtemp' || calleeName(node.expression) === 'mkdtempSync')) {
      const prefix = node.arguments.length === 1 ? tmpdirPrefix(node.arguments[0], sourceFile) : null
      if (!prefix) skipped = 'a mkdtemp call is not join(tmpdir(), prefix)'
      else spans.push({ start: node.getStart(sourceFile), end: node.getEnd(), prefix })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return skipped ? { skipped } : { spans }
}

function importPath(file) {
  let rel = relative(dirname(file), 'src/test/tempDirs').replaceAll('\\', '/')
  if (!rel.startsWith('.')) rel = `./${rel}`
  return file.endsWith('.mjs') ? `${rel}.ts` : rel
}

function bindingName(text) {
  return /\bconst temp = useTempDirs\(/u.test(text) ? 'keptTemp' : 'temp'
}

// A `^import` line match lands inside a multiline import. Use the end of the last import declaration.
function endOfImportBlock(text, file) {
  const sourceFile = sourceOf(text, file)
  let end = 0
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) {
      if (end) break
      continue
    }
    end = statement.getEnd()
  }
  return end
}

function insertAfter(text, at, block) {
  let pos = at
  if (text[pos] === '\r') pos += 1
  if (text[pos] === '\n') pos += 1
  return `${text.slice(0, pos)}${block}${text.slice(pos)}`
}

function insertHelper(text, file, binding) {
  const from = `'${importPath(file)}'`
  const statement = `const ${binding} = useTempDirs('poutine-', { until: 'all' })\n`
  const named = new RegExp(`import\\s*\\{([^}]+)\\}\\s*from\\s*${from.replaceAll('/', '\\/')}`)
  const namedMatch = named.exec(text)
  if (namedMatch && !namedMatch[1].includes('useTempDirs')) {
    text = text.replace(named, `import { useTempDirs,${namedMatch[1]}} from ${from}`)
  } else if (!namedMatch && !text.includes(`from ${from}`)) {
    text = insertAfter(text, endOfImportBlock(text, file), `import { useTempDirs } from ${from}\n`)
  }
  if (!new RegExp(`\\bconst ${binding} = useTempDirs\\(`).test(text)) {
    text = insertAfter(text, endOfImportBlock(text, file), `\n${statement}`)
  }
  return text
}

function dropUnusedNamed(text, file, name) {
  if (identifierUses(text, file, name) > 0) return text
  return text.replace(/import\s*\{([^}]+)\}\s*from\s*(['"][^'"]+['"])/g, (full, inner, from) => {
    const parts = inner.split(',').map((part) => part.trim()).filter(Boolean)
    const kept = parts.filter((part) => {
      const bare = part.split(/\s+as\s+/u).pop().replace(/^type\s+/u, '').trim()
      return bare !== name
    })
    if (kept.length === parts.length) return full
    if (kept.length === 0) return ''
    return `import { ${kept.join(', ')} } from ${from}`
  })
}

function dropUnusedDefault(text, file, name) {
  if (identifierUses(text, file, name) > 0) return text
  return text.replace(new RegExp(`import\\s+${name}\\s+from\\s+['"][^'"]+['"];?\\r?\\n`, 'u'), '')
}

const hookDisable = '// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook\n'

// rules-of-hooks treats a top-level useTempDirs() as a React hook. The call stays at the top of the file.
function allowTopLevelUseTempDirs(text, file) {
  // scripts/*.mjs are linted without react-hooks, so a disable comment for that rule is itself an error.
  if (file.endsWith('.mjs')) return text.replaceAll(hookDisable, '')
  const sourceFile = sourceOf(text, file)
  const at = []
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue
    const callsUseTempDirs = statement.declarationList.declarations.some((decl) => {
      const init = decl.initializer
      return init && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'useTempDirs'
    })
    if (!callsUseTempDirs) continue
    const start = statement.getStart(sourceFile)
    const lineStart = text.lastIndexOf('\n', start - 1) + 1
    const prevEnd = lineStart === 0 ? 0 : lineStart - 1
    const prevStart = text.lastIndexOf('\n', prevEnd - 1) + 1
    if (text.slice(prevStart, lineStart).includes('react-hooks/rules-of-hooks')) continue
    at.push(lineStart)
  }
  let next = text
  for (const pos of at.sort((a, b) => b - a)) next = `${next.slice(0, pos)}${hookDisable}${next.slice(pos)}`
  return next
}

function polish(text, file) {
  let next = allowTopLevelUseTempDirs(text, file)
  next = dropUnusedNamed(next, file, 'join')
  next = dropUnusedDefault(next, file, 'os')
  return next
}

/** Rewrites one test file's source. `{ skipped }` when a call is not the temp-dir shape. */
export function rewriteTempDirs(text, file) {
  if (text.includes('@playwright/test')) return { skipped: 'playwright' }
  if (!text.includes('vitest') && !text.includes('mkdtemp') && !text.includes('useTempDirs')) return { text, changed: false }
  const found = mkdtempSpans(text, file)
  if (found.skipped) return { skipped: found.skipped }
  let next = text
  if (found.spans.length > 0) {
    const binding = bindingName(next)
    for (const span of [...found.spans].sort((a, b) => b.start - a.start)) {
      next = `${next.slice(0, span.start)}${binding}.make(${span.prefix})${next.slice(span.end)}`
    }
    next = insertHelper(next, file, binding)
    for (const name of ['mkdtempSync', 'mkdtemp', 'tmpdir']) next = dropUnusedNamed(next, file, name)
  }
  if (found.spans.length > 0 || next.includes('useTempDirs(')) next = polish(next, file)
  return { text: next, changed: next !== text }
}

export function rewriteSupportHelper(text, file) {
  if (!text.includes('tempDirsRemovedAfterEach')) return { text, changed: false }
  const from = `'${importPath(file)}'`
  let next = text.replace(/import\s*\{([^}]+)\}\s*from\s*['"][^'"]*tempDirs(?:\.ts)?['"]/u, (full, inner) => {
    const parts = inner.split(',').map((part) => part.trim()).filter((part) => part && part !== 'tempDirsRemovedAfterEach')
    parts.unshift('useTempDirs')
    return `import { ${parts.join(', ')} } from ${from}`
  })
  next = next.replace(/\btempDirsRemovedAfterEach\(\)/g, "useTempDirs('poutine-')")
  next = polish(next, file)
  return { text: next, changed: next !== text }
}

function main() {
  const write = process.argv.includes('--write')
  const files = testFiles().filter((file) => !file.endsWith('s19-use-temp-dirs.test.mjs'))
  let changed = 0
  const skipped = []
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    if (text.includes('@playwright/test')) continue
    const result = text.includes('tempDirsRemovedAfterEach') ? rewriteSupportHelper(text, file) : rewriteTempDirs(text, file)
    if (result.skipped) skipped.push(`${file}: ${result.skipped}`)
    else if (result.changed) {
      changed += 1
      console.log(file)
      if (write) writeFileSync(file, result.text)
    }
  }
  console.log(`${write ? 'rewrote' : 'would rewrite'} ${changed}`)
  for (const line of skipped) console.log(`skip ${line}`)
}

if (import.meta.main) main()
