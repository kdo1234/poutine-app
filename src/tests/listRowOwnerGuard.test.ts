// @vitest-environment node
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readScannedFiles } from './sourceFileScanner'

// UI-2 (R15e): every list row has one owner. `listRowItem` in src/components/dockItem.tsx builds each
// DockListItem, and ObjectPreviewRow / ObjectPreviewContent (src/components/ObjectList.tsx),
// rendered by the dock list, draw it. A row literal built anywhere else, or the row markup drawn
// anywhere else, is a second row owner. The row's actions belong to the owner too (SM16, A2):
// `listRowSwipeActions` builds every swipe action and `listRowItem` the one row action (Fix
// parent); the dock list (useDockList) only passes the swipe hook's answer to the row.

const builderOwner = 'src/components/dockItem.tsx'
const markupOwner = 'src/components/ObjectList.tsx'
const swipeRenderer = 'src/components/useDockList.tsx'
const rowRenderers = new Set([markupOwner, swipeRenderer])
const rowMarkupClass = /\bdock-row-(?:title|content|excerpt|main)\b/u
const sourceExtensions = new Set(['.ts', '.tsx'])

function isTestFile(path: string) {
  return /\.test\.tsx?$/u.test(path) || path.startsWith('src/tests/')
}

/** Whether a string sits in a JSX `className` attribute (drawing the markup, not querying it). */
function inClassName(node: ts.Node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isJsxAttribute(parent)) return parent.name.getText() === 'className'
    if (ts.isStatement(parent)) return false
  }
  return false
}

function propertyName(property: ts.ObjectLiteralElementLike) {
  if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property) || ts.isMethodDeclaration(property)) {
    return ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined
  }
  return undefined
}

/** A row built or drawn outside the list-row owner, as `path:line what`. */
export function listRowOwnerViolations(path: string, text: string): string[] {
  if (isTestFile(path)) return []
  const violations: string[] = []
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node) && path !== builderOwner) {
      const names = new Set(node.properties.map(propertyName))
      const line = lineOf(node)
      if (names.has('id') && names.has('title') && names.has('onClick')) {
        violations.push(`${path}:${line + 1} a list row literal: build it with listRowItem (src/components/dockItem.tsx)`)
      }
      if (names.has('haptic') && names.has('onClick')) {
        violations.push(`${path}:${line + 1} a swipe action literal: build it in listRowSwipeActions (src/components/dockItem.tsx)`)
      }
    }
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && path !== builderOwner) {
      const name = propertyName(node)
      const value = ts.isPropertyAssignment(node) ? node.initializer : undefined
      const literal = Boolean(value && (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)))
      if ((name === 'swipeActions' && (literal || path !== swipeRenderer)) || name === 'rowAction') {
        violations.push(`${path}:${lineOf(node) + 1} a row's ${name} set outside the list-row owner: build it in src/components/dockItem.tsx`)
      }
    }
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'ObjectPreviewRow' && !rowRenderers.has(path)) {
      violations.push(`${path}:${lineOf(node) + 1} <ObjectPreviewRow> outside the dock list: render rows through renderDockList`)
    }
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && rowMarkupClass.test(node.text) && inClassName(node) && path !== markupOwner) {
      violations.push(`${path}:${lineOf(node) + 1} row markup class "${node.text}" outside ObjectPreviewContent`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return violations
}

describe('UI-2 list-row owner (R15e)', () => {
  it('builds and draws every list row through the one owner', async () => {
    const files = await readScannedFiles(['src'], { sourceExtensions })
    expect(files.some((file) => file.relativePath === builderOwner)).toBe(true)
    expect(files.flatMap((file) => listRowOwnerViolations(file.relativePath, file.text))).toEqual([])
  })

  it('catches a row literal, a stray ObjectPreviewRow and row markup', () => {
    const literal = 'export const row = { id: "a", title: "A", onClick: () => open("a") }\n'
    expect(listRowOwnerViolations('src/app/probe.ts', literal)).toHaveLength(1)
    expect(listRowOwnerViolations(builderOwner, literal)).toEqual([])
    expect(listRowOwnerViolations('src/app/probe.test.ts', literal)).toEqual([])
    expect(listRowOwnerViolations('src/app/probe.ts', 'export const action = { id: "a", label: "A", onClick: () => go() }\n')).toEqual([])
    expect(listRowOwnerViolations('src/app/probe.ts', 'export const target = { id: "a", title: "A", onGo: go, onOpenWithMode: open }\n')).toEqual([])
    expect(listRowOwnerViolations('src/components/Probe.tsx', 'export const t = row.querySelector(".dock-row-title")\n')).toEqual([])
    expect(listRowOwnerViolations('src/components/Probe.tsx', 'export const P = () => <ObjectPreviewRow item={item} />\n')).toHaveLength(1)
    expect(listRowOwnerViolations('src/components/Probe.tsx', 'export const P = () => <strong className="dock-row-title">A</strong>\n')).toHaveLength(1)
  })

  it('catches a swipe action or a row action built outside the owner (SM16, A2)', () => {
    const swipeLiteral = 'export const a = { id: "done", label: "Done", haptic: "success", onClick: go }\n'
    expect(listRowOwnerViolations('src/components/useDockList.tsx', swipeLiteral)).toHaveLength(1)
    expect(listRowOwnerViolations(builderOwner, swipeLiteral)).toEqual([])
    expect(listRowOwnerViolations('src/components/useDockList.tsx', 'export const i = { ...item, swipeActions: listRowSwipeActions(input) }\n')).toEqual([])
    expect(listRowOwnerViolations('src/components/useDockList.tsx', 'export const i = { ...item, swipeActions: { left: [] } }\n')).toHaveLength(1)
    expect(listRowOwnerViolations('src/app/probe.ts', 'export const i = { ...item, swipeActions: actionsFor(item) }\n')).toHaveLength(1)
    expect(listRowOwnerViolations('src/app/probe.ts', 'export const i = { ...item, rowAction: fix }\n')).toHaveLength(1)
    expect(listRowOwnerViolations(builderOwner, 'export const i = { ...item, rowAction: { id: "fix", label: "Fix", onClick: go } }\n')).toEqual([])
  })
})
