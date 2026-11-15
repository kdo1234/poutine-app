// `poutine/no-raw-form-control`: form controls are the shared field primitives
// (docs/ui-component-strategy.md "Atom Controls"; docs/technical-guide.md UI-1).
// A raw JSX `<select>`, `<input>` or `<textarea>` may only be written inside the primitives
// themselves (formControlPrimitiveFiles, exempted in eslint.config.js) or as the
// documented `settings-text-input` pattern (a className literal naming it).
// Everywhere else the rule reports the element with the primitive to use.
//
// The UI-1 ratchet `raw-form-controls` (src/tests/principleRatchets.test.ts) counts
// the same elements, with the same exemptions; the few that remain carry an
// `eslint-disable-next-line poutine/no-raw-form-control -- <reason>` comment.
//
// Imported by eslint.config.js (to enforce it), poutineLocalRules.mjs (the plugin)
// and formControlPrimitives.test.mjs (fixtures).

/** Files that implement the field primitives and so render raw controls. */
export const formControlPrimitiveFiles = [
  'src/components/FormAtoms.tsx',
  'src/components/TextInput.tsx',
  'src/components/TextareaInput.tsx',
  'src/components/SearchInput.tsx',
  'src/components/DynamicPickerInput.tsx',
  'src/components/OptionalDatePicker.tsx',
]

const primitiveForInputType = {
  checkbox: 'CheckboxInput (or SettingsToggleRow for a settings row)',
  radio: 'RadioGroup',
  range: 'RangeInput (VizRange in a Learn visualisation)',
  date: 'DateInput (OptionalDatePicker on iPhone/iPad)',
  file: 'FileInput',
  number: 'NumberInput',
  search: 'SearchInput',
}

export function rawFormControlMessage(element, type) {
  const primitive = element === 'select'
    ? 'SelectInput (VizSelect in a Learn visualisation)'
    : element === 'textarea'
      ? 'TextareaInput'
      : primitiveForInputType[type] ?? 'TextInput (or the documented `settings-text-input` pattern)'
  const what = element === 'select' || element === 'textarea' ? `<${element}>` : `<input${type ? ` type="${type}"` : ''}>`
  return `UI-1 (compose shared primitives): raw ${what}: use ${primitive} from src/components/FormAtoms.tsx / TextInput.tsx / TextareaInput.tsx (docs/ui-component-strategy.md "Atom Controls").`
}

function attribute(opening, name) {
  return opening.attributes.find((attr) => attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier' && attr.name.name === name)
}

function literalValue(attr) {
  if (!attr?.value) return undefined
  if (attr.value.type === 'Literal') return typeof attr.value.value === 'string' ? attr.value.value : undefined
  if (attr.value.type === 'JSXExpressionContainer') {
    const expression = attr.value.expression
    if (expression.type === 'Literal' && typeof expression.value === 'string') return expression.value
    if (expression.type === 'TemplateLiteral' && expression.expressions.length === 0) return expression.quasis[0].value.cooked
  }
  return undefined
}

/** The className's text when it can be read statically (string literal, cx('…') parts, template chunks). */
function classNameText(attr, sourceCode) {
  if (!attr?.value) return ''
  return sourceCode.getText(attr.value)
}

export const noRawFormControlRule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require the shared field primitives instead of raw <select>/<input>/<textarea> elements.',
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return
        const element = node.name.name
        if (element !== 'select' && element !== 'input' && element !== 'textarea') return
        if (element === 'input' && /\bsettings-text-input\b/u.test(classNameText(attribute(node, 'className'), sourceCode))) return
        const type = element === 'input' ? literalValue(attribute(node, 'type')) : undefined
        context.report({ node, message: rawFormControlMessage(element, type) })
      },
    }
  },
}
