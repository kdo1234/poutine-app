/**
 * CH14 / UI-4 `void-callee-unowned`: `void callee(...)` where `callee` is a function or
 * arrow declared in this file, the function is async or returns a Promise, and its body
 * has no try/catch and no `.catch`. A sync callee, a callee that catches, and a callee
 * declared in another file (an import, or any name this file does not declare) are not
 * hits. Same-file only.
 */
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'
import { scriptKindFor } from './voidCalls.mjs'
import { unwrapExpression } from './unwrapExpression.mjs'

const UNWRAP = { nonNull: true, typeAssertion: true }

const SCOPE_KINDS = new Set([
  ts.SyntaxKind.SourceFile,
  ts.SyntaxKind.Block,
  ts.SyntaxKind.ModuleBlock,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.DefaultClause,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.CatchClause,
])

/**
 * @param {ts.Node} node
 * @returns {boolean}
 */
function isFnLike(node) {
  return ts.isFunctionDeclaration(node)
    || ts.isFunctionExpression(node)
    || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node)
    || ts.isConstructorDeclaration(node)
    || ts.isGetAccessor(node)
    || ts.isSetAccessor(node)
}

/**
 * @param {ts.Node | undefined} node
 * @returns {ts.Node | null}
 */
function enclosingScope(node) {
  let current = node?.parent
  while (current) {
    if (SCOPE_KINDS.has(current.kind)) return current
    current = current.parent
  }
  return null
}

/**
 * @param {ts.Node} scopeNode
 * @returns {ts.Node | null}
 */
function parentScope(scopeNode) {
  return enclosingScope(scopeNode)
}

/**
 * @param {ts.Node} node
 * @returns {boolean}
 */
function isAsync(node) {
  return (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async) !== 0
}

/**
 * @param {ts.Node | undefined} typeNode
 * @returns {boolean}
 */
function typeMentionsPromise(typeNode) {
  if (!typeNode) return false
  let found = false
  const visit = (node) => {
    if (ts.isTypeReferenceNode(node)) {
      const name = ts.isIdentifier(node.typeName) ? node.typeName.text
        : ts.isQualifiedName(node.typeName) ? node.typeName.right.text
          : ''
      if (name === 'Promise' || name === 'PromiseLike') found = true
    }
    ts.forEachChild(node, visit)
  }
  visit(typeNode)
  return found
}

/**
 * @param {ts.Node} node
 * @returns {boolean}
 */
function isCatchCall(node) {
  if (!ts.isCallExpression(node)) return false
  const expr = unwrapExpression(node.expression, UNWRAP)
  return (ts.isPropertyAccessExpression(expr) || ts.isPropertyAccessChain(expr)) && expr.name.text === 'catch'
}

/**
 * @param {ts.Node} expr
 * @returns {boolean}
 */
function isPromiseValue(expr) {
  if (ts.isNewExpression(expr)) {
    const ctor = unwrapExpression(expr.expression, UNWRAP)
    return ts.isIdentifier(ctor) && ctor.text === 'Promise'
  }
  if (!ts.isCallExpression(expr)) return false
  const callee = unwrapExpression(expr.expression, UNWRAP)
  if (ts.isIdentifier(callee) && callee.text === 'Promise') return true
  if ((ts.isPropertyAccessExpression(callee) || ts.isPropertyAccessChain(callee)) && ts.isIdentifier(unwrapExpression(callee.expression, UNWRAP)) && unwrapExpression(callee.expression, UNWRAP).text === 'Promise') return true
  if ((ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) && (isAsync(callee) || typeMentionsPromise(callee.type))) return true
  return false
}

/**
 * @param {ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration | ts.ConstructorDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration} func
 * @returns {boolean}
 */
function ownsErrors(func) {
  if (!func.body) return false
  let owns = false
  const visit = (node) => {
    if (isFnLike(node)) return
    if (ts.isTryStatement(node) && node.catchClause) owns = true
    if (isCatchCall(node)) owns = true
    ts.forEachChild(node, visit)
  }
  visit(func.body)
  return owns
}

/**
 * Function and arrow expressions a binding's initializer can call.
 * @param {ts.Expression} expr
 * @returns {Array<ts.ArrowFunction | ts.FunctionExpression>}
 */
function functionExprs(expr) {
  const node = unwrapExpression(expr, UNWRAP)
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return [node]
  if (ts.isConditionalExpression(node)) return [...functionExprs(node.whenTrue), ...functionExprs(node.whenFalse)]
  if (ts.isBinaryExpression(node) && (
    node.operatorToken.kind === ts.SyntaxKind.BarBarToken
    || node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  )) return [...functionExprs(node.left), ...functionExprs(node.right)]
  return []
}

/**
 * @param {ts.BindingName | undefined} name
 * @param {(text: string) => void} bind
 */
function bindPattern(name, bind) {
  if (!name) return
  if (ts.isIdentifier(name)) { bind(name.text); return }
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) bindPattern(element.name, bind)
    }
  }
}

/**
 * @param {string} source
 * @param {string} rel
 * @returns {number}
 */
