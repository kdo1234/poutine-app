#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 45 / CH14: a production `.then` chain that is not on a lazy `import()`
 * becomes async/await. No helper wrapper: the chain turns into plain statements.
 *
 * Where the chain is what a function returns, that function becomes async and the
 * statements replace the return. Anywhere else the statements run in an async
 * arrow that is called at once, `void`-ed in statement position.
 *
 * Ordering. Each handler runs on the microtask the `.then` would have run it on:
 * `await` of a native promise resumes one tick after it settles, as a `.then`
 * callback does, and a final `return expr` settles the function's promise the tick
 * the handler returns, as the chain's promise did. A step between two thens that
 * returns a promise now resumes up to two ticks sooner, and a `.catch` handler one
 * tick sooner. The receiver is still read synchronously, before the first await.
 * A mock that returns a non-thenable keeps working: `await` takes any value.
 *
 * `promise.then(onValue, onError)` keeps its meaning: onError sees only the
 * receiver's rejection, so the value is read in its own try and onValue runs after.
 *
 * Shapes it cannot decide stay as they are and are listed with a reason: an awaited
 * chain, a `.finally` whose handler may return a promise, a step that returns
 * between thens, a name the moved code would shadow, a comment between links, a
 * multi-line template in a moved body.
 *
 *   node scripts/dev/codemods/45-then-to-async.mjs [--write] [--show <n>] [<path prefix>...]
 *   node scripts/dev/codemods/45-then-to-async.mjs --drop-await-from <eslint json>
 *   node scripts/dev/codemods/45-then-to-async.mjs --move-argument-from <tsc output>
 *
 * A return inside a try gets `await`, so the catch or finally still sees the
 * promise settle; the second form drops the ones typed lint finds on a non-promise.
 */
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { isThenScopeSource, thenOutsideLazyImportCount } from '../../lib/thenCalls.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const linkNames = new Set(['then', 'catch', 'finally'])
const STEP = '  '
const IGNORED = '// ignored, as the replaced handler did'
const SETTLE = '// the next step runs either way, as the replaced then(step, step) did'

/** The files the CH14 ratchet counts (scripts/lib/thenCalls.mjs). */
export const isProductionSource = isThenScopeSource

function unwrapParens(node) {
  let value = node
  while (ts.isParenthesizedExpression(value)) value = value.expression
  return value
}

function outerOf(node) {
  let parent = node.parent
  let child = node
  while (parent && ts.isParenthesizedExpression(parent)) {
    child = parent
    parent = parent.parent
  }
  return { parent, child }
}

function linkOf(node) {
  if (!ts.isCallExpression(node) || node.questionDotToken) return undefined
  const callee = node.expression
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return undefined
  if (!linkNames.has(callee.name.text)) return undefined
  return { call: node, name: callee.name.text, receiver: callee.expression }
}

/** The links of the chain whose outermost call is `call`, receiver first. */
function chainOf(call) {
  const links = []
  let current = call
  for (;;) {
    const link = linkOf(current)
    if (!link) break
    links.unshift(link)
    current = link.receiver
  }
  const base = current
  // A catch or finally before the first then stays on the receiver: `await r.catch(h)` has no then.
  while (links.length > 0 && links[0].name !== 'then') current = links.shift().call
  return { links, receiver: current, base }
}

function isImportCall(node) {
  const value = unwrapParens(node)
  return ts.isCallExpression(value) && value.expression.kind === ts.SyntaxKind.ImportKeyword
}

function isOuterLink(node) {
  if (!linkOf(node)) return false
  const parent = node.parent
  return !(parent && ts.isPropertyAccessExpression(parent) && parent.expression === node
    && parent.parent && linkOf(parent.parent))
}

function isFunctionLike(node) {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)
    || ts.isConstructorDeclaration(node)
}

/** Visits `node`'s descendants without entering a nested function or class. */
function forOwn(node, visit) {
  const walk = (child) => {
    if (isFunctionLike(child) || ts.isClassLike(child)) return
    visit(child)
    ts.forEachChild(child, walk)
  }
  ts.forEachChild(node, walk)
}

function identifiersIn(node, into = new Set()) {
  const walk = (child) => {
    if (ts.isIdentifier(child)) into.add(child.text)
    ts.forEachChild(child, walk)
  }
  walk(node)
  return into
}

