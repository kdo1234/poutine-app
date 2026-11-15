// #8 empty and loading states (docs/ui-component-strategy.md "Atom Controls" → EmptyState,
// ProgressIndicator, AsyncState; UI-1). Two rules:
//
// `poutine/empty-state-primitive`: an empty state is `EmptyState` only, and never a loading state.
//   - a raw JSX element whose `className` holds `dock-empty` or a `*-empty` / `*-empty-state`
//     class (string literal, template, or any string inside its expression, e.g. `cx(…)`),
//     except a listbox's own empty option row (`role="option"`); `is-empty` is a state
//     modifier, not an empty state;
//   - an `<EmptyState>` whose text starts with Loading, Waiting, Checking or Searching: that is
//     a `ProgressIndicator`.
// The primitive (src/components/FormAtoms.tsx) and the no-vault first-run screen are exempt
// (`emptyStatePrimitiveFiles`).
//
// `poutine/one-ellipsis`: text that says something is under way ends with `…`, never three dots:
// a string, template chunk or JSX text that ends in a word and `...` is reported.
//
// Imported by eslint-rules/poutineLocalRules.mjs (enforced through eslint.config.js) and
// emptyStatePrimitive.test.mjs (fixtures).

import { collectStrings, partText } from './classNameStrings.mjs'

export const emptyStatePrimitiveFiles = ['src/components/FormAtoms.tsx', 'src/components/NoVaultEmptyState.tsx']

const emptyClassPattern = /(^|\s)(dock-empty|(?!is-empty(\s|$))[\w-]+-empty(-state)?)(\s|$)/
const loadingTextPattern = /^\s*(Loading|Waiting|Checking|Searching)\b/
const threeDotsPattern = /[A-Za-z]\.\.\.\s*$/

export const rawEmptyStateMessage =
  'UI-1 (#8 empty states): raw empty-state element (`dock-empty` or a `*-empty` class): use EmptyState ' +
  '(src/components/FormAtoms.tsx), with a feature class as its className if the place needs one.'

export const loadingEmptyStateMessage =
  'UI-1 (#8 empty states): EmptyState is never a loading state; show what is on its way with ProgressIndicator.'

export const threeDotsMessage =
  'UI-1 (#8 one ellipsis style): end text that says something is under way with the ellipsis character `…`, not `...`.'

function attribute(node, name) {
  return node.attributes.find((attr) => attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier' && attr.name.name === name)
}

function literalValue(value) {
  if (!value) return null
  if (value.type === 'Literal' && typeof value.value === 'string') return value.value
  if (value.type === 'JSXExpressionContainer' && value.expression.type === 'Literal' && typeof value.expression.value === 'string') return value.expression.value
  return null
}

function leadingText(element, sourceCode) {
  for (const child of element.children) {
    if (child.type === 'JSXText') {
      if (child.value.trim()) return child.value
      continue
    }
    if (child.type === 'JSXExpressionContainer') {
      const strings = collectStrings(child.expression, sourceCode)
      return strings.length > 0 ? partText(strings[0]) : null
    }
    return null
  }
  return null
}

export const emptyStatePrimitiveRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require EmptyState for empty states and ProgressIndicator for loading states.' },
    schema: [],
    messages: { rawEmptyState: rawEmptyStateMessage, loadingEmptyState: loadingEmptyStateMessage },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    return {
      JSXElement(element) {
        const opening = element.openingElement
        if (opening.name.type !== 'JSXIdentifier') return
        const name = opening.name.name
        if (name === 'EmptyState') {
          const text = leadingText(element, sourceCode)
          if (text !== null && loadingTextPattern.test(text)) context.report({ node: opening, messageId: 'loadingEmptyState' })
          return
        }
        if (!/^[a-z]/.test(name)) return
        if (literalValue(attribute(opening, 'role')?.value) === 'option') return
        const className = attribute(opening, 'className')
        if (!className?.value) return
        const expression = className.value.type === 'JSXExpressionContainer' ? className.value.expression : className.value
        const part = collectStrings(expression, sourceCode).find((candidate) => emptyClassPattern.test(partText(candidate)))
        if (part) context.report({ node: part, messageId: 'rawEmptyState' })
      },
    }
  },
}

export const oneEllipsisRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require the ellipsis character instead of three dots at the end of text.' },
    // The fix is the codemod (scripts/dev/codemods/46-empty-loading.mjs): the last `...` becomes `…`.
    fixable: 'code',
    schema: [],
    messages: { threeDots: threeDotsMessage },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    const report = (node) => context.report({
      node,
      messageId: 'threeDots',
      fix(fixer) {
        const raw = sourceCode.getText(node)
        const at = raw.lastIndexOf('...')
        return fixer.replaceTextRange([node.range[0] + at, node.range[0] + at + 3], '…')
      },
    })
    const check = (node, text) => {
      if (typeof text === 'string' && threeDotsPattern.test(text)) report(node)
    }
    return {
      Literal(node) { check(node, node.value) },
      TemplateElement(node) {
        // A chunk after an expression may be the dots alone: `${title}...`.
        const text = partText(node)
        const first = node.parent?.quasis?.[0] === node
        if (first) check(node, text)
        else if (typeof text === 'string' && /(^|[A-Za-z])\.\.\.\s*$/.test(text)) report(node)
      },
      JSXText(node) { check(node, node.value) },
    }
  },
}
