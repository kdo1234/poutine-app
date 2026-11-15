// W11 (concern-owners check `mock-export-keys`): every key of a `vi.mock(path, factory)` or
// `vi.doMock(path, factory)` object is an export of the real module at `path`. A key the module
// no longer exports is mock drift: the test stubs something nothing imports, so it checks
// nothing (ActiveChatPanel.test.tsx stubbed four chat-header actions that had moved to
// AssistantChatChrome.tsx). A package mock is checked against the union of that package's types
// entry and its runtime entry, because a types file can exclude a name the package still
// exports. A module that `export *` from a package is checked the same way when an entry
// resolves, and left unchecked when the package cannot be resolved.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'

// TypeScript loads only when a scanned file has a vi.mock: check-concern-owners runs on many small
// fixture trees in tests, and most have none.
let typescript
const tsApi = () => (typescript ??= createRequire(import.meta.url)('typescript'))

const sourceExtensions = ['.ts', '.tsx', '.mts', '.mjs', '.js']

/** The file a relative module specifier names from `fromFile`, or null. */
export function resolveRelativeModule(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null
  const base = resolve(dirname(fromFile), specifier)
  const stem = base.replace(/\.(?:js|mjs)$/u, '')
  const candidates = [
    base,
    ...sourceExtensions.map((extension) => `${stem}${extension}`),
    ...sourceExtensions.map((extension) => join(base, `index${extension}`)),
  ]
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null
}

function packageSpecifier(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('node:') || specifier.startsWith('data:')) return null
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    if (parts.length < 2 || !parts[1]) return null
    return { name: `${parts[0]}/${parts[1]}`, sub: parts.length > 2 ? `./${parts.slice(2).join('/')}` : '.' }
  }
  if (!parts[0]) return null
  return { name: parts[0], sub: parts.length > 1 ? `./${parts.slice(1).join('/')}` : '.' }
}

function typesFromExport(value) {
  if (!value || typeof value === 'string') return null
  if (typeof value.types === 'string') return value.types
  if (typeof value.typings === 'string') return value.typings
  for (const key of ['import', 'require', 'default']) {
    const nested = typesFromExport(value[key])
    if (nested) return nested
  }
  return null
}

function runtimeFromExport(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return null
  for (const key of ['import', 'default', 'require']) {
    if (typeof value[key] === 'string') return value[key]
    const nested = runtimeFromExport(value[key])
    if (nested) return nested
  }
  return null
}

function existingFile(dir, rel) {
  if (typeof rel !== 'string') return null
  const file = resolve(dir, rel)
  return existsSync(file) && statSync(file).isFile() ? file : null
}

/** Types and runtime entries for a package specifier, or null when it cannot be resolved. */
function packageEntries(fromFile, specifier) {
  const parsed = packageSpecifier(specifier)
  if (!parsed) return null
  let packageJson
  try {
    packageJson = createRequire(fromFile).resolve(`${parsed.name}/package.json`)
  } catch {
    // best-effort: a package that cannot be resolved has no export keys
    return null
  }
  let pkg
  try {
    pkg = JSON.parse(readFileSync(packageJson, 'utf8'))
  } catch {
    // best-effort: a package.json that cannot be parsed has no export keys
    return null
  }
  const dir = dirname(packageJson)
  const entry = pkg.exports?.[parsed.sub]
  const typesRel = typesFromExport(entry) ?? (parsed.sub === '.' ? (pkg.types ?? pkg.typings) : null)
  const runtimeRel = runtimeFromExport(entry) ?? (parsed.sub === '.' ? (pkg.module ?? pkg.main) : null)
  return { types: existingFile(dir, typesRel), runtime: existingFile(dir, runtimeRel) }
}

/** A relative file, or a package's types entry (its runtime entry when there are no types). */
export function resolveMockModule(fromFile, specifier) {
  if (specifier.startsWith('.')) return resolveRelativeModule(fromFile, specifier)
  const entries = packageEntries(fromFile, specifier)
  return entries?.types ?? entries?.runtime ?? null
}

function unionExports(sets) {
  const present = sets.filter(Boolean)
  if (present.length === 0) return null
  const names = new Set()
  for (const set of present) for (const name of set) names.add(name)
  return names
}

/** Names `specifier` exports. A package is the union of its types entry and its runtime entry. */
export function specifierExports(fromFile, specifier, cache = new Map()) {
  if (specifier.startsWith('.')) {
    const file = resolveRelativeModule(fromFile, specifier)
    return file ? moduleExports(file, cache) : null
  }
  const entries = packageEntries(fromFile, specifier)
  if (!entries) return null
  const types = entries.types ? moduleExports(entries.types, cache) : null
  const runtime = entries.runtime && entries.runtime !== entries.types ? moduleExports(entries.runtime, cache) : null
  return unionExports([types, runtime])
}