function bindingNames(name, into = new Set()) {
  if (ts.isIdentifier(name)) into.add(name.text)
  else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bindingNames(element.name, into)
  return into
}

/** Names a block declares at its own top level; undefined when it uses `var`. */
function blockDeclarations(block) {
  const names = new Set()
  for (const statement of block.statements) {
    if (ts.isVariableStatement(statement)) {
      if (!(statement.declarationList.flags & ts.NodeFlags.BlockScoped)) return undefined
      for (const declaration of statement.declarationList.declarations) bindingNames(declaration.name, names)
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      names.add(statement.name.text)
    }
  }
  return names
}

function usesThisOrArguments(node) {
  let found = false
  const walk = (child) => {
    if (found) return
    if (child.kind === ts.SyntaxKind.ThisKeyword) found = true
    else if (ts.isIdentifier(child) && child.text === 'arguments') found = true
    else if (!(ts.isFunctionDeclaration(child) || ts.isFunctionExpression(child) || ts.isClassLike(child))) {
      ts.forEachChild(child, walk)
    }
  }
  walk(node)
  return found
}

function hasOwnReturn(node) {
  let found = false
  forOwn(node, (child) => { if (ts.isReturnStatement(child)) found = true })
  return found
}

function hasMultilineTemplate(node) {
  let found = false
  const walk = (child) => {
    if ((ts.isNoSubstitutionTemplateLiteral(child) || ts.isTemplateHead(child) || ts.isTemplateMiddle(child)
      || ts.isTemplateTail(child)) && child.getText().includes('\n')) found = true
    ts.forEachChild(child, walk)
  }
  walk(node)
  return found
}

function lineIndent(sf, pos) {
  const { line } = sf.getLineAndCharacterOfPosition(pos)
  const lineText = sf.text.slice(sf.getPositionOfLineAndCharacter(line, 0))
  return /^[ \t]*/u.exec(lineText)[0]
}

/** Node text whose later lines are moved from the node's line indent to `indent`. */
function moved(sf, node, indent = '') {
  const from = lineIndent(sf, node.getStart(sf)).length
  return splitLines(node.getText(sf)).map((line, index) => {
    if (index === 0) return line
    if (line.trim() === '') return ''
    return indent + line.slice(Math.min(from, /^[ \t]*/u.exec(line)[0].length))
  }).join('\n')
}

/** The inside of a block, without braces or outer blank lines, at `indent`. */
function blockBody(sf, block, indent, awaitReturns = false) {
  const offset = block.getStart(sf) + 1
  let inner = sf.text.slice(offset, block.getEnd() - 1)
  if (awaitReturns) {
    const returned = []
    forOwn(block, (child) => {
      if (ts.isReturnStatement(child) && child.expression && !ts.isAwaitExpression(child.expression)) returned.push(child.expression)
    })
    for (const expr of returned.sort((a, b) => b.pos - a.pos)) {
      const start = expr.getStart(sf) - offset
      const end = expr.getEnd() - offset
      const tight = isTight(expr)
      inner = `${inner.slice(0, start)}${tight ? 'await ' : 'await ('}${inner.slice(start, end)}${tight ? '' : ')'}${inner.slice(end)}`
    }
  }
  const lines = splitLines(inner)
  while (lines.length > 0 && lines[0].trim() === '') lines.shift()
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
  if (lines.length === 0) return []
  const base = Math.min(...lines.filter((line) => line.trim() !== '').map((line) => /^[ \t]*/u.exec(line)[0].length))
  return lines.map((line) => (line.trim() === '' ? '' : indent + line.slice(base).trimEnd()))
}

/** `await` of a node's moved text, parenthesized unless the node binds tighter. */
function isTight(node) {
  const value = unwrapParens(node)
  return ts.isIdentifier(value) || ts.isCallExpression(value) || ts.isPropertyAccessExpression(value)
    || ts.isElementAccessExpression(value) || ts.isParenthesizedExpression(node) || ts.isLiteralExpression(value)
    || ts.isArrayLiteralExpression(value) || ts.isObjectLiteralExpression(value) || ts.isTemplateExpression(value)
    || (ts.isNewExpression(value) && value.arguments !== undefined) || value.kind === ts.SyntaxKind.ThisKeyword
}

