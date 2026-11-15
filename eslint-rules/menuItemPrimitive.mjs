// `poutine/no-raw-menuitem`: menu rows are `MenuItem` only
// (docs/ui-component-strategy.md "Atom Controls" → MenuItem). The primitive
// lives in src/components/FormAtoms.tsx, which eslint.config.js exempts
// (`menuItemPrimitiveFiles`). Everywhere else the rule reports
//   - a JSX element with a literal `role="menuitem"`, `"menuitemcheckbox"` or
//     `"menuitemradio"` (also `role={'menuitem'}`), and
//   - the `button-menu-row` role class in a JSX `className` (string literal,
//     template literal, or any string inside its expression, e.g. `cx(…)`),
// so a menu, listbox or sheet row composes MenuItem (its `role`, `variant` and
// `bare` props cover option rows, role-less sheet rows and icon-grid menus)
// instead of restyling a raw <button>.
//
// Imported by eslint-rules/poutineLocalRules.mjs (enforced through
// eslint.config.js) and menuItemPrimitive.test.mjs (fixtures).

import { collectStrings, partText } from './classNameStrings.mjs'

export const menuItemPrimitiveFiles = ['src/components/FormAtoms.tsx']

const menuRoles = new Set(['menuitem', 'menuitemcheckbox', 'menuitemradio'])
const rawMenuRowClassPattern = /(^|\s)button-menu-row(\s|$)/

export const rawMenuItemMessage =
  'UI-1 (compose shared primitives): raw menu row (`role="menuitem"` or `button-menu-row`): use MenuItem ' +
  '(src/components/FormAtoms.tsx); its `role`, `variant` and `bare` props cover option, sheet and icon rows.'


function literalAttributeValue(value) {
  if (!value) return null
  if (value.type === 'Literal' && typeof value.value === 'string') return value.value
  if (value.type === 'JSXExpressionContainer') {
    const expression = value.expression
    if (expression.type === 'Literal' && typeof expression.value === 'string') return expression.value
    if (expression.type === 'TemplateLiteral' && expression.expressions.length === 0) return partText(expression.quasis[0])
  }
  return null
}

export const noRawMenuItemRule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require the shared MenuItem primitive instead of raw `role="menuitem"` / `button-menu-row` elements.',
    },
    schema: [],
    messages: { rawMenuItem: rawMenuItemMessage },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    return {
      JSXAttribute(node) {
        if (node.name?.type !== 'JSXIdentifier' || !node.value) return
        if (node.name.name === 'role') {
          // `<MenuItem role="menuitemcheckbox">` composes the primitive; only raw elements report.
          if (node.parent?.name?.type === 'JSXIdentifier' && node.parent.name.name === 'MenuItem') return
          const role = literalAttributeValue(node.value)
          if (role !== null && menuRoles.has(role.trim())) context.report({ node, messageId: 'rawMenuItem' })
          return
        }
        if (node.name.name !== 'className') return
        const expression = node.value.type === 'JSXExpressionContainer' ? node.value.expression : node.value
        const part = collectStrings(expression, sourceCode).find((candidate) => rawMenuRowClassPattern.test(partText(candidate)))
        if (part) context.report({ node: part, messageId: 'rawMenuItem' })
      },
    }
  },
}

// `poutine/no-raw-menu` (item 77 M1): a menu is the menu owner, src/components/ActionMenu.tsx
// (`ActionMenu`, an `AnchoredPopover role="menu"`, or `ActionMenuSheet`), which eslint.config.js
// exempts (`actionMenuOwnerFiles`). Everywhere else a JSX element with a literal `role="menu"`
// (also `role={'menu'}`) reports, so no menu is built beside the owner and its menu layer.
export const actionMenuOwnerFiles = ['src/components/ActionMenu.tsx']

export const rawMenuMessage =
  'UI-1 (compose shared primitives): raw menu (`role="menu"`): use ActionMenu or ActionMenuSheet ' +
  '(src/components/ActionMenu.tsx), the one menu owner on the modal layer (KF9, Z3).'

export const noRawMenuRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require the ActionMenu owner instead of a raw `role="menu"` element.' },
    schema: [],
    messages: { rawMenu: rawMenuMessage },
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name?.type !== 'JSXIdentifier' || node.name.name !== 'role' || !node.value) return
        const role = literalAttributeValue(node.value)
        if (role !== null && role.trim() === 'menu') context.report({ node, messageId: 'rawMenu' })
      },
    }
  },
}
