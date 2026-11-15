/**
 * Tokenizer for the CEL-subset rule expressions in shared/poutine-rules
 * (`==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `!`, parentheses, `has()` /
 * `size()`, string/number/boolean literals and dotted identifiers). Shared by
 * the in-memory evaluator (poutineRules.ts) and the read-model SQL compiler
 * (src/services/readModel/ruleSql.ts), so both read the same language.
 */

export type RuleToken =
  | { type: 'identifier'; value: string }
  | { type: 'string'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'number'; value: number }
  | { type: 'operator'; value: '==' | '!=' | '<' | '<=' | '>' | '>=' | '&&' | '||' | '!' }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'comma'; value: ',' }

const twoCharacterRuleOperators = ['==', '!=', '<=', '>=', '&&', '||'] as const
const oneCharacterRuleOperators = ['<', '>', '!'] as const

export function tokenizeRuleExpression(expression: string): RuleToken[] {
  const tokens: RuleToken[] = []
  let index = 0
  while (index < expression.length) {
    const char = expression[index] ?? ''
    if (/\s/u.test(char)) {
      index += 1
      continue
    }
    const two = expression.slice(index, index + 2)
    if (isTwoCharacterRuleOperator(two)) {
      tokens.push({ type: 'operator', value: two })
      index += 2
      continue
    }
    if (isOneCharacterRuleOperator(char)) {
      tokens.push({ type: 'operator', value: char })
      index += 1
      continue
    }
    if (char === '(' || char === ')') {
      tokens.push({ type: 'paren', value: char })
      index += 1
      continue
    }
    if (char === ',') {
      tokens.push({ type: 'comma', value: ',' })
      index += 1
      continue
    }
    if (char === "'") {
      const end = expression.indexOf("'", index + 1)
      if (end < 0) throw new Error(`Unterminated string in rule expression: ${expression}`)
      tokens.push({ type: 'string', value: expression.slice(index + 1, end) })
      index = end + 1
      continue
    }
    const numberMatch = /^\d+(?:\.\d+)?/u.exec(expression.slice(index))
    if (numberMatch) {
      tokens.push({ type: 'number', value: Number(numberMatch[0]) })
      index += numberMatch[0].length
      continue
    }
    const identifierMatch = /^[A-Za-z_][A-Za-z0-9_.]*/u.exec(expression.slice(index))
    if (identifierMatch) {
      const value = identifierMatch[0]
      if (value === 'true' || value === 'false') tokens.push({ type: 'boolean', value: value === 'true' })
      else tokens.push({ type: 'identifier', value })
      index += value.length
      continue
    }
    throw new Error(`Unsupported token in rule expression: ${expression.slice(index)}`)
  }
  return tokens
}

function isTwoCharacterRuleOperator(value: string): value is (typeof twoCharacterRuleOperators)[number] {
  return twoCharacterRuleOperators.includes(value as (typeof twoCharacterRuleOperators)[number])
}

function isOneCharacterRuleOperator(value: string): value is (typeof oneCharacterRuleOperators)[number] {
  return oneCharacterRuleOperators.includes(value as (typeof oneCharacterRuleOperators)[number])
}
