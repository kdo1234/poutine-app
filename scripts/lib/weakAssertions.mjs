/**
 * TQ7 `weak-only-assertion-tests`: a test whose every `expect` assertion is weak. Weak is a
 * truthiness or definedness check (toBeTruthy, toBeDefined), a bare `toHaveBeenCalled()`, any
 * negated matcher (an absence check, `not.toThrow`), or a query that found nothing
 * (`expect(queryByText(...)).toBeNull()`). A null or undefined result of the code under test is a value check.
 * An absence-only test proves nothing on its own: it pairs with a positive check of what is there.
 * A test with no `expect` (helper or `assert` checks) is not counted, and an `assert` call is a
 * strong check. Read from the syntax tree, one test call (`it`/`test`, `.each`, `.only`, ...) at a time.
 */
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'
import { scriptKindFor } from './voidCalls.mjs'

const weakMatchers = new Set(['toBeTruthy', 'toBeDefined'])
const emptyMatchers = new Set(['toBeNull', 'toBeUndefined', 'toBeFalsy'])
const skippedModifiers = new Set(['skip', 'todo'])
const weakWords = /\bnot\s*\??\.|\b(?:toBeTruthy|toBeDefined|toBeNull|toBeUndefined|toBeFalsy|toHaveBeenCalled)\b/u

/** The root name of a callee chain (`it.each(t)` → it), or null when a skip or todo is on the way. */
function testCallRoot(node) {
  let current = node
  for (;;) {
    if (ts.isCallExpression(current)) current = current.expression
    else if (ts.isPropertyAccessExpression(current)) {
      if (skippedModifiers.has(current.name.text)) return null
      current = current.expression
    } else return ts.isIdentifier(current) ? current.text : null
  }
}

/** `expect(...)`, `expect.soft(...)` or `expect.poll(...)`. */
function isExpectCall(node) {
  if (!ts.isCallExpression(node)) return false
  const callee = node.expression
  if (ts.isIdentifier(callee)) return callee.text === 'expect'
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'expect' && callee.name.text !== 'assertions' && callee.name.text !== 'hasAssertions'
}

/** `expect(queryBy...(...))`: the subject is a lookup (`query*`) whose miss is an absence. */
function expectsQuery(expectCall) {
  let subject = expectCall.arguments[0]
  while (subject && (ts.isParenthesizedExpression(subject) || ts.isAwaitExpression(subject))) subject = subject.expression
  if (!subject || !ts.isCallExpression(subject)) return false
  const callee = subject.expression
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
  return name.startsWith('query')
}

/** A matcher call `expect(x)[.not|.resolves|.rejects].matcher(args)`: whether it is weak, or null when it is no expect matcher. */
function matcherStrength(call) {
  if (!ts.isPropertyAccessExpression(call.expression)) return null
  const matcher = call.expression.name.text
  let negated = false
  let current = call.expression.expression
  while (ts.isPropertyAccessExpression(current)) {
    if (current.name.text === 'not') negated = true
    else if (current.name.text !== 'resolves' && current.name.text !== 'rejects') return null
    current = current.expression
  }
  if (!isExpectCall(current)) return null
  if (negated || weakMatchers.has(matcher) || (emptyMatchers.has(matcher) && expectsQuery(current))) return 'weak'
  if (matcher === 'toHaveBeenCalled' && call.arguments.length === 0) return 'weak'
  return 'strong'
}

function isAssertCall(call) {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text === 'assert'
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'assert'
}

function onlyWeakAssertions(body) {
  let weak = 0
  let strong = 0
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const strength = matcherStrength(node)
      if (strength === 'weak') weak += 1
      else if (strength === 'strong' || isAssertCall(node)) strong += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(body)
  return weak > 0 && strong === 0
}

/**
 * @param {string} source
 * @param {string} rel
 * @returns {number} the tests in the file whose assertions are all weak
 */
export function weakOnlyAssertionTests(source, rel) {
  const kind = scriptKindFor(rel)
  // A weak matcher needs one of these words; a file with none is not parsed (TEST-WAITS: RAT-1's time).
  if (!kind || !weakWords.test(source)) return 0
  const file = parsedSource(rel, source, kind)
  let count = 0
  const visit = (node) => {
    if (ts.isCallExpression(node) && ['it', 'test'].includes(testCallRoot(node.expression) ?? '')) {
      const callback = [...node.arguments].reverse().find((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))
      if (callback && onlyWeakAssertions(callback.body)) count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return count
}