function awaitText(sf, node, indent) {
  const text = moved(sf, node, indent)
  return isTight(node) ? `await ${text}` : `await (${text})`
}

class Skip extends Error {}
const skip = (reason) => { throw new Skip(reason) }

function isEmptyValue(node) {
  const value = unwrapParens(node)
  if (value.kind === ts.SyntaxKind.NullKeyword) return true
  if (ts.isIdentifier(value) && value.text === 'undefined') return true
  return ts.isVoidExpression(value) && ts.isNumericLiteral(value.expression)
}

function readHandler(sf, node) {
  if (!node) return { kind: 'none' }
  const value = unwrapParens(node)
  if (isEmptyValue(value)) return { kind: 'none' }
  if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)) {
    if (ts.isPropertyAccessExpression(value) && value.questionDotToken) skip('optional handler')
    return { kind: 'ref', text: value.getText(sf), node: value }
  }
  if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) skip('handler is not a function or a name')
  if (ts.isFunctionExpression(value) && (value.name || value.asteriskToken || usesThisOrArguments(value.body))) {
    skip('function handler uses its own this, name or arguments')
  }
  if (value.typeParameters) skip('generic handler')
  if (value.parameters.length > 1) skip('handler takes more than one parameter')
  const param = value.parameters[0]
  if (param && (param.dotDotDotToken || param.initializer || param.questionToken)) skip('handler parameter shape')
  if (hasMultilineTemplate(value.body)) skip('multi-line template in a moved body')
  const names = param ? bindingNames(param.name) : new Set()
  let declared = names
  if (ts.isBlock(value.body)) {
    const own = blockDeclarations(value.body)
    if (!own) skip('var in a moved body')
    declared = new Set([...names, ...own])
  }
  return {
    kind: 'inline',
    node: value,
    name: param?.name,
    param: param ? param.name.getText(sf) + (param.type ? `: ${param.type.getText(sf)}` : '') : undefined,
    declared,
    body: value.body,
  }
}

/** Statements for a final handler's body; `mode` 'return' keeps its value. */
function handlerBody(sf, handler, indent, mode, isCatch = false, awaitReturns = false) {
  if (ts.isBlock(handler.body)) {
    const lines = blockBody(sf, handler.body, indent, awaitReturns)
    return lines.length === 0 ? [`${indent}${IGNORED}`] : lines
  }
  if (isEmptyValue(handler.body)) {
    if (!isCatch && unwrapParens(handler.body).kind !== ts.SyntaxKind.NullKeyword) return []
    return mode === 'return' ? [`${indent}return ${handler.body.getText(sf)}`] : [`${indent}${IGNORED}`]
  }
  const bare = unwrapParens(handler.body)
  const text = moved(sf, ts.isObjectLiteralExpression(bare) ? bare : handler.body, indent)
  if (mode === 'void' && ts.isVoidExpression(unwrapParens(handler.body))) return [`${indent}${text}`]
  if (awaitReturns && !ts.isAwaitExpression(bare)) return [`${indent}return ${awaitText(sf, handler.body, indent)}`]
  return [`${indent}return ${text}`]
}

function catchClause(sf, handler, indent, mode) {
  if (handler.kind === 'none') return { head: 'catch', body: [`${indent}${STEP}${IGNORED}`] }
  if (handler.kind === 'ref') return { head: 'catch (error)', body: [`${indent}${STEP}return ${handler.text}(error)`] }
  return {
    head: handler.param ? `catch (${handler.param})` : 'catch',
    body: handlerBody(sf, handler, indent + STEP, mode, true),
  }
}

function endsInExit(lines) {
  const last = lines.filter((line) => line.trim() !== '' && !line.trim().startsWith('//')).at(-1)
  return last !== undefined && /^\s*(?:return\b|throw\b)/u.test(last)
}

