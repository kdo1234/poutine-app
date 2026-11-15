// `poutine/no-html-sink` (SEC-2, docs/technical-guide.md#architecture-principles):
// untrusted content — note bodies, synced files, web clips, LLM output, pack
// content — is rendered inertly. Nothing in src/ or electron/ parses HTML into
// the live document: the rule reports
//   - any `innerHTML` / `outerHTML` member (read or write),
//   - `insertAdjacentHTML(…)`, `createContextualFragment(…)`,
//   - `document.write(…)` / `document.writeln(…)`,
//   - a JSX `dangerouslySetInnerHTML` attribute or a `dangerouslySetInnerHTML`
//     object property (React.createElement props).
// Parse untrusted HTML with `DOMParser` (an inert document) and copy an
// allowlisted set of attributes (src/domain/markdownHtmlImage.ts), or render
// text nodes / React elements.
//
// Code inside a string (a sample, an isolated-world probe script) is
// not live-document code and is not reported. The explicit allowlist below is
// what eslint.config.js exempts; every entry carries its reason.
//
// Imported by both eslint.config.js (to enforce it) and
// untrustedContentSinks.test.mjs (to unit-test it against fixtures).

export const htmlSinkAllowlist = {
  '**/*.test.{ts,tsx}': 'jsdom tests build DOM fixtures from test-owned literals; nothing untrusted reaches them.',
  'src/test/**/*.{ts,tsx}': 'shared test harness (jsdom fixtures), not shipped code.',
}

export const htmlSinkMessage =
  'SEC-2 (untrusted content is rendered inertly): do not parse HTML into the live document. ' +
  'Use DOMParser plus an attribute allowlist (src/domain/markdownHtmlImage.ts), text nodes or React elements; ' +
  'an exemption goes in htmlSinkAllowlist (eslint-rules/untrustedContentSinks.mjs) with a reason.'

const htmlMembers = new Set(['innerHTML', 'outerHTML'])
const htmlCalls = new Set(['insertAdjacentHTML', 'createContextualFragment'])
const documentWrites = new Set(['write', 'writeln'])

function memberName(node) {
  if (node.type !== 'MemberExpression') return null
  if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : null
  return node.property.type === 'Literal' && typeof node.property.value === 'string' ? node.property.value : null
}

function propertyKeyName(node) {
  if (node.computed) return node.key.type === 'Literal' ? node.key.value : null
  return node.key.type === 'Identifier' ? node.key.name : node.key.type === 'Literal' ? node.key.value : null
}

export const noHtmlSinkRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid HTML-parsing sinks on the live document (SEC-2).' },
    schema: [],
    messages: { htmlSink: htmlSinkMessage },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: 'htmlSink' })
    return {
      MemberExpression(node) {
        if (htmlMembers.has(memberName(node))) report(node)
      },
      CallExpression(node) {
        const callee = node.callee
        const name = memberName(callee)
        if (!name) return
        if (htmlCalls.has(name)) report(node)
        else if (documentWrites.has(name) && callee.object.type === 'Identifier' && callee.object.name === 'document') report(node)
      },
      JSXAttribute(node) {
        if (node.name?.type === 'JSXIdentifier' && node.name.name === 'dangerouslySetInnerHTML') report(node)
      },
      Property(node) {
        if (propertyKeyName(node) === 'dangerouslySetInnerHTML') report(node)
      },
    }
  },
}
