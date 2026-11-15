/**
 * The rule expression evaluator: the one parser the app and `npm run rules:check` both run.
 * A leaf module (plain `node` loads it directly), so it imports only the tokenizer with its .ts extension.
 * `ruleValueIsTruthy` treats arrays as false.
 */

import { tokenizeRuleExpression, type RuleToken } from './ruleExpressionTokens.ts'

export type RuleScope = {
  task?: Record<string, unknown>
  record?: Record<string, unknown>
  capabilities?: Record<string, boolean>
  context?: { today: string; currentUserId: string }
  canDelete?: boolean
  today?: string
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== ''
}

function sizeOf(value: unknown): number {
  if (Array.isArray(value)) return value.length
  if (typeof value === 'string') return value.length
  return 0
}

function ruleValueIsTruthy(value: unknown): boolean {
  return value === true || (typeof value === 'string' && value !== '') || (typeof value === 'number' && value !== 0)
}

function comparableRuleValue(value: unknown): string | number | boolean {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  return ''
}

function resolveRuleIdentifier(identifier: string, scope: RuleScope): unknown {
  const [root, ...path] = identifier.split('.')
  if (!root) return undefined
  const roots: Record<string, unknown> = {
    task: scope.task,
    record: scope.record,
    capabilities: scope.capabilities,
    context: scope.context,
    currentUserId: scope.context?.currentUserId,
    canDelete: scope.canDelete,
    today: scope.today,
  }
  let value = roots[root]
  for (const key of path) {
    if (!value || typeof value !== 'object') return undefined
    // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop -- a read-only walk down the scope; nothing is assigned
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

class RuleExpressionParser {
  private index = 0
  private readonly tokens: readonly RuleToken[]
  private readonly scope: RuleScope
  private readonly onIdentifier?: (identifier: string) => void

  constructor(tokens: readonly RuleToken[], scope: RuleScope, onIdentifier?: (identifier: string) => void) {
    this.tokens = tokens
    this.scope = scope
    this.onIdentifier = onIdentifier
  }

  parse(): unknown {
    const value = this.parseOr()
    const trailing = this.peek()
    if (trailing) throw new Error(`Unexpected trailing tokens in rule expression near ${JSON.stringify(trailing)}`)
    return value
  }

  private parseOr(): unknown {
    let value = this.parseAnd()
    while (this.matchOperator('||')) {
      const right = this.parseAnd()
      value = ruleValueIsTruthy(value) || ruleValueIsTruthy(right)
    }
    return value
  }

  private parseAnd(): unknown {
    let value = this.parseComparison()
    while (this.matchOperator('&&')) {
      const right = this.parseComparison()
      value = ruleValueIsTruthy(value) && ruleValueIsTruthy(right)
    }
    return value
  }

  private parseComparison(): unknown {
    const left = this.parseUnary()
    const operator = this.matchComparisonOperator()
    if (!operator) return left
    const right = this.parseUnary()
    return compareRuleValues(left, operator, right)
  }

  private parseUnary(): unknown {
    if (this.matchOperator('!')) return !ruleValueIsTruthy(this.parseUnary())
    return this.parsePrimary()
  }

  private parsePrimary(): unknown {
    const token = this.advance()
    if (!token) throw new Error('Unexpected end of rule expression')
    if (token.type === 'string' || token.type === 'boolean' || token.type === 'number') return token.value
    if (token.type === 'identifier') {
      if (this.matchParen('(')) {
        const value = this.parseOr()
        this.expectParen(')')
        if (token.value === 'has') return hasValue(value)
        if (token.value === 'size') return sizeOf(value)
        throw new Error(`Unsupported rule function: ${token.value}`)
      }
      this.onIdentifier?.(token.value)
      return resolveRuleIdentifier(token.value, this.scope)
    }
    if (token.type === 'paren' && token.value === '(') {
      const value = this.parseOr()
      this.expectParen(')')
      return value
    }
    throw new Error('Unexpected token in rule expression')
  }

  private matchComparisonOperator(): RuleToken['value'] | undefined {
    const token = this.peek()
    if (token?.type !== 'operator' || !['==', '!=', '<', '<=', '>', '>='].includes(token.value)) return undefined
    this.index += 1
    return token.value
  }

  private matchOperator(value: RuleToken['value']): boolean {
    const token = this.peek()
    if (token?.type !== 'operator' || token.value !== value) return false
    this.index += 1
    return true
  }

  private matchParen(value: '(' | ')'): boolean {
    const token = this.peek()
    if (token?.type !== 'paren' || token.value !== value) return false
    this.index += 1
    return true
  }

  private expectParen(value: '(' | ')'): void {
    if (!this.matchParen(value)) throw new Error(`Expected ${value} in rule expression`)
  }

  private advance(): RuleToken | undefined {
    const token = this.peek()
    if (token) this.index += 1
    return token
  }

  private peek(): RuleToken | undefined {
    return this.tokens[this.index]
  }
}

function compareRuleValues(left: unknown, operator: RuleToken['value'], right: unknown): boolean {
  const leftComparable = comparableRuleValue(left)
  const rightComparable = comparableRuleValue(right)
  if (operator === '==') return leftComparable === rightComparable
  if (operator === '!=') return leftComparable !== rightComparable
  if (operator === '<') return leftComparable < rightComparable
  if (operator === '<=') return leftComparable <= rightComparable
  if (operator === '>') return leftComparable > rightComparable
  if (operator === '>=') return leftComparable >= rightComparable
  return false
}

export function evaluateRuleExpression(expression: string, scope: RuleScope, tokenCache: Map<string, RuleToken[]> = new Map()): boolean {
  const tokens = tokenCache.get(expression) ?? tokenizeRuleExpression(expression)
  tokenCache.set(expression, tokens)
  return ruleValueIsTruthy(new RuleExpressionParser(tokens, scope).parse())
}

const fieldConditionTokens = new Map<string, RuleToken[]>()

/**
 * A form field's `showWhen`: the rule language over `record` (the record with its draft on top)
 * and `today`. Every string is trimmed first, so whitespace counts as empty, as the panels' own
 * checks did. Tokens are cached by expression: this runs per field per keystroke.
 */
export function evaluateFieldCondition(expression: string, record: Readonly<Record<string, unknown>>, today: string): boolean {
  const scoped = Object.fromEntries(Object.entries(record).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]))
  return evaluateRuleExpression(expression, { record: scoped, today }, fieldConditionTokens)
}

/** Identifiers an expression reads, in order; throws on bad syntax. Parses with the parser the app runs. */
export function ruleExpressionIdentifiers(expression: string): string[] {
  const seen: string[] = []
  const parser = new RuleExpressionParser(tokenizeRuleExpression(expression), {}, (identifier) => seen.push(identifier))
  parser.parse()
  return seen
}