function readLinks(sf, links) {
  const thens = []
  let rejected
  let settled
  let twoArg
  let settleFirst = false
  for (const [index, link] of links.entries()) {
    const args = link.call.arguments
    if (link.call.typeArguments) skip('type arguments on a link')
    if (args.some((arg) => ts.isSpreadElement(arg))) skip('spread arguments')
    if (link.name === 'then') {
      if (args.length === 0 || args.length > 2) skip('then arity')
      if (rejected || settled) skip('then after catch or finally')
      const onValue = readHandler(sf, args[0])
      const onError = readHandler(sf, args[1])
      if (onError.kind !== 'none') {
        if (index !== 0 || links.length !== 1) skip('two-handler then inside a longer chain')
        if (onValue.kind === 'none') {
          rejected = onError
          continue
        }
        twoArg = onError
        const argFree = (handler) => handler.kind === 'ref' || (handler.kind === 'inline' && !handler.param)
        if (argFree(onValue) && argFree(onError) && onValue.kind === onError.kind
          && (onValue.kind === 'ref' ? onValue.text : onValue.node.getText(sf)) === (onError.kind === 'ref' ? onError.text : onError.node.getText(sf))) {
          twoArg = undefined
          settleFirst = true
        }
      }
      if (onValue.kind === 'none') skip('then without a value handler')
      thens.push(onValue)
    } else if (link.name === 'catch') {
      if (args.length !== 1 || rejected || settled) skip('catch shape')
      rejected = readHandler(sf, args[0])
    } else {
      if (args.length !== 1 || settled) skip('finally shape')
      const handler = readHandler(sf, args[0])
      if (handler.kind === 'none') skip('finally without a handler')
      if (handler.kind === 'inline') {
        if (handler.param) skip('finally handler with a parameter')
        if (ts.isBlock(handler.body) ? hasOwnReturn(handler.body) : !ts.isVoidExpression(unwrapParens(handler.body))) {
          skip('finally handler may return a promise')
        }
      } else {
        skip('finally handler may return a promise')
      }
      settled = handler
    }
  }
  if (thens.length === 0) skip('no then link')
  return { thens, rejected, settled, twoArg, settleFirst }
}

/** Names the moved code declares must not meet a name any other part reads. */
function checkNames(receiver, handlers, extra) {
  const parts = [{ declared: new Set(), reads: identifiersIn(receiver) }]
  for (const handler of handlers) {
    if (handler.kind === 'inline') parts.push({ declared: handler.declared, reads: identifiersIn(handler.node) })
    else if (handler.kind === 'ref') parts.push({ declared: new Set(), reads: identifiersIn(handler.node) })
  }
  parts.push({ declared: new Set(extra), reads: new Set() })
  const seen = new Set()
  for (const [index, part] of parts.entries()) {
    for (const name of part.declared) {
      if (seen.has(name)) skip(`moved code declares ${name} twice`)
      seen.add(name)
      for (const [other, otherPart] of parts.entries()) {
        if (other !== index && otherPart.reads.has(name)) skip(`moved code would shadow ${name}`)
      }
    }
  }
}

