import { tokenizeRuleExpression, type RuleToken } from '../../domain/ruleExpressionTokens'
import { deriveKindSchema } from './schema'
import { sqlIdentifier } from './sqlConnection'
import { sameVaultSql } from './vaultScope'
import type { ReadModelListKind } from './types'
import { boundedCache } from '../../domain/boundedCache'

/**
 * Compiles a rule expression (the CEL subset of shared/poutine-rules, e.g. a
 * task-list.yaml filter) to a SQL predicate over one read-model row, so a
 * YAML rule is the single definition of both the in-memory filter and the
 * list SQL.
 *
 * - `<root>.<field>` (root = the rule's record name, `task` for task-list.yaml)
 *   is the owner-table column `<alias>."<field>"`.
 * - `has(<root>.<field>)` is `(column IS NOT NULL AND column <> '')`.
 * - `size(<root>.<field>)` on a join field counts the field's join-table rows;
 *   `size(...) == 0` / `> 0` compile to NOT EXISTS / EXISTS.
 * - Free identifiers (`today`) are bound as `?` parameters from `bindings`.
 * - String/number literals are inlined; `true`/`false` are 1/0. A predicate
 *   that is the literal `true` compiles to `null` (no clause).
 *
 * Comparisons follow SQLite: a comparison with NULL is not true. The rules
 * guard optional fields with has(), and `!` over anything but has()/size()
 * is wrapped as `NOT coalesce(<expr>, 0)` so a NULL comparison negates to true.
 */
export type RuleSql = { sql: string; params: Array<string | number> } | null

type Node =
  | { type: 'literal'; value: string | number | boolean }
  | { type: 'column'; field: string }
  | { type: 'binding'; name: string }
  | { type: 'has'; field: string }
  | { type: 'size'; field: string }
  | { type: 'not'; operand: Node }
  | { type: 'logical'; operator: '&&' | '||'; left: Node; right: Node }
  | { type: 'compare'; operator: '==' | '!=' | '<' | '<=' | '>' | '>='; left: Node; right: Node }

/** Y13: parsed rule expressions per root, least recently used evicted (a rule is parsed again). */
export const parsedRuleCacheSize = 256
const parsedRules = boundedCache<string, Node>(parsedRuleCacheSize)

/** How many parsed rules the cache holds now (tests). */
export function parsedRuleCacheEntries(): number {
  return parsedRules.size()
}

export function compileRuleSql(
  expression: string,
  scope: { root: string; kind: ReadModelListKind; alias: string; bindings: Record<string, string | number> },
): RuleSql {
  let node = parsedRules.get(`${scope.root}:${expression}`)
  if (!node) {
    node = new RuleSqlParser(tokenizeRuleExpression(expression), scope.root).parse()
    parsedRules.set(`${scope.root}:${expression}`, node)
  }
  if (node.type === 'literal' && node.value === true) return null
  const params: Array<string | number> = []
  const sql = emit(node, scope, params)
  return { sql, params }
}

function emit(node: Node, scope: { kind: ReadModelListKind; alias: string; bindings: Record<string, string | number> }, params: Array<string | number>): string {
  switch (node.type) {
    case 'literal':
      if (typeof node.value === 'boolean') return node.value ? '1' : '0'
      if (typeof node.value === 'number') return String(node.value)
      return `'${node.value.replaceAll("'", "''")}'`
    case 'column':
      return `${scope.alias}.${sqlIdentifier(node.field)}`
    case 'binding': {
      const value = scope.bindings[node.name]
      if (value === undefined) throw new Error(`Rule SQL has no binding for ${node.name}.`)
      params.push(value)
      return '?'
    }
    case 'has': {
      const column = `${scope.alias}.${sqlIdentifier(node.field)}`
      return `(${column} IS NOT NULL AND ${column} <> '')`
    }
    case 'size':
      return `(SELECT COUNT(*) FROM ${joinRowsSql(node.field, scope)})`
    case 'not':
      return node.operand.type === 'has' || node.operand.type === 'size'
        ? `NOT ${emit(node.operand, scope, params)}`
        : `NOT coalesce(${emit(node.operand, scope, params)}, 0)`
    case 'logical':
      return `(${emit(node.left, scope, params)} ${node.operator === '&&' ? 'AND' : 'OR'} ${emit(node.right, scope, params)})`
    case 'compare': {
      const sizeTest = sizeExistence(node)
      if (sizeTest) return `${sizeTest.exists ? '' : 'NOT '}EXISTS (SELECT 1 FROM ${joinRowsSql(sizeTest.field, scope)})`
      const operator = node.operator === '==' ? '=' : node.operator === '!=' ? '<>' : node.operator
      // The JS evaluator reads a missing value as '' (comparableRuleValue); SQL's NULL compares as unknown.
      const nullAsEmpty = (side: Node, sql: string) => (side.type === 'column' ? `coalesce(${sql}, '')` : sql)
      const emptyLiteral = (side: Node) => side.type === 'literal' && side.value === ''
      const treatMissing = node.operator === '!=' || node.operator === '<' || node.operator === '<=' || emptyLiteral(node.left) || emptyLiteral(node.right)
      const left = emit(node.left, scope, params)
      const right = emit(node.right, scope, params)
      return `${treatMissing ? nullAsEmpty(node.left, left) : left} ${operator} ${treatMissing ? nullAsEmpty(node.right, right) : right}`
    }
  }
}

