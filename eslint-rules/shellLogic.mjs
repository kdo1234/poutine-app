// `no-restricted-syntax` selectors for the app shell (APP-1, docs/technical-guide.md
// #architecture-principles): src/App.tsx and src/app/AppShellInner.tsx compose React state
// and wire hooks; they do not compute. Logic added there is reported when it handles strings
// (the violation example is a `parseDueDate(text)` helper), not by the file's line count:
//   - string handling: string-only methods (`split`, `replace`, `trim`, case folding,
//     `substring`, `startsWith`, …), a regex literal tested or executed against text,
//     `Date.parse` / `new Date(text)`, string concatenation, and a template that bakes
//     literal text in (a join of two values with only a separator, such as a navigation
//     key, is composition and stays quiet);
//   - an array literal of three or more string constants: a classification list belongs in a
//     data-driven domain/config module (see `providerLocality` in src/domain/modelAvailability.ts).
// A shell line that really needs one carries an `eslint-disable-next-line no-restricted-syntax -- <reason>`.
// Array methods the shell uses to compose (`includes`, `slice`, `indexOf`) are not string handling.
//
// Imported by eslint.config.js (to enforce it, combined with the platform selectors: flat config
// keeps only the last matching block's `no-restricted-syntax`) and shellLogic.test.mjs.

export const shellLogicFiles = ['src/App.tsx', 'src/app/AppShellInner.tsx']

const stringMethods = 'split|replace|replaceAll|trim|trimStart|trimEnd|toLowerCase|toUpperCase|toLocaleLowerCase|toLocaleUpperCase|padStart|padEnd|localeCompare|normalize|match|matchAll|startsWith|endsWith|substring|substr|charAt|charCodeAt|codePointAt|search|repeat'

const stringHandling = 'APP-1 (the shell composes, it does not compute): string manipulation in the app shell. Put the formatting/parsing in src/domain/ or a helper module and call it.'

export const shellLogicRuleEntries = [
  {
    selector: `CallExpression[callee.type='MemberExpression'][callee.property.name=/^(${stringMethods})$/]`,
    message: stringHandling,
  },
  {
    selector: "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(test|exec)$/][callee.object.type='Literal']",
    message: stringHandling,
  },
  {
    selector: "CallExpression[callee.object.name='Date'][callee.property.name='parse']",
    message: stringHandling,
  },
  {
    selector: "NewExpression[callee.name='Date'][arguments.length>0]",
    message: stringHandling,
  },
  {
    selector: "BinaryExpression[operator='+']:has(Literal[value=type(string)])",
    message: stringHandling,
  },
  {
    selector: "TemplateLiteral:has(TemplateElement[value.raw=/[A-Za-z0-9]/])",
    message: stringHandling,
  },
  {
    selector: "ArrayExpression[elements.length>=3]:not(:has(> :not(Literal[value=type(string)])))",
    message: 'APP-1 (the shell composes, it does not compute): a list of string constants in the app shell. Put the classification in a data-driven domain/config module (a Record over the union, so a new member must be classified).',
  },
]