/** Statements at `indent` that do what the chain did. */
export function chainStatements(sf, chain, indent, mode) {
  const { thens, rejected, settled, twoArg, settleFirst } = readLinks(sf, chain.links)
  const extra = []
  if (rejected?.kind === 'ref' || twoArg?.kind === 'ref') extra.push('error')
  if (twoArg && thens[0].kind === 'ref') extra.push('value')
  if (twoArg && !(thens[0].kind === 'inline' && (!thens[0].param || thens[0].param.includes(':')))) extra.push('pending')
  if (chain.receiverName) extra.push(chain.receiverName)
  checkNames(chain.receiver, [...thens, twoArg, rejected, settled].filter(Boolean), extra)

  const receiverAt = (at) => (chain.receiverName ? `await ${chain.receiverName}` : awaitText(sf, chain.receiver, at))
  if (chain.receiverName && twoArg) skip('optional chain with an error handler')
  if (twoArg) {
    const onValue = thens[0]
    const lines = []
    if (onValue.kind === 'inline' && !onValue.param) {
      lines.push(`${indent}try {`, `${indent}${STEP}${receiverAt(indent + STEP)}`)
    } else {
      if (onValue.kind === 'inline' && !ts.isIdentifier(onValue.name)) skip('pattern value with an error handler')
      const bare = onValue.kind === 'inline' ? onValue.name.text : 'value'
      if (onValue.kind === 'inline' && onValue.param.includes(':')) {
        lines.push(`${indent}let ${onValue.param}`, `${indent}try {`, `${indent}${STEP}${bare} = ${receiverAt(indent + STEP)}`)
      } else {
        // The receiver is read first, as before, and names the value's type: an untyped let
        // assigned in a try reads as possibly undefined after it.
        lines.push(`${indent}const pending = ${moved(sf, chain.receiver, indent)}`, `${indent}let ${bare}: Awaited<typeof pending>`,
          `${indent}try {`, `${indent}${STEP}${bare} = await pending`)
      }
    }
    const handled = catchClause(sf, twoArg, indent, mode)
    if (!endsInExit(handled.body)) handled.body.push(`${indent}${STEP}return`)
    lines.push(`${indent}} ${handled.head} {`, ...handled.body, `${indent}}`)
    if (onValue.kind === 'ref') lines.push(`${indent}return ${onValue.text}(value)`)
    else lines.push(...handlerBody(sf, onValue, indent, mode))
    return lines
  }

  if (settleFirst) {
    const handler = thens[0]
    const lines = [`${indent}try {`, `${indent}${STEP}${receiverAt(indent + STEP)}`, `${indent}} catch {`,
      `${indent}${STEP}${SETTLE}`, `${indent}}`]
    if (handler.kind === 'ref') return [...lines, `${indent}return ${handler.text}()`]
    return [...lines, ...handlerBody(sf, handler, indent, mode)]
  }

  const inTry = Boolean(rejected || settled)
  const inner = inTry ? indent + STEP : indent
  const lines = []
  let current = receiverAt(inner)
  for (const [index, handler] of thens.entries()) {
    const last = index === thens.length - 1
    if (handler.kind === 'ref') {
      current = last && !inTry ? `${handler.text}(${current})` : `await ${handler.text}(${current})`
      if (last) lines.push(`${inner}return ${current}`)
      continue
    }
    if (typeof current === 'string') lines.push(handler.param ? `${inner}const ${handler.param} = ${current}` : `${inner}${current}`)
    else if (handler.param) skip('a then reads the value a block step did not return')
    if (last) {
      lines.push(...handlerBody(sf, handler, inner, mode, false, inTry))
    } else if (ts.isBlock(handler.body)) {
      if (hasOwnReturn(handler.body)) skip('return inside a step between thens')
      lines.push(...blockBody(sf, handler.body, inner))
      current = undefined
    } else {
      current = awaitText(sf, handler.body, inner)
    }
  }
  if (!rejected && !settled) return lines

  const out = [`${indent}try {`, ...lines]
  if (rejected) {
    const handled = catchClause(sf, rejected, indent, mode)
    out.push(`${indent}} ${handled.head} {`, ...handled.body)
  }
  if (settled) {
    out.push(`${indent}} finally {`)
    if (ts.isBlock(settled.body)) out.push(...blockBody(sf, settled.body, indent + STEP))
    else out.push(`${indent}${STEP}${moved(sf, settled.body, indent + STEP)}`)
  }
  out.push(`${indent}}`)
  return out
}

function commentOutsideParts(sf, chain) {
  const call = chain.links.at(-1).call
  const keep = [[chain.receiver.getStart(sf), chain.receiver.getEnd()]]
  for (const link of chain.links) for (const arg of link.call.arguments) keep.push([arg.getStart(sf), arg.getEnd()])
  let text = ''
  let at = call.getStart(sf)
  for (const [start, end] of keep.sort((a, b) => a[0] - b[0])) {
    text += sf.text.slice(at, start)
    at = end
  }
  text += sf.text.slice(at, call.getEnd())
  return /\/\/|\/\*/u.test(text)
}

function enclosingFunction(node) {
  let current = node.parent
  while (current && !isFunctionLike(current)) current = current.parent
  return current
}

function isAsync(fn) {
  return Boolean(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async)
}

/** Where `async ` goes, or undefined when the function cannot become async. */
function asyncInsertPoint(sf, fn) {
  if (ts.isGetAccessor(fn) || ts.isSetAccessor(fn) || ts.isConstructorDeclaration(fn) || fn.asteriskToken) return undefined
  if (fn.type && !(ts.isTypeReferenceNode(fn.type) && fn.type.typeName.getText(sf) === 'Promise')) return undefined
  if (ts.isArrowFunction(fn) || ts.isMethodDeclaration(fn)) {
    if (ts.isMethodDeclaration(fn)) return fn.name.getStart(sf)
    return fn.getStart(sf)
  }
  const keyword = fn.getChildren(sf).find((child) => child.kind === ts.SyntaxKind.FunctionKeyword)
  return keyword?.getStart(sf)
}

