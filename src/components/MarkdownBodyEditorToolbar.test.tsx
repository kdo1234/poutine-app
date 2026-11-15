import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const cameraApi = vi.hoisted(() => ({ capturePages: vi.fn() as ReturnType<typeof vi.fn> | undefined }))
vi.mock(import('../platform/platformApi'), async (importOriginal) => ({
  ...(await importOriginal()),
  platformApi: () => (cameraApi.capturePages ? { capturePages: cameraApi.capturePages } : undefined) as never,
}))

const lexicalMocks = vi.hoisted(() => ({
  activeEditor: {
    dispatchCommand: vi.fn(),
    focus: vi.fn(),
    getEditorState: () => ({ read: (callback: () => void) => callback() }),
    update: vi.fn((callback: () => void, _options?: unknown) => callback()),
  },
  currentBlockType: 'paragraph',
  currentListType: '',
  viewMode: 'rich-text',
  setViewMode: vi.fn(),
  // The block each convertSelectionToNode call would set: the node its factory makes.
  convertSelectionToNode: vi.fn((factory: () => unknown) => factory()),
  applyFormat: vi.fn(),
  applyListType: vi.fn(),
  createCodeBlockNode: vi.fn((options: { code: string; language: string; meta: string }) => ({ type: 'codeblock', selectEnd: vi.fn(), ...options })),
  createHeadingNode: vi.fn((tag: string) => ({ type: 'heading', tag })),
  createParagraphNode: vi.fn(() => ({ type: 'paragraph', append: vi.fn(), selectEnd: vi.fn() })),
  createTextNode: vi.fn((text: string) => ({ type: 'text', text })),
  createQuoteNode: vi.fn(() => ({ type: 'quote' })),
  getSelection: vi.fn((): { type: string; getNodes: () => unknown[]; clone: () => unknown } => ({ type: 'range', getNodes: () => [], clone() { return this } })),
  isCodeBlockNode: vi.fn((node: unknown) => Boolean(node && typeof node === 'object' && 'type' in node && (node as { type?: unknown }).type === 'codeblock')),
  isRangeSelection: vi.fn(() => true),
  isQuoteNode: vi.fn((node: unknown) => Boolean(node && typeof node === 'object' && 'type' in node && (node as { type?: unknown }).type === 'quote')),
  setSelection: vi.fn(),
  setBlocksType: vi.fn((_selection: unknown, createNode: () => unknown) => createNode()),
}))

const mdxEditorSignals = vi.hoisted(() => ({
  activeEditor: {},
  convertSelectionToNode: {},
  applyFormat: {},
  applyListType: {},
  currentBlockType: {},
  currentListType: {},
  viewMode: {},
}))

const lexicalCommandMocks = vi.hoisted(() => ({
  formatText: { type: 'format-text' },
  indent: { type: 'indent' },
  outdent: { type: 'outdent' },
  redo: { type: 'redo' },
  undo: { type: 'undo' },
}))

vi.mock('@mdxeditor/editor', () => ({
  $createCodeBlockNode: lexicalMocks.createCodeBlockNode,
  $isCodeBlockNode: lexicalMocks.isCodeBlockNode,
  activeEditor$: mdxEditorSignals.activeEditor,
  applyFormat$: mdxEditorSignals.applyFormat,
  applyListType$: mdxEditorSignals.applyListType,
  codeBlockPlugin: vi.fn(() => ({})),
  currentBlockType$: mdxEditorSignals.currentBlockType,
  currentListType$: mdxEditorSignals.currentListType,
  defaultSvgIcons: {},
  useCodeBlockEditorContext: vi.fn(() => ({ setCode: vi.fn() })),
  // The editor's own commands (re-exported gurx hooks and signals); bold, italic and heading level run through them.
  convertSelectionToNode$: mdxEditorSignals.convertSelectionToNode,
  insertCodeBlock$: {},
  insertTable$: {},
  insertThematicBreak$: {},
  viewMode$: mdxEditorSignals.viewMode,
  usePublisher: vi.fn((signal: unknown) => {
    if (signal === mdxEditorSignals.viewMode) return lexicalMocks.setViewMode
    if (signal === mdxEditorSignals.convertSelectionToNode) return lexicalMocks.convertSelectionToNode
    if (signal === mdxEditorSignals.applyFormat) return lexicalMocks.applyFormat
    if (signal === mdxEditorSignals.applyListType) return lexicalMocks.applyListType
    return vi.fn()
  }),
  useCellValue: vi.fn((signal: unknown) => {
    if (signal === mdxEditorSignals.currentBlockType) return lexicalMocks.currentBlockType
    if (signal === mdxEditorSignals.currentListType) return lexicalMocks.currentListType
    if (signal === mdxEditorSignals.viewMode) return lexicalMocks.viewMode
    if (signal === mdxEditorSignals.activeEditor) return lexicalMocks.activeEditor
    return null
  }),
}))

