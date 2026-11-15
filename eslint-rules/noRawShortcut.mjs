// `poutine/no-raw-shortcut` (S1, item 80; shortcuts-audit section 5 test 1; RULE-1, UI-2): every
// keyboard shortcut is an entry of the shortcuts registry (shared/poutine-rules/rules/menu-actions.yaml),
// read through the shortcut owner src/app/keyboardMatch.ts. Outside the generated modules, code
// spells no accelerator string with Command or Control and tests no `event.key` letter together
// with `metaKey`/`ctrlKey`: either is a second, unregistered binding that can collide unseen.
// In-widget keys (arrows, Enter, Tab, Escape, Alt+arrow row moves) are not shortcuts and pass.

export const rawShortcutLiteralMessage = 'A shortcut is an entry of the shortcuts registry (menu-actions.yaml `shortcuts`), read through src/app/keyboardMatch.ts; do not spell an accelerator here (S1, RULE-1).'
export const rawShortcutKeyTestMessage = 'Match a Command/Control chord with the shortcut owner (src/app/keyboardMatch.ts) on a registry entry, not `event.key` with `metaKey`/`ctrlKey` (S1, RULE-1).'

const acceleratorPattern = /^(?:(?:CommandOrControl|Command|Cmd|Control|Ctrl|Meta|Alt|Option|Shift)\+)*(?:CommandOrControl|Command|Cmd|Control|Ctrl|Meta)\+\S/u

function isCommandModifier(node) {
  return node?.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' && (node.property.name === 'metaKey' || node.property.name === 'ctrlKey')
}

/** `x.key` or `x.key.toLowerCase()`/`toUpperCase()`. */
function isEventKey(node) {
  if (node?.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' && node.property.name === 'key') return true
  return node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && /^to(?:Lower|Upper)Case$/u.test(node.callee.property?.name ?? '') && isEventKey(node.callee.object)
}

/** A non-negated `metaKey`/`ctrlKey`, alone or among the operands of an `&&`/`||` chain. */
function chainTestsCommandModifier(node) {
  if (node?.type !== 'LogicalExpression') return isCommandModifier(node)
  return chainTestsCommandModifier(node.left) || chainTestsCommandModifier(node.right)
}

export const noRawShortcutRule = {
  meta: { type: 'problem', schema: [], messages: { literal: rawShortcutLiteralMessage, keyTest: rawShortcutKeyTestMessage } },
  create(context) {
    const reportLiteral = (node, value) => {
      if (typeof value === 'string' && acceleratorPattern.test(value)) context.report({ node, messageId: 'literal' })
    }
    return {
      Literal(node) { reportLiteral(node, node.value) },
      TemplateElement(node) { reportLiteral(node, node.value.cooked) },
      BinaryExpression(node) {
        if (node.operator !== '===' && node.operator !== '==') return
        const literal = [node.left, node.right].find((side) => side.type === 'Literal' && typeof side.value === 'string' && side.value.length === 1)
        const key = [node.left, node.right].find(isEventKey)
        if (!literal || !key) return
        // Only a conjunction: `(metaKey || ctrlKey) && key === 'z'` is a chord; `metaKey || key === ' '`
        // (a rejection list) is not.
        const ancestors = context.sourceCode.getAncestors(node)
        let child = node
        for (let index = ancestors.length - 1; index >= 0; index -= 1) {
          const ancestor = ancestors[index]
          if (ancestor.type !== 'LogicalExpression' || ancestor.operator !== '&&') return
          if (chainTestsCommandModifier(ancestor.left === child ? ancestor.right : ancestor.left)) {
            context.report({ node, messageId: 'keyTest' })
            return
          }
          child = ancestor
        }
      },
    }
  },
}