/** True when the function's only own exit is this return, and it does not throw. */
function returnsOnlyHere(fn, statement) {
  let returns = 0
  let throws = false
  forOwn(fn.body, (child) => {
    if (ts.isReturnStatement(child)) returns += 1
    if (ts.isThrowStatement(child)) throws = true
  })
  return returns === 1 && !throws && statement.parent === fn.body
}

/** `: Promise<T>` when the final handlers name their return type. */
function returnAnnotation(sf, chain) {
  const types = new Set()
  const finalThen = chain.links.filter((link) => link.name === 'then').at(-1)
  const handlers = [finalThen.call.arguments[0], finalThen.call.arguments[1],
    ...chain.links.filter((link) => link.name === 'catch').map((link) => link.call.arguments[0])]
  for (const handler of handlers) {
    const value = handler && unwrapParens(handler)
    if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) && value.type) types.add(value.type.getText(sf))
  }
  if (types.size > 1) skip('handlers name different return types')
  return types.size === 1 ? `: Promise<${[...types][0]}>` : ''
}

/** The edits for one chain; undefined when it is not a then chain to convert. */
function planChain(sf, call) {
  const chain = chainOf(call)
  if (!chain.links.some((link) => link.name === 'then') || isImportCall(chain.base)) return undefined
  const optional = chain.links.some((link) => ts.isOptionalChain(link.call) || ts.isOptionalChain(link.call.expression))
  if (commentOutsideParts(sf, chain)) skip('comment between links')
  const { parent, child } = outerOf(call)
  if (ts.isAwaitExpression(parent)) skip('awaited chain')
  if (optional && !ts.isVoidExpression(parent) && !ts.isExpressionStatement(parent)) {
    skip('optional chain: the then runs only when the receiver exists')
  }

  if (ts.isVoidExpression(parent) || ts.isExpressionStatement(parent)) {
    const target = ts.isVoidExpression(parent) ? parent : child
    if (ts.isVoidExpression(parent) && !ts.isExpressionStatement(outerOf(parent).parent)) skip('void chain inside an expression')
    const indent = lineIndent(sf, target.getStart(sf))
    if (optional) {
      // The then ran only when the optional receiver existed: a promise is truthy, the skipped chain is undefined.
      const statement = outerOf(target).parent
      if (!ts.isExpressionStatement(statement) || !(ts.isBlock(statement.parent) || ts.isSourceFile(statement.parent))) {
        skip('optional chain outside a statement list')
      }
      const used = identifiersIn(statement.parent)
      let name = 'pending'
      for (let n = 2; used.has(name); n += 1) name = `pending${n}`
      const body = chainStatements(sf, { ...chain, receiverName: name }, indent + STEP, 'void')
      return [{
        start: statement.getStart(sf),
        end: statement.getEnd(),
        text: `const ${name} = ${moved(sf, chain.receiver, indent)}\n${indent}if (${name} !== undefined) void (async () => {\n${body.join('\n')}\n${indent}})()`,
      }]
    }
    const body = chainStatements(sf, chain, indent + STEP, 'void')
    return [{ start: target.getStart(sf), end: target.getEnd(), text: `void (async () => {\n${body.join('\n')}\n${indent}})()` }]
  }

  const annotation = returnAnnotation(sf, chain)
  const fn = enclosingFunction(call)
  const returnStatement = ts.isReturnStatement(parent) ? parent : undefined
  const arrowBody = fn && ts.isArrowFunction(fn) && fn.body === child
  if (fn && (returnStatement || arrowBody) && (!annotation || fn.type)) {
    const already = isAsync(fn)
    const insert = already ? undefined : asyncInsertPoint(sf, fn)
    if (already || (insert !== undefined && (arrowBody || returnsOnlyHere(fn, returnStatement)))) {
      const asyncEdit = already ? [] : [{ start: insert, end: insert, text: 'async ' }]
      if (arrowBody) {
        const indent = lineIndent(sf, fn.getStart(sf))
        const body = chainStatements(sf, chain, indent + STEP, 'return')
        return [{ start: child.getStart(sf), end: child.getEnd(), text: `{\n${body.join('\n')}\n${indent}}` }, ...asyncEdit]
      }
      const indent = lineIndent(sf, returnStatement.getStart(sf))
      const body = chainStatements(sf, chain, indent, 'return')
      if (!endsInExit(body) && returnStatement.parent !== fn.body) body.push(`${indent}return`)
      return [{ start: returnStatement.getStart(sf), end: returnStatement.getEnd(), text: body.join('\n').slice(indent.length) }, ...asyncEdit]
    }
  }

  if (ts.isVariableDeclaration(parent) && [...bindingNames(parent.name)].some((name) => identifiersIn(call).has(name))) {
    skip('chain reads the variable it initializes')
  }
  const indent = lineIndent(sf, call.getStart(sf))
  const body = chainStatements(sf, chain, indent + STEP, 'return')
  return [{ start: child.getStart(sf), end: child.getEnd(), text: `(async ()${annotation} => {\n${body.join('\n')}\n${indent}})()` }]
}