vi.mock('@mdxeditor/gurx', () => ({
  useCellValue: vi.fn((signal: unknown) => {
    if (signal === mdxEditorSignals.currentListType) return lexicalMocks.currentListType
    return lexicalMocks.activeEditor
  }),
  usePublisher: vi.fn((signal: unknown) => {
    if (signal === mdxEditorSignals.convertSelectionToNode) return lexicalMocks.convertSelectionToNode
    if (signal === mdxEditorSignals.applyFormat) return lexicalMocks.applyFormat
    if (signal === mdxEditorSignals.applyListType) return lexicalMocks.applyListType
    return vi.fn()
  }),
}))

vi.mock('lexical', () => ({
  $createParagraphNode: lexicalMocks.createParagraphNode,
  $createTextNode: lexicalMocks.createTextNode,
  $getSelection: lexicalMocks.getSelection,
  $isRangeSelection: lexicalMocks.isRangeSelection,
  $setSelection: lexicalMocks.setSelection,
  CLEAR_HISTORY_COMMAND: { type: 'clear-history' },
  DecoratorNode: class {},
  FORMAT_TEXT_COMMAND: lexicalCommandMocks.formatText,
  INDENT_CONTENT_COMMAND: lexicalCommandMocks.indent,
  OUTDENT_CONTENT_COMMAND: lexicalCommandMocks.outdent,
  REDO_COMMAND: lexicalCommandMocks.redo,
  UNDO_COMMAND: lexicalCommandMocks.undo,
}))

vi.mock('@lexical/selection', () => ({
  $setBlocksType: lexicalMocks.setBlocksType,
}))

vi.mock('@lexical/rich-text', () => ({
  $createHeadingNode: lexicalMocks.createHeadingNode,
  $createQuoteNode: lexicalMocks.createQuoteNode,
  $isQuoteNode: lexicalMocks.isQuoteNode,
}))

