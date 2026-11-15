/**
 * SE1 / D-SE5: a `void` promise chain under src/components, src/app and src/learn whose
 * rejection can escape. The outermost call must be `.catch`, or `.then` with an
 * onRejected argument. `.finally` still rethrows, so it does not own the chain.
 */
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'

/**
 * @param {ts.Node} expr
 * @returns {string | null}
 */
function accessName(expr) {
  if (ts.isPropertyAccessExpression(expr) || ts.isPropertyAccessChain(expr)) return expr.name.text
  return null
}

/**
 * The `.then` / `.catch` / `.finally` calls of one chain, innermost first.
 * Callback bodies are not walked.
 * @param {ts.Node} expr
 * @returns {ts.CallExpression[]}
 */
function chainCalls(expr) {
  let node = expr
  while (
    ts.isParenthesizedExpression(node)
    || ts.isAsExpression(node)
    || ts.isNonNullExpression(node)
    || ts.isSatisfiesExpression(node)
    || ts.isAwaitExpression(node)
  ) node = node.expression
  if (!ts.isCallExpression(node)) return []
  const name = accessName(node.expression)
  if (name !== 'then' && name !== 'catch' && name !== 'finally') return []
  const object = ts.isPropertyAccessExpression(node.expression) || ts.isPropertyAccessChain(node.expression)
    ? node.expression.expression
    : node.expression
  return [...chainCalls(object), node]
}

/**
 * @param {ts.Node} operand
 */
export function chainRejectionEscapes(operand) {
  const calls = chainCalls(operand)
  if (!calls.some((call) => accessName(call.expression) === 'then')) return false
  const outer = calls[calls.length - 1]
  const name = accessName(outer.expression)
  if (name === 'catch') return false
  if (name === 'then' && outer.arguments.length >= 2) return false
  return true
}

/**
 * @param {string} source
 * @param {'ts' | 'tsx'} scriptKind
 */
function sourceFile(source, scriptKind) {
  return parsedSource(scriptKind === 'tsx' ? 'f.tsx' : 'f.ts', source, scriptKind === 'tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

/**
 * How many `void` chains in `source` let a rejection escape.
 * @param {string} source
 * @param {'ts' | 'tsx'} [scriptKind]
 */
export function unownedUiPromiseThens(source, scriptKind = 'ts') {
  const sf = sourceFile(source, scriptKind)
  let count = 0
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.VoidExpression && chainRejectionEscapes(node.expression)) count += 1
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}

/**
 * Appends `.catch((error: unknown) => reporter(error))` to each escaping `void` chain.
 * @param {string} source
 * @param {'ts' | 'tsx'} scriptKind
 * @param {string} reporterName
 */
export function ownUiPromiseChains(source, scriptKind, reporterName) {
  const sf = sourceFile(source, scriptKind)
  /** @type {number[]} */
  const ends = []
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.VoidExpression && chainRejectionEscapes(node.expression)) ends.push(node.expression.end)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  const call = `.catch((error: unknown) => ${reporterName}(error))`
  let next = source
  for (const end of [...new Set(ends)].sort((a, b) => b - a)) next = `${next.slice(0, end)}${call}${next.slice(end)}`
  return next
}

/**
 * Adds `name` to the value import from `specifier`, or inserts one after the last import.
 * @param {string} source
 * @param {string} specifier
 * @param {string} name
 */
export function ensureNamedImport(source, specifier, name) {
  const sf = sourceFile(source, 'tsx')
  const imports = sf.statements.filter((statement) => ts.isImportDeclaration(statement))
  const target = imports.find((statement) => {
    const spec = statement.moduleSpecifier
    return ts.isStringLiteral(spec) && spec.text === specifier && statement.importClause && !statement.importClause.isTypeOnly
  })
  const bindings = target?.importClause?.namedBindings
  if (target && bindings && ts.isNamedImports(bindings)) {
    if (bindings.elements.some((element) => element.name.text === name)) return source
    if (bindings.elements.length === 0) {
      return `${source.slice(0, bindings.getStart(sf) + 1)} ${name} ${source.slice(bindings.getStart(sf) + 1)}`
    }
    const last = bindings.elements[bindings.elements.length - 1]
    const block = source.slice(bindings.getStart(sf), bindings.end)
    if (block.includes('\n')) return `${source.slice(0, last.end)},\n  ${name}${source.slice(last.end)}`
    return `${source.slice(0, bindings.getStart(sf) + 1)} ${name},${source.slice(bindings.getStart(sf) + 1)}`
  }
  const line = `import { ${name} } from '${specifier}'\n`
  const last = imports[imports.length - 1]
  if (!last) return `${line}${source}`
  const after = source[last.end] === '\n' ? last.end + 1 : last.end
  return `${source.slice(0, after)}${line}${source.slice(after)}`
}
