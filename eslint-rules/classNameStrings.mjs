// Shared string walking for the UI-1 className rules (textButtonPrimitive.mjs,
// menuItemPrimitive.mjs): every string literal and template chunk inside a
// className expression, so `cx('…')` and template classes are checked too.

function stringParts(node) {
  if (!node) return []
  if (node.type === 'Literal' && typeof node.value === 'string') return [node]
  if (node.type === 'TemplateLiteral') return node.quasis
  return []
}

export function partText(node) {
  return node.type === 'TemplateElement' ? (node.value.cooked ?? node.value.raw) : node.value
}

/** Every string literal / template chunk inside `root` (a className expression). */
export function collectStrings(root, sourceCode) {
  const found = []
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return
    found.push(...stringParts(node))
    if (node.type === 'TemplateLiteral') {
      node.expressions.forEach(visit)
      return
    }
    for (const key of sourceCode.visitorKeys[node.type] ?? []) {
      const child = node[key]
      if (Array.isArray(child)) child.forEach(visit)
      else visit(child)
    }
  }
  visit(root)
  return found
}