function applyEdits(text, edits) {
  let out = text
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
  return out
}

function touches(a, b) {
  return a.start <= b.end && b.start <= a.end
}

/** One pass: converts every chain that holds no other then chain and meets no other edit. */
function onePass(text, rel) {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const calls = []
  const walk = (node) => {
    if (ts.isCallExpression(node) && isOuterLink(node)) {
      const chain = chainOf(node)
      if (chain.links.some((link) => link.name === 'then') && !isImportCall(chain.base)) calls.push(node)
    }
    ts.forEachChild(node, walk)
  }
  walk(sf)
  const edits = []
  const skipped = []
  const pending = []
  const touchedFunctions = new Set()
  calls.sort((a, b) => (a.end - a.pos) - (b.end - b.pos))
  for (const call of calls) {
    if (pending.some((other) => other.pos >= call.pos && other.end <= call.end)) continue
    const fn = enclosingFunction(call)
    if (fn && touchedFunctions.has(fn)) {
      pending.push(call)
      continue
    }
    try {
      const planned = planChain(sf, call)
      pending.push(call)
      if (planned.some((edit) => edits.some((other) => touches(edit, other)))) continue
      if (fn) touchedFunctions.add(fn)
      edits.push(...planned)
    } catch (error) {
      if (!(error instanceof Skip)) throw error
      skipped.push({ line: sf.getLineAndCharacterOfPosition(call.getStart(sf)).line + 1, reason: error.message })
    }
  }
  return { text: applyEdits(text, edits), changed: edits.length > 0, skipped }
}

/** Converts every chain it can; returns the new text and the chains it left. */
export function convertSource(text, rel) {
  let current = text
  let skipped = []
  for (let pass = 0; pass < 30; pass += 1) {
    const result = onePass(current, rel)
    current = result.text
    skipped = result.skipped
    if (!result.changed) break
  }
  return { text: current, skipped }
}

/** `.then` calls that are not on a lazy import(): what the `then-outside-lazy-import` ratchet counts. */
export const thenCount = thenOutsideLazyImportCount

/**
 * Drops the `await` an await-thenable lint message points at (1-based line and column),
 * with the parentheses this codemod put around a loose expression.
 */
export function dropAwaitAt(text, line, column) {
  const lines = splitLines(text)
  const row = lines[line - 1]
  const at = column - 1
  if (!row.startsWith('await ', at)) return text
  let rest = row.slice(at + 'await '.length)
  if (rest.startsWith('(') && rest.endsWith(')')) rest = rest.slice(1, -1)
  lines[line - 1] = row.slice(0, at) + rest
  return lines.join('\n')
}

function dropAwaits(reportPath) {
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
  for (const file of report) {
    const hits = file.messages.filter((message) => message.ruleId === '@typescript-eslint/await-thenable')
      .sort((a, b) => b.line - a.line || b.column - a.column)
    if (hits.length === 0) continue
    let text = fs.readFileSync(file.filePath, 'utf8')
    for (const hit of hits) text = dropAwaitAt(text, hit.line, hit.column)
    fs.writeFileSync(file.filePath, text)
    console.log(`dropped ${hits.length} await in ${path.relative(repoRoot, file.filePath)}`)
  }
}

