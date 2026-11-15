// L10N-14 (D8): which lucide icons point a direction, and the JSX elements of them that lack
// `data-directional` (the attribute `:dir(rtl) [data-directional]` mirrors).
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'

export const directionalIcons = new Set(`ChevronLeft ChevronRight ChevronsLeft ChevronsRight ChevronFirst ChevronLast
ArrowLeft ArrowRight ArrowLeftToLine ArrowRightToLine ArrowBigLeft ArrowBigRight ArrowBigLeftDash ArrowBigRightDash MoveLeft MoveRight
CornerDownLeft CornerDownRight CornerUpLeft CornerUpRight CornerLeftDown CornerLeftUp CornerRightDown CornerRightUp
Undo Undo2 Redo Redo2 Reply ReplyAll Forward SkipBack SkipForward StepBack StepForward Rewind FastForward LogIn LogOut
PanelLeft PanelLeftClose PanelLeftOpen PanelRight PanelRightClose PanelRightOpen IndentIncrease IndentDecrease ListIndentIncrease ListIndentDecrease
SquareChevronLeft SquareChevronRight CircleChevronLeft CircleChevronRight CircleArrowLeft CircleArrowRight Send SendHorizontal WrapText TextQuote`.split(/\s+/u))

/** The offsets just after the tag name of each directional icon element in `text` without the attribute. */
export function untaggedDirectionalIcons(file, text) {
  const source = parsedSource(file, text, ts.ScriptKind.TSX)
  const local = new Set()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.getText().slice(1, -1) !== 'lucide-react') continue
    const named = statement.importClause?.namedBindings
    if (!named || !ts.isNamedImports(named)) continue
    for (const element of named.elements) if (directionalIcons.has((element.propertyName ?? element.name).text)) local.add(element.name.text)
  }
  const edits = []
  if (!local.size) return edits
  const visit = (node) => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && ts.isIdentifier(node.tagName) && local.has(node.tagName.text)
      && !node.attributes.properties.some((prop) => ts.isJsxAttribute(prop) && prop.name.getText() === 'data-directional')) {
      edits.push(node.tagName.getEnd())
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return edits
}
