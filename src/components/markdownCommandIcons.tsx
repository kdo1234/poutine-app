import type { ComponentType } from 'react'
import {
  BetweenHorizontalEnd,
  BetweenVerticalEnd,
  Bold,
  ChevronDown,
  Code,
  Code2,
  Columns3,
  Copy,
  Grid2x2,
  Heading2,
  ImagePlus,
  Inbox,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  ListTodo,
  Mic,
  Minus,
  Paperclip,
  Quote,
  Redo2,
  Rows3,
  SquareCode,
  SquarePen,
  SquarePlus,
  Strikethrough,
  Table2,
  TableOfContents,
  Type,
  Undo2,
  Waypoints,
  type LucideProps,
} from 'lucide-react'
import type { MarkdownCommandId } from './MarkdownBodyEditorModel'

/** The note toolbars' icon size and stroke, on every platform. */
export const toolbarIconSize = 20
export const toolbarIconStrokeWidth = 1.2

/**
 * One icon per note editor command, shared by the top toolbar, the keyboard pill and the
 * bottom bar (docs/ui-component-strategy.md "Note Editor Toolbar"). Heading levels show text
 * (N, H1…H4) instead of an icon.
 */
const commandIcons: Partial<Record<MarkdownCommandId, ComponentType<LucideProps>>> = {
  'format-menu': Type,
  heading: Heading2,
  'list-menu': List,
  // Insert: a plus in a box, not the bare Plus that creates a new object elsewhere.
  'insert-menu': SquarePlus,
  bold: Bold,
  italic: Italic,
  strikethrough: Strikethrough,
  quote: Quote,
  // Inline code: not the </> of the Source toggle (one icon, one meaning).
  code: Code,
  'style-code-block': SquareCode,
  'numbered-list': ListOrdered,
  'bullet-list': List,
  'check-list': ListChecks,
  indent: IndentIncrease,
  outdent: IndentDecrease,
  link: Link,
  image: ImagePlus,
  attach: Paperclip,
  'object-link': Waypoints,
  'insert-view': Table2,
  table: Grid2x2,
  divider: Minus,
  'table-add-row': BetweenHorizontalEnd,
  'table-add-column': BetweenVerticalEnd,
  'table-remove-row': Rows3,
  'table-remove-column': Columns3,
  undo: Undo2,
  redo: Redo2,
  'promote-task': ListTodo,
  dictation: Mic,
  copy: Copy,
  'source-toggle': Code2,
  contents: TableOfContents,
  'dismiss-keyboard': ChevronDown,
  capture: Inbox,
  'new-note': SquarePen,
}

/** Arrows that point along the text direction flip in right-to-left text. */
const directionalIds: ReadonlySet<MarkdownCommandId> = new Set(['undo', 'redo', 'indent', 'outdent'])

/** The text a heading level shows in place of an icon. */
const markdownHeadingGlyph: Partial<Record<MarkdownCommandId, string>> = {
  'style-body': 'N',
  'style-h1': 'H1',
  'style-h2': 'H2',
  'style-h3': 'H3',
  'style-h4': 'H4',
}

export function MarkdownCommandIcon({ id }: { id: MarkdownCommandId }) {
  const glyph = markdownHeadingGlyph[id]
  if (glyph) return <span aria-hidden="true">{glyph}</span>
  const Icon = commandIcons[id]
  if (!Icon) return null
  return <Icon size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" {...(directionalIds.has(id) ? { 'data-directional': true } : {})} />
}