import { MarkdownToolbar } from './MarkdownBodyEditor'
import { createObjectLinkSearch } from '../app/objectLinkSearch'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { noteRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { toggleMarkdownCodeBlockInDocument } from './MarkdownBodyEditorModel'
import { at } from '../test/at';

function createEditorRef() {
  return {
    current: {
      getMarkdown: vi.fn(() => 'Body'),
      getSelectionMarkdown: vi.fn(() => 'Selected'),
      insertMarkdown: vi.fn(),
      setMarkdown: vi.fn(),
    },
  } as unknown as React.MutableRefObject<React.ComponentProps<typeof MarkdownToolbar>['editorRef']['current']>
}

/** The blocks the toolbar set, in order: `heading:h2`, `quote`, `paragraph`. */
function appliedBlocks() {
  return lexicalMocks.convertSelectionToNode.mock.results.map(({ value }) => {
    const node = value as { type: string; tag?: string }
    return node.tag ? `${node.type}:${node.tag}` : node.type
  })
}

function chooseFromMenu(button: string, item: string) {
  fireEvent.click(screen.getByRole('button', { name: button }))
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}

function renderToolbar(overrides: Partial<React.ComponentProps<typeof MarkdownToolbar>> = {}) {
  const editorRef = createEditorRef()
  const insertMarkdown = vi.fn()
  render(<MarkdownToolbar editorRef={editorRef} disabled={false} insertMarkdown={insertMarkdown} {...overrides} />)
  return { editorRef, insertMarkdown }
}

describe('MarkdownToolbar heading menu', () => {
  beforeEach(() => {
    lexicalMocks.activeEditor.dispatchCommand.mockClear()
    lexicalMocks.activeEditor.update.mockClear()
    lexicalMocks.currentListType = ''
    lexicalMocks.currentBlockType = 'paragraph'
    lexicalMocks.viewMode = 'rich-text'
    lexicalMocks.setViewMode.mockClear()
    lexicalMocks.activeEditor.focus.mockClear()
    lexicalMocks.convertSelectionToNode.mockClear()
    lexicalMocks.applyFormat.mockClear()
    lexicalMocks.applyListType.mockClear()
    lexicalMocks.createCodeBlockNode.mockClear()
    lexicalMocks.createHeadingNode.mockClear()
    lexicalMocks.createParagraphNode.mockClear()
    lexicalMocks.createTextNode.mockClear()
    lexicalMocks.createQuoteNode.mockClear()
    lexicalMocks.getSelection.mockClear()
    lexicalMocks.isCodeBlockNode.mockClear()
    lexicalMocks.isRangeSelection.mockClear()
    lexicalMocks.isQuoteNode.mockClear()
    lexicalMocks.setSelection.mockClear()
    lexicalMocks.setBlocksType.mockClear()
    vi.restoreAllMocks()
  })

  it('opens compact heading actions from the Heading toolbar button', () => {
    renderToolbar()

    const headingButton = screen.getByRole('button', { name: 'Heading' })
    vi.spyOn(headingButton, 'getBoundingClientRect').mockReturnValue({
      bottom: 80,
      height: 28,
      left: 120,
      right: 148,
      top: 52,
      width: 28,
      x: 120,
      y: 52,
      toJSON: () => ({}),
    })

    expect(headingButton).toHaveTextContent('H')
    fireEvent.click(headingButton)

    const headingMenu = screen.getByRole('menu', { name: 'Heading level' })
    expect(headingMenu).toBeInTheDocument()
    expect(headingMenu).toHaveStyle({ left: '120px', top: '86px' })
    expect(screen.getByRole('menuitem', { name: 'Normal text' })).toHaveTextContent('N')
    expect(screen.getByRole('menuitem', { name: 'Heading 1' })).toHaveTextContent('H1')
    expect(screen.getByRole('menuitem', { name: 'Heading 2' })).toHaveTextContent('H2')
    expect(screen.getByRole('menuitem', { name: 'Heading 3' })).toHaveTextContent('H3')
    expect(screen.getByRole('menuitem', { name: 'Heading 4' })).toHaveTextContent('H4')
    expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Normal text', 'Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Code block'])
  })

  it('sets the heading level of the selected block through the editor, never by reloading the note', () => {
    const replaceMarkdown = vi.fn()
    const { editorRef, insertMarkdown } = renderToolbar({ replaceMarkdown })

    fireEvent.click(screen.getByRole('button', { name: 'Heading' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Heading 3' }))

    expect(appliedBlocks()).toEqual(['heading:h3'])
    // A whole-document reload drops the note's empty lines.
    expect(editorRef.current!.setMarkdown).not.toHaveBeenCalled()
    expect(replaceMarkdown).not.toHaveBeenCalled()
    expect(insertMarkdown).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu', { name: 'Heading level' })).not.toBeInTheDocument()
  })

  it('runs the Heading 2 shortcut through the editor\'s heading command', () => {
    const editorRef = createEditorRef()
    render(
      <div className="markdown-body-editor">
        <MarkdownToolbar editorRef={editorRef} disabled={false} insertMarkdown={vi.fn()} />
        <div className="markdown-body-content" contentEditable suppressContentEditableWarning data-testid="body">Selected</div>
      </div>,
    )

    fireEvent.keyDown(screen.getByTestId('body'), { key: '2', code: 'Digit2', metaKey: true, altKey: true })

    expect(appliedBlocks()).toEqual(['heading:h2'])
    expect(editorRef.current!.setMarkdown).not.toHaveBeenCalled()
  })

  it('runs the inline code shortcut through the editor\'s format command', () => {
    const editorRef = createEditorRef()
    render(
      <div className="markdown-body-editor">
        <MarkdownToolbar editorRef={editorRef} disabled={false} insertMarkdown={vi.fn()} />
        <div className="markdown-body-content" contentEditable suppressContentEditableWarning data-testid="body">Selected</div>
      </div>,
    )

    fireEvent.keyDown(screen.getByTestId('body'), { key: 'e', code: 'KeyE', metaKey: true })

    expect(lexicalMocks.applyFormat).toHaveBeenCalledWith('code')
    expect(editorRef.current!.setMarkdown).not.toHaveBeenCalled()
  })

  it('can set the selected block back to normal text', () => {
    const { editorRef } = renderToolbar()

    fireEvent.click(screen.getByRole('button', { name: 'Heading' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Normal text' }))

    expect(appliedBlocks()).toEqual(['paragraph'])
    expect(editorRef.current!.setMarkdown).not.toHaveBeenCalled()
  })

  it('formats the selection bold and italic through the editor, never by reloading the note', () => {
    const replaceMarkdown = vi.fn()
    const { editorRef, insertMarkdown } = renderToolbar({ replaceMarkdown })
    vi.mocked(editorRef.current!.getMarkdown).mockReturnValue('- [ ] Task\n\n\n\n\n\nSelected')

    chooseFromMenu('Format', 'Bold')
    chooseFromMenu('Format', 'Italic')

    expect(lexicalMocks.applyFormat).toHaveBeenNthCalledWith(1, 'bold')
    expect(lexicalMocks.applyFormat).toHaveBeenNthCalledWith(2, 'italic')
    // A whole-document reload drops the empty lines above the selection.
    expect(editorRef.current!.setMarkdown).not.toHaveBeenCalled()
    expect(replaceMarkdown).not.toHaveBeenCalled()
    expect(insertMarkdown).not.toHaveBeenCalled()
  })

  it('routes undo and redo through Lexical history, and copy through the editor markdown', async () => {
    const writeText = vi.fn()
    Object.assign(navigator, { clipboard: { writeText } })
    const { editorRef, insertMarkdown } = renderToolbar()
    vi.mocked(editorRef.current!.getMarkdown).mockReturnValue('Copied markdown')

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy markdown' }))

    expect(lexicalMocks.activeEditor.dispatchCommand).toHaveBeenNthCalledWith(1, lexicalCommandMocks.undo, undefined)
    expect(lexicalMocks.activeEditor.dispatchCommand).toHaveBeenNthCalledWith(2, lexicalCommandMocks.redo, undefined)
    expect(writeText).toHaveBeenCalledWith('Copied markdown')
    expect(insertMarkdown).not.toHaveBeenCalled()
  })

  it('pins Transcribe, Copy markdown, the Source toggle and Contents together at the end (R25)', () => {
    renderToolbar({ dictation: <button type="button" aria-label="Transcribe note">mic</button> })
    const pinned = screen.getByRole('button', { name: 'Markdown source' }).closest('.markdown-toolbar-pinned') as HTMLElement
    expect([...pinned.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Transcribe note', 'Copy markdown', 'Markdown source'])
    // None of them is in the strip that scrolls.
    expect(pinned.closest('.markdown-toolbar-primary')).toBeNull()
    cleanup()
    renderToolbar()
    expect(screen.queryByRole('button', { name: 'Transcribe note' })).not.toBeInTheDocument()
  })

  it('runs Format, Heading, List and Insert with no divider, then Undo and Redo, then Promote to task behind a divider', () => {
    render(<MarkdownToolbar editorRef={createEditorRef()} disabled={false} insertMarkdown={vi.fn()} promoteChecklistItem={vi.fn()} />)
    const strip = document.querySelector('.markdown-toolbar-primary') as HTMLElement
    const layout = [...strip.querySelectorAll('button, .markdown-toolbar-separator')].map((element) => element.getAttribute('aria-label') ?? '|')
    expect(layout).toEqual(['Format', 'Heading', 'List', 'Insert', '|', 'Undo', 'Redo', '|', 'Promote to task'])
  })

  it('does not run toolbar commands while disabled', () => {
    const insertMarkdown = vi.fn()
    const editorRef = createEditorRef()
    render(<MarkdownToolbar editorRef={editorRef} disabled insertMarkdown={insertMarkdown} />)

    fireEvent.click(screen.getByRole('button', { name: 'Format' }))
    expect(screen.queryByRole('menu', { name: 'Format' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    expect(screen.queryByRole('menu', { name: 'Insert' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

    expect(lexicalMocks.applyFormat).not.toHaveBeenCalled()
    expect(lexicalMocks.activeEditor.dispatchCommand).not.toHaveBeenCalled()
    expect(insertMarkdown).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Insert link' })).not.toBeInTheDocument()
  })

  it('groups the formats under Format, the lists and indents under List, and the inserts under Insert, with no touch-only Attach on the Mac', () => {
    renderToolbar()
    for (const name of ['Bold', 'Italic', 'Strikethrough', 'Quote', 'Code', 'Bulleted list', 'Numbered list', 'Checklist', 'Indent', 'Outdent', 'Link', 'Image', 'Attach', 'Object link', 'Insert view', 'Table', 'Divider']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }

    fireEvent.click(screen.getByRole('button', { name: 'Format' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Bold', 'Italic', 'Strikethrough', 'Quote', 'Code'])
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Numbered list', 'Bulleted list', 'Checklist', 'Indent', 'Outdent'])
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Link', 'Image', 'Object link', 'Insert view', 'Table', 'Divider'])
  })

  it('offers Attach in the Insert menu on touch, and opens the Attach sheet from it', () => {
    renderToolbar({ chrome: 'notes', toolbar: 'bar' })
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Link', 'Image', 'Attach', 'Object link', 'Insert view', 'Table', 'Divider'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Attach' }))
    expect(screen.getByRole('group', { name: 'Attach' })).toBeInTheDocument()
  })

  it('draws the iPhone bottom bar from the same buttons: the single Source toggle, then the note actions', async () => {
    renderToolbar({ chrome: 'notes', toolbar: 'pill' })
    const bar = await screen.findByRole('toolbar', { name: 'Note actions' })
    expect(within(bar).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Markdown source', 'Checklist', 'Attach', 'Capture', 'New note'])
    // The top toolbar is not drawn with the pill.
    expect(screen.queryByRole('toolbar', { name: 'Markdown formatting toolbar' })).not.toBeInTheDocument()
  })

  it('runs strikethrough, indent and outdent where the caret is, and gives the editor focus back each time', () => {
    renderToolbar()
    chooseFromMenu('Format', 'Strikethrough')
    chooseFromMenu('List', 'Indent')
    chooseFromMenu('List', 'Outdent')
    expect(lexicalMocks.applyFormat).toHaveBeenCalledWith('strikethrough')
    expect(lexicalMocks.activeEditor.dispatchCommand.mock.calls).toEqual([[lexicalCommandMocks.indent, undefined], [lexicalCommandMocks.outdent, undefined]])
    expect(lexicalMocks.activeEditor.focus).toHaveBeenCalledTimes(3)
  })

  it('acts on the line the caret was on when the menu opened, and gives the editor focus back there', () => {
    const { editorRef } = renderToolbar()
    const kept = { type: 'range', getNodes: () => [], clone() { return this } }
    lexicalMocks.getSelection.mockReturnValue(kept)

    chooseFromMenu('List', 'Bulleted list')

    // The menu took focus and the editor dropped its selection: the kept one goes back first.
    expect(lexicalMocks.activeEditor.update).toHaveBeenCalledWith(expect.any(Function), { discrete: true })
    expect(lexicalMocks.setSelection).toHaveBeenCalledWith(kept)
    expect(lexicalMocks.applyListType).toHaveBeenCalledWith('bullet')
    expect(lexicalMocks.activeEditor.focus).toHaveBeenCalled()
    // Never a whole-note reload: that moved the caret to the start and, with no selection, hit the first line.
    expect(editorRef.current!.setMarkdown).not.toHaveBeenCalled()
  })

  it('toggles a list or quote off when the caret line already is one, and formats inline code', () => {
    lexicalMocks.currentListType = 'number'
    lexicalMocks.currentBlockType = 'quote'
    renderToolbar()

    chooseFromMenu('List', 'Numbered list')
    chooseFromMenu('List', 'Checklist')
    chooseFromMenu('Format', 'Quote')
    chooseFromMenu('Format', 'Code')

    // Off turns only the caret's item (or quote) back into a paragraph, never the whole list.
    expect(lexicalMocks.applyListType.mock.calls).toEqual([['check']])
    expect(appliedBlocks()).toEqual(['paragraph', 'paragraph'])
    expect(lexicalMocks.applyFormat).toHaveBeenCalledWith('code')
  })

  it('enables Promote to task only when the caret is in a checklist item', () => {
    render(<MarkdownToolbar editorRef={createEditorRef()} disabled={false} insertMarkdown={vi.fn()} promoteChecklistItem={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Promote to task' })).toBeDisabled()

    cleanup()
    lexicalMocks.currentListType = 'check'
    const promote = vi.fn()
    render(<MarkdownToolbar editorRef={createEditorRef()} disabled={false} insertMarkdown={vi.fn()} promoteChecklistItem={promote} />)
    fireEvent.click(screen.getByRole('button', { name: 'Promote to task' }))
    expect(promote).toHaveBeenCalledOnce()
  })

  it('switches rich text and markdown source with one toggle', () => {
    renderToolbar()
    const toggle = screen.getByRole('button', { name: 'Markdown source' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: 'Rich text' })).not.toBeInTheDocument()
    fireEvent.click(toggle)
    expect(lexicalMocks.setViewMode).toHaveBeenCalledWith('source')

    cleanup()
    lexicalMocks.viewMode = 'source'
    renderToolbar()
    expect(screen.getByRole('button', { name: 'Markdown source' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }))
    expect(lexicalMocks.setViewMode).toHaveBeenLastCalledWith('rich-text')
  })

  it('does not rewrite text selected inside an existing fenced code block', () => {
    const markdown = 'Before\n```text\nconst answer = 42\n```\nAfter'

    expect(toggleMarkdownCodeBlockInDocument(markdown, 'const answer = 42')).toEqual({
      markdown,
      changed: false,
    })
  })

  it('does not delete a fenced block when only a fence marker is selected', () => {
    const markdown = 'Before\n```text\nconst answer = 42\n```\nAfter'

    expect(toggleMarkdownCodeBlockInDocument(markdown, '```text')).toEqual({
      markdown,
      changed: false,
    })
  })

  it('keeps toolbar mouse down from stealing editor focus before insertion', () => {
    renderToolbar()
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })

    screen.getByRole('button', { name: 'Insert' }).dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
  })

  it('opens an object picker and inserts resolved object links without native prompts', async () => {
    const promptSpy = vi.spyOn(window, 'prompt')
    // The read-model object search the panels pass (src/app/objectLinkSearch.ts), over a test index.
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [taskRecordFixture({ id: 'task_launch', name: 'Launch plan' }), noteRecordFixture({ id: 'note_retro', body: 'Retro notes' })] })
    const { insertMarkdown } = renderToolbar({ searchObjectReferences: createObjectLinkSearch(testReadModelView(index)) })

    chooseFromMenu('Insert', 'Object link')

    expect(promptSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Insert object link' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Launch plan/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Retro notes/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveTextContent('')
    fireEvent.change(screen.getByLabelText('Search objects'), { target: { value: 'launch' } })
    fireEvent.click(screen.getByRole('option', { name: /Launch plan/ }))

    expect(insertMarkdown).toHaveBeenCalledWith('[Launch plan](poutine://object/task_launch)')
    expect(screen.queryByRole('dialog', { name: 'Insert object link' })).not.toBeInTheDocument()
  })

  it('never offers the note being edited in the Insert object link picker', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [taskRecordFixture({ id: 'task_launch', name: 'Launch plan' }), noteRecordFixture({ id: 'note_retro', body: 'Retro notes' })] })
    renderToolbar({ searchObjectReferences: createObjectLinkSearch(testReadModelView(index)), noteId: 'note_retro' })

    chooseFromMenu('Insert', 'Object link')

    expect(screen.getByRole('option', { name: /Launch plan/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Retro notes/ })).not.toBeInTheDocument()
  })

  it('opens a link popover and inserts markdown links without native prompts', () => {
    const promptSpy = vi.spyOn(window, 'prompt')
    const { insertMarkdown } = renderToolbar()

    chooseFromMenu('Insert', 'Link')

    expect(promptSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Insert link' })).toBeInTheDocument()
    expect(screen.getByLabelText('URL').compareDocumentPosition(screen.getByLabelText('Text'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getByLabelText('Text')).toHaveValue('Selected')
    expect(screen.getByLabelText('Text')).toHaveAttribute('placeholder', 'Link')
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveTextContent('')
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Insert' })).toHaveTextContent('')
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.com' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Insert' }))

    expect(insertMarkdown).toHaveBeenCalledWith('[Selected](https://example.com)')
    expect(screen.queryByRole('dialog', { name: 'Insert link' })).not.toBeInTheDocument()
  })

  it('keeps the link popover open and shows an error when the link cannot be inserted', () => {
    const insertMarkdown = vi.fn(() => {
      throw new Error('Link insert failed.')
    })
    renderToolbar({ insertMarkdown })

    chooseFromMenu('Insert', 'Link')
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.com' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Insert' }))

    expect(insertMarkdown).toHaveBeenCalledWith('[Selected](https://example.com)')
    expect(screen.getByRole('dialog', { name: 'Insert link' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Link insert failed.')
  })

  it('keeps the link popover open when async insertion fails', async () => {
    const insertMarkdown = vi.fn(async () => {
      throw new Error('Markdown insert did not change the note.')
    })
    renderToolbar({ insertMarkdown })

    chooseFromMenu('Insert', 'Link')
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.com' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Insert' }))

    await screen.findByRole('alert')
    expect(insertMarkdown).toHaveBeenCalledWith('[Selected](https://example.com)')
    expect(screen.getByRole('dialog', { name: 'Insert link' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Markdown insert did not change the note.')
  })

  it('shows a link validation error instead of silently disabling save', () => {
    const { insertMarkdown } = renderToolbar()

    chooseFromMenu('Insert', 'Link')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Insert' }))

    expect(insertMarkdown).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Insert link' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a URL before inserting the link.')
    expect(screen.getByLabelText('URL')).toHaveAttribute('aria-invalid', 'true')
  })

  it('keeps the link popover open and blocks malformed link URIs', () => {
    const { insertMarkdown } = renderToolbar()

    chooseFromMenu('Insert', 'Link')
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'not a uri' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Insert' }))

    expect(insertMarkdown).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Insert link' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a well-formed URI before inserting the link.')
    expect(screen.getByLabelText('URL')).toHaveAttribute('aria-invalid', 'true')
  })

  it('allows poutine object URIs in the link popover', () => {
    const { insertMarkdown } = renderToolbar()

    chooseFromMenu('Insert', 'Link')
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'poutine://object/task_launch' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Insert' }))

    expect(insertMarkdown).toHaveBeenCalledWith('[Selected](poutine://object/task_launch)')
    expect(screen.queryByRole('dialog', { name: 'Insert link' })).not.toBeInTheDocument()
  })

  it('uses Link as a placeholder when no markdown text is selected', () => {
    const { editorRef } = renderToolbar()
    vi.mocked(editorRef.current!.getSelectionMarkdown).mockReturnValue('')

    chooseFromMenu('Insert', 'Link')

    const textInput = screen.getByLabelText('Text')
    expect(textInput).toHaveValue('')
    expect(textInput).toHaveAttribute('placeholder', 'Link')
  })

  // A file is copied into the note's folder and embedded (it shows).
  it('chooses an image file from the Image popover and hands it to the note as a photo', () => {
    const onAttachFiles = vi.fn()
    const { insertMarkdown } = renderToolbar({ onAttachFiles })
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined)

    chooseFromMenu('Insert', 'Image')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Insert image' })).getByRole('button', { name: /Choose file/u }))

    expect(screen.queryByRole('dialog', { name: 'Insert image' })).not.toBeInTheDocument()
    const input = clickSpy.mock.contexts[0] as HTMLInputElement
    expect(input).toHaveAttribute('type', 'file')
    expect(input).toHaveAttribute('accept', 'image/*')
    const file = new File(['png'], 'photo.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })
    expect(onAttachFiles).toHaveBeenCalledWith([file], 'photo')
    expect(insertMarkdown).not.toHaveBeenCalled()
  })

  // CAM-7: the Mac Image popover's Camera runs the one capture flow and attaches the pages like picked photos.
  it('takes pages with the Camera button of the Image popover and attaches them as camera photos', async () => {
    const onAttachFiles = vi.fn()
    cameraApi.capturePages = vi.fn(async () => ({ pages: [
      { bytes: new Uint8Array([1]), mimeType: 'image/jpeg', width: 10, height: 10 },
      { bytes: new Uint8Array([2]), mimeType: 'image/jpeg', width: 10, height: 10 },
    ] }))
    renderToolbar({ onAttachFiles })

    chooseFromMenu('Insert', 'Image')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Insert image' })).getByRole('button', { name: 'Camera' }))

    await waitFor(() => expect(onAttachFiles).toHaveBeenCalledTimes(1))
    expect(cameraApi.capturePages).toHaveBeenCalledWith(expect.objectContaining({ mode: 'photo', purpose: 'note' }))
    const [files, source] = onAttachFiles.mock.calls[0] as [File[], string]
    expect(source).toBe('camera')
    expect(files).toHaveLength(2)
    expect(files[0]?.type).toBe('image/jpeg')
  })

  it('attaches nothing when the capture is cancelled, and offers no Camera without a camera', async () => {
    const onAttachFiles = vi.fn()
    cameraApi.capturePages = vi.fn(async () => ({ cancelled: true }))
    renderToolbar({ onAttachFiles })
    chooseFromMenu('Insert', 'Image')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Insert image' })).getByRole('button', { name: 'Camera' }))
    await waitFor(() => expect(cameraApi.capturePages).toHaveBeenCalled())
    expect(onAttachFiles.mock.calls).toEqual([])
    cleanup()

    cameraApi.capturePages = undefined
    renderToolbar({ onAttachFiles })
    chooseFromMenu('Insert', 'Image')
    expect(within(screen.getByRole('dialog', { name: 'Insert image' })).queryAllByRole('button', { name: 'Camera' })).toHaveLength(0)
  })

  // A remote image shows only from the vault's cache (SEC-2): it is downloaded before it goes in.
  it('downloads and caches an image address before inserting it', async () => {
    const cacheRemoteImage = vi.fn(async () => undefined)
    const { insertMarkdown } = renderToolbar({ cacheRemoteImage })

    chooseFromMenu('Insert', 'Image')
    fireEvent.change(screen.getByLabelText('Image address'), { target: { value: 'https://images.example.com/marigold.png' } })
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Insert image' })).getByRole('button', { name: 'Insert' }))

    await waitFor(() => expect(insertMarkdown).toHaveBeenCalledWith('![](https://images.example.com/marigold.png)'))
    expect(cacheRemoteImage).toHaveBeenCalledWith('https://images.example.com/marigold.png')
    expect(cacheRemoteImage.mock.invocationCallOrder[0]).toBeLessThan(at(insertMarkdown.mock.invocationCallOrder, 0))
  })

  it('keeps the Image popover open with the reason when the address is refused or the download fails', async () => {
    const cacheRemoteImage = vi.fn(async () => { throw new Error('The server did not return the image. (HTTP 404)') })
    const { insertMarkdown } = renderToolbar({ cacheRemoteImage })

    chooseFromMenu('Insert', 'Image')
    const dialog = screen.getByRole('dialog', { name: 'Insert image' })
    fireEvent.change(screen.getByLabelText('Image address'), { target: { value: 'http://images.example.com/a.png' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Insert' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Only https')
    expect(cacheRemoteImage).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Image address'), { target: { value: 'https://images.example.com/missing.png' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Insert' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('HTTP 404')
    expect(insertMarkdown).not.toHaveBeenCalled()
  })

  it('offers each view kind as an opaque text button with its kind icon, wrapping within the editor', () => {
    renderToolbar()
    chooseFromMenu('Insert', 'Insert view')

    const menu = screen.getByRole('menu', { name: 'Insert live table' })
    expect(menu).toHaveClass('markdown-view-menu')
    expect(menu.style.maxWidth).not.toBe('')
    const items = within(menu).getAllByRole('menuitem')
    expect(items.length).toBeGreaterThan(1)
    for (const item of items) {
      expect(item).toHaveClass('button-base', 'button-text')
      expect(item.querySelector('svg')).toBeInTheDocument()
    }
    expect(items.map((item) => item.textContent)).toContain('Task')
  })

  it('cancels insert popovers without inserting markdown', () => {
    const { insertMarkdown } = renderToolbar()

    chooseFromMenu('Insert', 'Link')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(insertMarkdown).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Insert link' })).not.toBeInTheDocument()
  })
})