export function voidCalleeUnownedCount(source, rel) {
  const kind = scriptKindFor(rel)
  if (!kind || !/\bvoid\b/u.test(source)) return 0
  const file = parsedSource(rel, source, kind)
  /** @type {Map<ts.Node, Map<string, { fns: object[] }>>} */
  const bindings = new Map()
  /** @type {Map<ts.Node, Set<string>>} */
  const signaturePromise = new Map()
  /** @type {object[]} */
  const infos = []

  /**
   * @param {ts.Node | null} scopeNode
   * @param {string} name
   */
  function entry(scopeNode, name) {
    if (!scopeNode) return null
    let map = bindings.get(scopeNode)
    if (!map) bindings.set(scopeNode, map = new Map())
    let found = map.get(name)
    if (!found) map.set(name, found = { fns: [] })
    return found
  }

  /**
   * @param {ts.FunctionLikeDeclaration} func
   * @param {ts.Node | null} scopeNode
   * @param {string | null} name
   * @param {ts.TypeNode | undefined} extraType
   */
  function makeInfo(func, scopeNode, name, extraType) {
    const info = {
      name,
      scopeNode,
      async: isAsync(func),
      explicitPromise: typeMentionsPromise(func.type) || typeMentionsPromise(extraType),
      owns: ownsErrors(func),
      promiseExpr: false,
      /** @type {{ name: string, scopeNode: ts.Node | null }[]} */
      returnCalls: [],
    }
    /**
     * @param {ts.Expression} expr
     */
    const note = (expr) => {
      let node = unwrapExpression(expr, UNWRAP)
      while (ts.isAwaitExpression(node)) node = unwrapExpression(node.expression, UNWRAP)
      if (ts.isConditionalExpression(node)) {
        note(node.whenTrue)
        note(node.whenFalse)
        return
      }
      if (ts.isBinaryExpression(node) && (
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken
        || node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      )) {
        note(node.left)
        note(node.right)
        return
      }
      if (isPromiseValue(node)) info.promiseExpr = true
      if (ts.isCallExpression(node)) {
        const callee = unwrapExpression(node.expression, UNWRAP)
        if (ts.isIdentifier(callee)) info.returnCalls.push({ name: callee.text, scopeNode: enclosingScope(node) })
      }
    }
    if (func.body) {
      if (!ts.isBlock(func.body)) note(func.body)
      else {
        const visit = (node) => {
          if (isFnLike(node)) return
          if (ts.isReturnStatement(node) && node.expression) note(node.expression)
          ts.forEachChild(node, visit)
        }
        visit(func.body)
      }
    }
    infos.push(info)
    return info
  }

  /**
   * @param {ts.Node} node
   */
  const bindDecls = (node) => {
    if (isFnLike(node)) {
      for (const param of node.parameters) bindPattern(param.name, (text) => entry(node, text))
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      const scopeNode = enclosingScope(node)
      if (!node.body) {
        if (scopeNode && typeMentionsPromise(node.type)) {
          let names = signaturePromise.get(scopeNode)
          if (!names) signaturePromise.set(scopeNode, names = new Set())
          names.add(node.name.text)
        }
      } else {
        const info = makeInfo(node, scopeNode, node.name.text, undefined)
        entry(scopeNode, node.name.text)?.fns.push(info)
      }
    } else if (ts.isVariableDeclaration(node) && node.name) {
      const scopeNode = enclosingScope(node)
      const fns = node.initializer ? functionExprs(node.initializer) : []
      if (ts.isIdentifier(node.name) && fns.length > 0) {
        for (const func of fns) entry(scopeNode, node.name.text)?.fns.push(makeInfo(func, scopeNode, node.name.text, node.type))
      } else bindPattern(node.name, (text) => entry(scopeNode, text))
    } else if (ts.isClassDeclaration(node) && node.name) entry(enclosingScope(node), node.name.text)
    else if (ts.isEnumDeclaration(node)) entry(enclosingScope(node), node.name.text)
    else if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly) {
      const scopeNode = enclosingScope(node)
      const clause = node.importClause
      if (clause.name) entry(scopeNode, clause.name.text)
      const named = clause.namedBindings
      if (named && ts.isNamespaceImport(named)) entry(scopeNode, named.name.text)
      if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) if (!element.isTypeOnly) entry(scopeNode, element.name.text)
      }
    }
    ts.forEachChild(node, bindDecls)
  }
  bindDecls(file)

  for (const info of infos) {
    if (info.name && info.scopeNode && signaturePromise.get(info.scopeNode)?.has(info.name)) info.explicitPromise = true
  }

  /**
   * @param {ts.Node | null} scopeNode
   * @param {string} name
   * @returns {{ fns: object[] } | null}
   */
  function lookup(scopeNode, name) {
    let current = scopeNode
    while (current) {
      const found = bindings.get(current)?.get(name)
      if (found) return found
      current = parentScope(current)
    }
    return null
  }

  /**
   * @param {object} info
   * @param {Set<object>} stack
   * @returns {boolean}
   */
  function returnsPromise(info, stack) {
    if (info.async || info.explicitPromise || info.promiseExpr) return true
    if (stack.has(info)) return false
    stack.add(info)
    for (const call of info.returnCalls) {
      const binding = lookup(call.scopeNode, call.name)
      if (!binding) continue
      for (const fn of binding.fns) {
        if (returnsPromise(fn, stack)) {
          stack.delete(info)
          return true
        }
      }
    }
    stack.delete(info)
    return false
  }

  /**
   * @param {object[]} fns
   * @returns {boolean}
   */
  function unowned(fns) {
    const stack = new Set()
    return fns.some((fn) => returnsPromise(fn, stack) && !fn.owns)
  }

  let count = 0
  const visit = (node) => {
    if (ts.isVoidExpression(node)) {
      const call = unwrapExpression(node.expression, UNWRAP)
      if (ts.isCallExpression(call)) {
        const callee = unwrapExpression(call.expression, UNWRAP)
        if (ts.isIdentifier(callee)) {
          const binding = lookup(enclosingScope(node), callee.text)
          if (binding && unowned(binding.fns)) count += 1
        } else if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
          if (unowned([makeInfo(callee, enclosingScope(callee), null, undefined)])) count += 1
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return count
}
