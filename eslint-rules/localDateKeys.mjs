// `poutine/no-utc-date-key` (STORE-5, docs/technical-guide.md#architecture-principles):
// user-facing dates and "today" are local calendar days from src/domain/dateKeys.ts
// (`localDateKey`, `addDaysToDateKey`, …). `date.toISOString().slice(0, 10)` is the
// UTC day — tomorrow for a US user in the evening — so the rule reports
//   - `….toISOString().slice(0, 10)` / `.substring(0, 10)` / `.substr(0, 10)`,
//   - `….toISOString().split('T')`,
//   - a stored timestamp field (`createdAt`, `updatedAt`, any `…At`: a UTC instant,
//     STORE-10) cut to its first ten characters, `note.createdAt.slice(0, 10)` or
//     `(row.createdAt ?? '').slice(0, 10)`: that is the UTC day of the instant too.
// Storage timestamps stay full ISO UTC with milliseconds (`toISOString()` itself is fine).
//
// The explicit allowlist below is what eslint.config.js exempts; every entry
// carries its reason (a value that really is a UTC calendar day). A single site that
// parses a UTC-midnight value (src/domain/objectSchemas.ts' two TOML date fields) carries
// an inline `eslint-disable-next-line poutine/no-utc-date-key -- <reason>` instead of a
// whole-file exemption, so a new UTC day key elsewhere in that file still fails.
//
// Imported by both eslint.config.js (to enforce it) and localDateKeys.test.mjs.

export const utcDateKeyAllowlist = {
  'src/domain/dateKeys.ts': 'the owner of date keys; documents the UTC pitfall.',
  'src/services/trackerMirror/jiraAdf.ts': 'Jira ADF `date` nodes are UTC-midnight epoch milliseconds naming a calendar day.',
  '**/*.test.{ts,tsx}': 'tests build UTC fixture keys and demonstrate the UTC pitfall.',
  'src/test/**/*.{ts,tsx}': 'shared test harness, not shipped code.',
}

export const utcDateKeyMessage =
  'STORE-5 (user dates are local): `toISOString().slice(0, 10)` is the UTC day, not the user\'s day. ' +
  'Use localDateKey()/addDaysToDateKey() from src/domain/dateKeys.ts; a value that really is a UTC day goes in ' +
  'utcDateKeyAllowlist (eslint-rules/localDateKeys.mjs) with a reason.'

const sliceMethods = new Set(['slice', 'substring', 'substr'])

function memberName(node) {
  if (node?.type !== 'MemberExpression') return null
  if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : null
  return node.property.type === 'Literal' && typeof node.property.value === 'string' ? node.property.value : null
}

function isToIsoStringCall(node) {
  return node?.type === 'CallExpression' && memberName(node.callee) === 'toISOString'
}

/** `x.createdAt`, `x?.updatedAt`, `(x.lastRunAt ?? '')`: a stored timestamp field (`…At`). */
function isTimestampField(node) {
  let current = node
  while (current?.type === 'ChainExpression' || current?.type === 'TSNonNullExpression') current = current.expression
  if (current?.type === 'LogicalExpression') return isTimestampField(current.left)
  const name = memberName(current)
  return typeof name === 'string' && /^[a-z][A-Za-z]*At$/u.test(name)
}

function literalValue(node) {
  return node?.type === 'Literal' ? node.value : undefined
}

export const noUtcDateKeyRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid UTC calendar-day keys built from toISOString() (STORE-5).' },
    schema: [],
    messages: { utcDateKey: utcDateKeyMessage },
  },
  create(context) {
    return {
      CallExpression(node) {
        const name = memberName(node.callee)
        if (!name) return
        const [first, second] = node.arguments
        if (sliceMethods.has(name) && literalValue(first) === 0 && literalValue(second) === 10 && isTimestampField(node.callee.object)) {
          context.report({ node, messageId: 'utcDateKey' })
          return
        }
        if (!isToIsoStringCall(node.callee.object)) return
        if (sliceMethods.has(name) && literalValue(first) === 0 && literalValue(second) === 10) {
          context.report({ node, messageId: 'utcDateKey' })
        } else if (name === 'split' && literalValue(first) === 'T') {
          context.report({ node, messageId: 'utcDateKey' })
        }
      },
    }
  },
}