/** `size(x) == 0` / `size(x) > 0` / `size(x) != 0` as a (NOT) EXISTS test. */
function sizeExistence(node: Extract<Node, { type: 'compare' }>) {
  if (node.left.type !== 'size' || node.right.type !== 'literal' || node.right.value !== 0) return null
  if (node.operator === '==') return { field: node.left.field, exists: false }
  if (node.operator === '>' || node.operator === '!=') return { field: node.left.field, exists: true }
  return null
}

function joinRowsSql(field: string, scope: { kind: ReadModelListKind; alias: string }) {
  const join = deriveKindSchema(scope.kind).joins.find((item) => item.sourceField === field)
  if (!join) throw new Error(`Rule SQL size(${field}) needs a ${scope.kind} join field.`)
  const alias = `rule_${field}`
  return `${sqlIdentifier(join.tableName)} ${alias} WHERE ${sameVaultSql(alias, scope.alias)} AND ${alias}.${sqlIdentifier(join.ownerColumn)} = ${scope.alias}."id"`
}

class RuleSqlParser {
  private index = 0
  private readonly tokens: readonly RuleToken[]
  private readonly root: string

  constructor(tokens: readonly RuleToken[], root: string) {
    this.tokens = tokens
    this.root = root
  }

  parse(): Node {
    const node = this.parseOr()
    if (this.tokens[this.index]) throw new Error('Unexpected trailing tokens in rule expression')
    return node
  }

  private parseOr(): Node {
    let node = this.parseAnd()
    while (this.matchOperator('||')) node = { type: 'logical', operator: '||', left: node, right: this.parseAnd() }
    return node
  }

  private parseAnd(): Node {
    let node = this.parseComparison()
    while (this.matchOperator('&&')) node = { type: 'logical', operator: '&&', left: node, right: this.parseComparison() }
    return node
  }

  private parseComparison(): Node {
    const left = this.parseUnary()
    const token = this.tokens[this.index]
    if (token?.type !== 'operator' || !['==', '!=', '<', '<=', '>', '>='].includes(token.value)) return left
    this.index += 1
    return { type: 'compare', operator: token.value as Extract<Node, { type: 'compare' }>['operator'], left, right: this.parseUnary() }
  }

  private parseUnary(): Node {
    if (this.matchOperator('!')) return { type: 'not', operand: this.parseUnary() }
    return this.parsePrimary()
  }

  private parsePrimary(): Node {
    const token = this.tokens[this.index++]
    if (!token) throw new Error('Unexpected end of rule expression')
    if (token.type === 'string' || token.type === 'number' || token.type === 'boolean') return { type: 'literal', value: token.value }
    if (token.type === 'paren' && token.value === '(') {
      const node = this.parseOr()
      this.expectClose()
      return node
    }
    if (token.type !== 'identifier') throw new Error('Unexpected token in rule expression')
    if (this.tokens[this.index]?.type === 'paren' && this.tokens[this.index]?.value === '(') {
      this.index += 1
      const argument = this.parseOr()
      this.expectClose()
      if (argument.type !== 'column') throw new Error(`Rule SQL ${token.value}() takes a ${this.root} field.`)
      if (token.value === 'has') return { type: 'has', field: argument.field }
      if (token.value === 'size') return { type: 'size', field: argument.field }
      throw new Error(`Unsupported rule function: ${token.value}`)
    }
    const [root = '', ...path] = token.value.split('.')
    if (root === this.root) {
      if (path.length !== 1) throw new Error(`Rule SQL supports only direct ${this.root} fields: ${token.value}`)
      return { type: 'column', field: path[0] ?? '' }
    }
    if (path.length) throw new Error(`Rule SQL cannot read ${token.value}.`)
    return { type: 'binding', name: root }
  }

  private matchOperator(value: string) {
    const token = this.tokens[this.index]
    if (token?.type !== 'operator' || token.value !== value) return false
    this.index += 1
    return true
  }

  private expectClose() {
    const token = this.tokens[this.index++]
    if (token?.type !== 'paren' || token.value !== ')') throw new Error('Expected ) in rule expression')
  }
}
