// `poutine/no-raw-href` (SEC-2, docs/technical-guide.md#architecture-principles):
// a link target computed at run time comes from untrusted content (a note, a
// web clip, a synced record, a Learn pack, model output), and on iOS any
// scheme opens on tap. So a JSX `href={…}` and the URL of `window.open(…)`
// must be one of
//   - a string literal, or a template literal whose literal head fixes the
//     target (`#…`, `/x…`, or `https://host…`, `mailto:x…`, `poutine:x…`);
//   - a call to `safeExternalUrl(…)` (src/domain/safeExternalUrl.ts);
//   - `undefined` / `null`, or `a ?? b`, `a || b`, `c ? a : b` of safe values;
//   - a `const` whose initializer is safe.
// Imported by eslint.config.js (to enforce it) and safeExternalUrls.test.mjs.

export const rawHrefMessage =
  'SEC-2 (one URL allowlist): pass a computed link target through safeExternalUrl() ' +
  '(src/domain/safeExternalUrl.ts) before using it as an href or opening it.'

/**
 * A template's literal head fixes the scheme and host: an in-page `#…` anchor, a
 * same-origin `/x…` path (not `//`, which names a host), or an allowlisted scheme
 * followed by at least one literal character of its target.
 */
function safeTemplateHead(head) {
  if (head.startsWith('#')) return true
  if (head.startsWith('/')) return head.length >= 2 && head[1] !== '/'
  return ['https://', 'http://', 'mailto:', 'poutine:'].some((prefix) => head.startsWith(prefix) && head.length > prefix.length && !head.slice(prefix.length).startsWith('/'))
}

function isSafe(node, context, depth = 0) {
  if (!node || depth > 6) return false
  switch (node.type) {
    case 'Literal':
      return node.value === null || typeof node.value === 'string'
    case 'TemplateLiteral':
      return node.expressions.length === 0 || safeTemplateHead(node.quasis[0]?.value.cooked ?? '')
    case 'CallExpression':
      return node.callee.type === 'Identifier' && node.callee.name === 'safeExternalUrl'
    case 'LogicalExpression':
      return isSafe(node.left, context, depth + 1) && isSafe(node.right, context, depth + 1)
    case 'ConditionalExpression':
      return isSafe(node.consequent, context, depth + 1) && isSafe(node.alternate, context, depth + 1)
    case 'TSNonNullExpression':
    case 'TSAsExpression':
      return isSafe(node.expression, context, depth + 1)
    case 'Identifier': {
      if (node.name === 'undefined') return true
      const scope = context.sourceCode.getScope(node)
      for (let current = scope; current; current = current.upper) {
        const variable = current.set.get(node.name)
        if (!variable) continue
        const definition = variable.defs[0]
        if (!definition || definition.type !== 'Variable' || definition.parent.kind !== 'const') return false
        return isSafe(definition.node.init, context, depth + 1)
      }
      return false
    }
    default:
      return false
  }
}

function isWindowOpen(callee) {
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier' && callee.property.name === 'open') {
    return callee.object.type === 'Identifier' && (callee.object.name === 'window' || callee.object.name === 'globalThis')
  }
  return false
}

export const noRawHrefRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Computed link targets go through safeExternalUrl (SEC-2).' },
    schema: [],
    messages: { rawHref: rawHrefMessage },
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'href') return
        if (!node.value || node.value.type === 'Literal') return
        if (node.value.type !== 'JSXExpressionContainer') return
        if (!isSafe(node.value.expression, context)) context.report({ node, messageId: 'rawHref' })
      },
      CallExpression(node) {
        if (!isWindowOpen(node.callee)) return
        const [url] = node.arguments
        if (url && !isSafe(url, context)) context.report({ node, messageId: 'rawHref' })
      },
    }
  },
}
