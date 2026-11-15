// `poutine/no-raw-text-button`: text buttons are `TextButton` only
// (docs/ui-component-strategy.md "Atom Controls" → TextButton). The raw
// `button-base button-text` role classes may only be spelled by the primitive
// itself (src/components/TextButton.tsx) and its imperative DOM twin
// (src/components/textButtonDom.ts, `createTextButtonElement`); eslint.config.js
// exempts those two files. Everywhere else the rule reports the class string in
//   - a JSX `className` attribute (string literal, template literal, or any
//     string inside its expression, e.g. `cx('button-base button-text …')`),
//   - a `.className = …` assignment.
//
// Imported by both eslint.config.js (to enforce it) and
// textButtonPrimitive.test.mjs (to unit-test it against fixtures).

import { collectStrings, partText } from './classNameStrings.mjs'

const rawTextButtonPattern = /\bbutton-base\s+button-text\b/

export const rawTextButtonMessage =
  'UI-1 (compose shared primitives): raw `button-base button-text` button: use TextButton (src/components/TextButton.tsx), or ' +
  'createTextButtonElement (src/components/textButtonDom.ts) for imperative DOM.'


export const noRawTextButtonRule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require the shared TextButton primitive instead of raw `button-base button-text` buttons.',
    },
    schema: [],
    messages: { rawTextButton: rawTextButtonMessage },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    const reported = new Set()
    const check = (expression) => {
      for (const part of collectStrings(expression, sourceCode)) {
        if (reported.has(part) || !rawTextButtonPattern.test(partText(part))) continue
        reported.add(part)
        context.report({ node: part, messageId: 'rawTextButton' })
      }
    }
    return {
      JSXAttribute(node) {
        if (node.name?.type !== 'JSXIdentifier' || node.name.name !== 'className' || !node.value) return
        check(node.value.type === 'JSXExpressionContainer' ? node.value.expression : node.value)
      },
      AssignmentExpression(node) {
        const target = node.left
        if (target.type !== 'MemberExpression') return
        const name = target.computed
          ? (target.property.type === 'Literal' ? target.property.value : null)
          : target.property.name
        if (name !== 'className') return
        check(node.right)
      },
    }
  },
}

export const poutineLocalRulesPlugin = {
  meta: { name: 'poutine-local-rules' },
  rules: { 'no-raw-text-button': noRawTextButtonRule },
}