function parse(file, text = readFileSync(file, 'utf8')) {
  const ts = tsApi()
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : undefined)
}

function hasExportModifier(statement) {
  const ts = tsApi()
  return (ts.canHaveModifiers(statement) ? ts.getModifiers(statement) ?? [] : []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
}

function bindingNames(name, into) {
  const ts = tsApi()
  if (ts.isIdentifier(name)) into.add(name.text)
  else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bindingNames(element.name, into)
}

/** The names `file` exports, following `export *`. Null when a starred module cannot be resolved. */
export function moduleExports(file, cache = new Map()) {
  const ts = tsApi()
  if (cache.has(file)) return cache.get(file)
  cache.set(file, new Set())
  const names = new Set()
  let complete = true
  for (const statement of parse(file).statements) {
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause) {
        const starred = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
          ? specifierExports(file, statement.moduleSpecifier.text, cache)
          : null
        if (!starred) complete = false
        else for (const name of starred) if (name !== 'default') names.add(name)
      } else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) names.add(element.name.text)
      } else {
        names.add(statement.exportClause.name.text)
      }
    } else if (ts.isExportAssignment(statement)) {
      names.add('default')
    } else if (hasExportModifier(statement)) {
      const isDefault = (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
      if (isDefault) names.add('default')
      else if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) bindingNames(declaration.name, names)
      else if (statement.name && ts.isIdentifier(statement.name)) names.add(statement.name.text)
    }
  }
  const result = complete ? names : null
  cache.set(file, result)
  return result
}

function unwrap(node) {
  const ts = tsApi()
  let current = node
  while (current && (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isAwaitExpression(current))) current = current.expression
  return current
}

function factoryObject(factory) {
  const ts = tsApi()
  const body = factory.body
  if (!ts.isBlock(body)) {
    const value = unwrap(body)
    return value && ts.isObjectLiteralExpression(value) ? value : null
  }
  for (const statement of [...body.statements].reverse()) {
    if (!ts.isReturnStatement(statement) || !statement.expression) continue
    const value = unwrap(statement.expression)
    if (ts.isObjectLiteralExpression(value)) return value
  }
  return null
}

function propertyName(property) {
  const ts = tsApi()
  if (ts.isSpreadAssignment(property) || !property.name) return null
  return ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : null
}

/** A mock's module: the string `vi.mock('./x', …)` names, or the one in its typed form `vi.mock(import('./x'), …)`. */
function mockSpecifier(ts, node) {
  if (node && ts.isStringLiteralLike(node)) return node
  if (node && ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) return node.arguments[0]
  return null
}

/** Each `vi.mock`/`vi.doMock` factory object in `text`: its module specifier and its keys. */
export function mockFactories(file, text) {
  const ts = tsApi()
  const found = []
  const sourceFile = parse(file, text)
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'vi'
      && ['mock', 'doMock'].includes(node.expression.name.text)) {
      const [specifierArg, factory] = node.arguments
      const specifier = mockSpecifier(ts, specifierArg)
      if (specifier && factory && (ts.isArrowFunction(factory) || ts.isFunctionExpression(factory))) {
        const object = factoryObject(factory)
        if (object) {
          const keys = object.properties.map(propertyName).filter((name) => name && name !== '__esModule')
          found.push({ specifier: specifier.text, keys, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1 })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return found
}

function shownPath(root, file, specifier) {
  const rel = relative(root, file).split('\\').join('/')
  // createRequire realpaths the file, so a package under tmpdir can resolve outside the root string.
  return rel.startsWith('..') ? specifier : rel
}

/** One problem per mock key the real module does not export; `files` are absolute paths. */
export function mockExportKeyProblems(root, files) {
  const cache = new Map()
  const problems = []
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    if (!/\bvi\.(?:mock|doMock)\(/u.test(text)) continue
    for (const { specifier, keys, line } of mockFactories(file, text)) {
      const target = resolveMockModule(file, specifier)
      const exported = specifierExports(file, specifier, cache)
      if (!exported) continue
      const rel = relative(root, file).split('\\').join('/')
      for (const key of keys) {
        if (!exported.has(key)) problems.push(`mock-export-keys: ${rel}:${line} vi.mock('${specifier}') stubs ${key}, which ${shownPath(root, target, specifier)} does not export (mock drift: point the mock at the module that owns it, or drop the key).`)
      }
    }
  }
  return problems
}