/**
 * A then handed its value to a handler that takes none (`then(step)` on a void promise).
 * Where tsc says so (1-based line and column of the argument), the awaited argument
 * becomes its own statement before the call, and the call takes no argument.
 */
export function moveArgumentOut(text, rel, line, column) {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const at = sf.getPositionOfLineAndCharacter(line - 1, column - 1)
  let found
  const walk = (node) => {
    if (ts.isCallExpression(node) && node.arguments.length === 1 && node.arguments[0].getStart(sf) === at
      && ts.isAwaitExpression(node.arguments[0])) found = node
    ts.forEachChild(node, walk)
  }
  walk(sf)
  if (!found) return text
  let statement = found
  while (statement && !(ts.isStatement(statement) && (ts.isBlock(statement.parent) || ts.isSourceFile(statement.parent)))) statement = statement.parent
  if (!statement) return text
  const arg = found.arguments[0]
  const indent = lineIndent(sf, statement.getStart(sf))
  const withoutArg = text.slice(0, arg.getStart(sf)) + text.slice(arg.getEnd())
  const start = statement.getStart(sf)
  return `${withoutArg.slice(0, start)}${arg.getText(sf)}\n${indent}${withoutArg.slice(start)}`
}

function moveArguments(reportPath) {
  const hits = splitLines(fs.readFileSync(reportPath, 'utf8'))
    .map((row) => /^(.+?)\((\d+),(\d+)\): error TS2554: Expected 0 arguments, but got 1\./u.exec(row))
    .filter(Boolean)
    .map((match) => ({ rel: match[1], line: Number(match[2]), column: Number(match[3]) }))
  const byFile = Map.groupBy(hits, (hit) => hit.rel)
  for (const [rel, list] of byFile) {
    let text = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    for (const hit of [...new Map(list.map((h) => [`${h.line}:${h.column}`, h])).values()].sort((a, b) => b.line - a.line || b.column - a.column)) {
      text = moveArgumentOut(text, rel, hit.line, hit.column)
    }
    fs.writeFileSync(path.join(repoRoot, rel), text)
    console.log(`moved ${list.length} argument(s) out in ${rel}`)
  }
}

function main() {
  const args = process.argv.slice(2)
  const dropFrom = args.indexOf('--drop-await-from')
  if (dropFrom >= 0) return dropAwaits(args[dropFrom + 1])
  const moveFrom = args.indexOf('--move-argument-from')
  if (moveFrom >= 0) return moveArguments(args[moveFrom + 1])
  const write = args.includes('--write')
  const showAt = args.indexOf('--show')
  const show = showAt >= 0 ? Number(args[showAt + 1]) : 0
  const prefixes = args.filter((arg, index) => !arg.startsWith('--') && (showAt < 0 || index !== showAt + 1))
  const files = splitLines(execFileSync(gitBin, ['ls-files', 'src', 'electron'], { cwd: repoRoot, encoding: 'utf8' })
    ).filter((rel) => rel && isProductionSource(rel))
    .filter((rel) => prefixes.length === 0 || prefixes.some((prefix) => rel.startsWith(prefix)))
  let before = 0
  let after = 0
  let changedFiles = 0
  let shown = 0
  const reasons = new Map()
  for (const rel of files) {
    const text = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    const count = thenCount(text, rel)
    if (count === 0) continue
    before += count
    const result = convertSource(text, rel)
    after += thenCount(result.text, rel)
    for (const item of result.skipped) {
      reasons.set(item.reason, (reasons.get(item.reason) ?? 0) + 1)
      console.log(`left ${rel}:${item.line} ${item.reason}`)
    }
    if (result.text === text) continue
    changedFiles += 1
    if (shown < show) {
      shown += 1
      console.error(`=== ${rel}`)
    }
    if (write) fs.writeFileSync(path.join(repoRoot, rel), result.text)
    else console.log(`would change ${rel}`)
  }
  console.log(`then calls ${before} -> ${after}; files changed ${changedFiles}${write ? '' : ' (dry run)'}`)
  for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1])) console.log(`  ${n} ${reason}`)
}

if (import.meta.main) main()
