import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import ts from 'typescript'
import { at } from '../test/at';

/**
 * KIND-3 source scans (src/tests/referenceIdentityGuard.test.ts): where name → id
 * resolution is called, and whether any draft write stores a label.
 */

/** The name/label → id resolution APIs: legitimate only at a choosing moment. */
export const nameResolutionApiPattern = /\b(resolvePersonReference|personReferenceOverView|resolvePersonReferencesOverReader|resolvePersonReferences|chooseReferenceOverView|chooseReferences|chooseReferenceDraftValue|chooseByExactTitle)\b|\.(idsForText|dictationMatch)\(/u

/** APIs and fields removed by KIND-3 (a reference is an id; a name was never one). */
export const removedNameIdentityPattern = /\b(idForValue|settledIdFor|referenceDraftId|referenceDraftUnchanged|namesToPersonIds|personReferenceId|knownPeople|setKnownPeople|transcriptReferenceId|personOptionId|personOptionLabel|personIdsNamed|renameParentFrom|renameParentTo|refreshDisplayedReferencesForSavedObject|applyReferenceLabelChangeToDrafts|replaceReferenceLabel|labelDraftFields|labelDraftListFields|currentUserLabel|projectDisplay)\b/u

/** Calls that write a draft (a panel's draft fields, the current-user draft). */
const draftWriters = new Set(['patchDraft', 'patchDrafts', 'updateTaskDraft', 'setCurrentUserDraft', 'setObjectFieldDrafts'])
/** Calls that produce a display label from an id. */
const labelProducers = new Set(['labelFor', 'labelForId', 'personReferenceLabel', 'personNamesForIds', 'projectNameFor', 'referenceLabelFor', 'personLabelsFor', 'objectReferenceLabel', 'indexedReferenceLabel', 'referenceDraftDisplay', 'personDisplayName'])

export function sourceFilesUnder(dir: string, output: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== 'node_modules') sourceFilesUnder(path, output)
    } else if (/\.(ts|tsx|mjs)$/u.test(name) && !/\.(test|spec|e2e)\.(ts|tsx|mjs)$/u.test(name) && !name.endsWith('.d.ts') && !name.includes('.generated.')) {
      output.push(path.split(sep).join('/'))
    }
  }
  return output
}

/** Files whose code (comments stripped) matches `pattern`. */
export function filesMatching(files: readonly string[], pattern: RegExp): string[] {
  return files.filter((file) => pattern.test(stripComments(readFileSync(file, 'utf8')))).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

function stripComments(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/gu, '$1')
}

function calleeName(expression: ts.Expression): string {
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  return ''
}

/** A hand-rolled name match over reference rows: `rows.find((row) => row.title === name)`. */
export type ReferenceNameMatch = { file: string; line: number; text: string }

/** Array searches that pick an element (or elements) by a predicate. */
const rowSearches = new Set(['find', 'filter', 'findIndex', 'findLast', 'some'])
/** A receiver holding reference rows (reference options, picker rows, team or person rows, candidates). */
const referenceRowsReceiver = /(rows?|references?|candidates?|options?)\b/iu
/** The name-like fields of a reference row. */
const nameFields = new Set(['title', 'name', 'label', 'displayName'])

function mentionsNameField(node: ts.Node, parameter: string): boolean {
  if (ts.isPropertyAccessExpression(node) && nameFields.has(node.name.text) && ts.isIdentifier(node.expression) && node.expression.text === parameter) return true
  let found = false
  ts.forEachChild(node, (child) => {
    if (!found) found = mentionsNameField(child, parameter)
  })
  return found
}

/** True when `node` compares a row's name field with something (`===`, `==`, or a name-comparison call). */
function comparesRowName(node: ts.Node, parameter: string): boolean {
  if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(node.operatorToken.kind)) {
    if (mentionsNameField(node.left, parameter) || mentionsNameField(node.right, parameter)) return true
  }
  if (ts.isCallExpression(node) && /^(same\w*(Title|Name)\w*|localeCompare)$/u.test(calleeName(node.expression)) && node.arguments.some((argument) => mentionsNameField(argument, parameter))) return true
  let found = false
  ts.forEachChild(node, (child) => {
    if (!found) found = comparesRowName(child, parameter)
  })
  return found
}

/**
 * KIND-3 / READ-1: a name → id match written by hand over reference rows (a capped page of
 * them, at that) instead of the choosing module's bounded lookup — `teamRows().find((row) =>
 * row.title.toLowerCase() === name)`. Only the choosing modules may compare a row's name.
 */
export function referenceNameMatches(file: string, text: string): ReferenceNameMatch[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const hits: ReferenceNameMatch[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && rowSearches.has(node.expression.name.text)) {
      const receiver = node.expression.expression.getText(source).replace(/\(\)$/u, '')
      const argument = node.arguments[0]
      const predicate = argument && (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) ? argument : undefined
      const parameter = predicate?.parameters[0]?.name
      if (predicate && referenceRowsReceiver.test(receiver) && parameter && ts.isIdentifier(parameter) && comparesRowName(predicate.body, parameter.text)) {
        hits.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: at(node.getText(source).split('\n'), 0).slice(0, 120) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return hits
}

/** A draft write whose arguments compute a display label: the label would become the draft's value. */
export type LabelDraftWrite = { file: string; line: number; writer: string; producer: string }

export function labelDraftWrites(file: string, text: string): LabelDraftWrite[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const hits: LabelDraftWrite[] = []
  const findProducer = (node: ts.Node, intoCallbacks: boolean): string => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression)
      if (labelProducers.has(name)) return name
    }
    // A function passed along (a callback) is not the value written, except a state
    // updater (`setObjectFieldDrafts((current) => …)`), whose result is.
    if (!intoCallbacks && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))) return ''
    let found = ''
    ts.forEachChild(node, (child) => {
      if (!found) found = findProducer(child, intoCallbacks)
    })
    return found
  }
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const writer = calleeName(node.expression)
      if (draftWriters.has(writer)) {
        for (const argument of node.arguments) {
          const producer = findProducer(argument, writer.startsWith('set'))
          if (producer) {
            hits.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, writer, producer })
            break
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return hits
}
