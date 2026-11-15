import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NoteBodyEditorBinding } from '../app/useNoteBodyEditorBinding'

/**
 * The note panel's body binding (useNoteBodyEditorBinding) driving the real
 * MarkdownBodyEditor: a body replaced outside the editor (field undo, Discard
 * Draft And Reload) is what the editor shows, and the editor never re-emits the
 * text it held over it (which would recreate the draft and autosave it over the
 * file).
 */

const mockEditor = vi.hoisted(() => ({
  onChange: null as null | ((markdown: string, initialMarkdownNormalize: boolean) => void),
  history: [] as string[],
  current: '',
  applyUndo: null as null | ((markdown: string) => void),
  editor: {
    dispatchCommand(command: { type?: string }) {
      if (command?.type === 'CLEAR_HISTORY_COMMAND') {
        mockEditor.history = []
        return true
      }
      if (command?.type === 'UNDO_COMMAND') {
        const previous = mockEditor.history.pop()
        if (previous === undefined || !mockEditor.applyUndo) return false
        mockEditor.applyUndo(previous)
        return true
      }
      return false
    },
    update() {},
  },
}))

vi.mock('@mdxeditor/editor', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <>{children}</>
  const plugin = () => ({})
  const MDXEditor = forwardRef(function MockMDXEditor(
    props: { markdown: string; onChange?: (markdown: string, initialMarkdownNormalize: boolean) => void },
    ref,
  ) {
    const markdownRef = useRef(props.markdown)
    const [shown, setShown] = useState(props.markdown)
    const mounted = useRef(false)
    if (!mounted.current) {
      mounted.current = true
      mockEditor.history = []
      mockEditor.current = props.markdown
    }
    mockEditor.applyUndo = (value: string) => {
      markdownRef.current = value
      mockEditor.current = value
      setShown(value)
      props.onChange?.(value, false)
    }
    mockEditor.onChange = (markdown: string, initialMarkdownNormalize: boolean) => {
      if (!initialMarkdownNormalize && markdown !== markdownRef.current) mockEditor.history.push(markdownRef.current)
      markdownRef.current = markdown
      mockEditor.current = markdown
      setShown(markdown)
      props.onChange?.(markdown, initialMarkdownNormalize)
    }
    if (markdownRef.current !== props.markdown && shown !== props.markdown) {
      markdownRef.current = props.markdown
      mockEditor.current = props.markdown
      setShown(props.markdown)
    }
    useImperativeHandle(ref, () => ({
      getMarkdown: () => markdownRef.current,
      setMarkdown: (value: string) => {
        if (value !== markdownRef.current) mockEditor.history.push(markdownRef.current)
        markdownRef.current = value
        mockEditor.current = value
        setShown(value)
      },
      insertMarkdown: vi.fn(),
      focus: vi.fn(),
    }))
    return <p data-testid="editor-text">{shown}</p>
  })
  return {
    BoldItalicUnderlineToggles: passthrough,
    CreateLink: passthrough,
    DiffSourceToggleWrapper: passthrough,
    InsertImage: passthrough,
    InsertTable: passthrough,
    ListsToggle: passthrough,
    MDXEditor,
    UndoRedo: passthrough,
    diffSourcePlugin: plugin,
    headingsPlugin: plugin,
    imagePlugin: plugin,
    codeBlockPlugin: plugin,
    linkPlugin: plugin,
    listsPlugin: plugin,
    markdownShortcutPlugin: plugin,
    quotePlugin: plugin,
    addExportVisitor$: {},
    addToMarkdownExtension$: {},
    addImportVisitor$: {},
    addLexicalNode$: {},
    addMdastExtension$: {},
    addSyntaxExtension$: {},
    createRootEditorSubscription$: {},
    historyState$: {},
    realmPlugin: (config?: { init?: (realm: { sub: () => void; pub: () => void; pubIn: () => void; getValue: () => typeof mockEditor.editor }) => void }) => () => {
      config?.init?.({
        sub: () => undefined,
        pub: () => undefined,
        pubIn: () => undefined,
        getValue: () => mockEditor.editor,
      })
      return {}
    },
    rootEditor$: {},
    viewMode$: {},
    tablePlugin: plugin,
    thematicBreakPlugin: plugin,
    toolbarPlugin: plugin,
    useCodeBlockEditorContext: () => ({ setCode: vi.fn() }),
  }
})

import { MarkdownBodyEditor } from './MarkdownBodyEditor'
import { useNoteBodyEditorBinding } from '../app/useNoteBodyEditorBinding'
import { useObjectDraft } from '../app/useObjectDraft'

type Controls = {
  binding: NoteBodyEditorBinding
  setBase: (body: string) => void
  setDraft: (body: string | undefined) => void
  setNote: (id: string, base: string) => void
}

const noteId = 'note_bind1234'

/** The note panel's wiring: a draft store and a record base, the binding, the editor. */
function NotePanelHarness({ initialBase, initialNoteId = noteId, controls, onDraft }: {
  initialBase: string
  initialNoteId?: string
  controls: { current: Controls | null }
  onDraft: (body: string) => void
}) {
  const [currentNoteId, setNoteId] = useState(initialNoteId)
  const [base, setBase] = useState(initialBase)
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const binding = useNoteBodyEditorBinding({ noteId: currentNoteId, baseBody: base, draftBody: draft, pendingLocalEdit: false })
  controls.current = {
    binding,
    setBase,
    setDraft,
    setNote: (id, nextBase) => {
      setNoteId(id)
      setBase(nextBase)
      setDraft(undefined)
    },
  }
  return (
    <MarkdownBodyEditor
      value={binding.value}
      valueRevision={binding.revision}
      valueHash={binding.hash}
      explicitReloadToken={binding.explicitReloadToken}
      vaultPath="/vault"
      noteId={currentNoteId}
      onChange={(next, metadata) => {
        binding.editorCommitted(next, metadata.revision, metadata.hash)
        setDraft(next)
        onDraft(next)
      }}
    />
  )
}

function renderHarness(initialBase: string, initialNoteId?: string) {
  const controls: { current: Controls | null } = { current: null }
  const onDraft = vi.fn()
  render(<NotePanelHarness initialBase={initialBase} initialNoteId={initialNoteId} controls={controls} onDraft={onDraft} />)
  return { controls: () => controls.current!, onDraft }
}

async function settle() {
  await act(async () => {
    vi.advanceTimersByTime(1_000)
    await Promise.resolve()
    await Promise.resolve()
  })
}

function typeInEditor(markdown: string) {
  act(() => {
    mockEditor.onChange?.(markdown, false)
    vi.advanceTimersByTime(300)
  })
}

/** History was cleared, so Undo cannot put the previous note's text back. */
async function expectClearedUndoLeaves(shown: string, onDraft: ReturnType<typeof vi.fn>) {
  expect(screen.getByTestId('editor-text').textContent).toBe(shown)
  expect(mockEditor.history).toEqual([])
  onDraft.mockClear()
  act(() => {
    mockEditor.editor.dispatchCommand({ type: 'UNDO_COMMAND' })
  })
  await settle()
  expect(screen.getByTestId('editor-text').textContent).toBe(shown)
  expect(onDraft).not.toHaveBeenCalled()
}

describe('note body binding', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('Discard Changes shows the file body and never re-emits the discarded text', async () => {
    vi.useFakeTimers()
    const { controls, onDraft } = renderHarness('Original body')
    await settle()
    typeInEditor('Original body, edited')
    expect(onDraft).toHaveBeenLastCalledWith('Original body, edited')
    onDraft.mockClear()

    // The file changed on disk meanwhile; the reload read it and the draft is discarded. The
    // panel's record still holds the body it loaded until the reloaded copy arrives.
    act(() => {
      controls().binding.replaceEditorBody('Body from disk', { whileBaseIs: 'Original body' })
      controls().setDraft(undefined)
    })
    await settle()
    expect(screen.getByTestId('editor-text').textContent).toBe('Body from disk')
    expect(onDraft).not.toHaveBeenCalled()

    act(() => controls().setBase('Body from disk'))
    await settle()
    expect(screen.getByTestId('editor-text').textContent).toBe('Body from disk')
    expect(onDraft).not.toHaveBeenCalled()
  })

  it('Discard Changes of an unchanged file shows the saved body again', async () => {
    vi.useFakeTimers()
    const { controls, onDraft } = renderHarness('Saved body')
    await settle()
    typeInEditor('Saved body plus typing')
    onDraft.mockClear()

    act(() => {
      controls().binding.replaceEditorBody('Saved body', { whileBaseIs: 'Saved body' })
      controls().setDraft(undefined)
    })
    await settle()
    expect(screen.getByTestId('editor-text').textContent).toBe('Saved body')
    expect(onDraft).not.toHaveBeenCalled()
  })

  it('a field undo of the body shows the restored draft', async () => {
    vi.useFakeTimers()
    const { controls, onDraft } = renderHarness('One')
    await settle()
    typeInEditor('One two')
    typeInEditor('One two three')
    onDraft.mockClear()

    act(() => {
      controls().setDraft('One two')
      controls().binding.replaceEditorBody('One two')
    })
    await settle()
    expect(screen.getByTestId('editor-text').textContent).toBe('One two')
    expect(onDraft).not.toHaveBeenCalled()

    // Undone back to no body draft at all: the saved body.
    act(() => {
      controls().setDraft(undefined)
      controls().binding.replaceEditorBody('One')
    })
    await settle()
    expect(screen.getByTestId('editor-text').textContent).toBe('One')
    expect(onDraft).not.toHaveBeenCalled()
  })

  it('after Discard Changes, Undo does not write the discarded text back', async () => {
    vi.useFakeTimers()
    const { controls, onDraft } = renderHarness('Original body')
    await settle()
    typeInEditor('Original body, edited')
    act(() => {
      controls().binding.replaceEditorBody('Body from disk', { whileBaseIs: 'Original body' })
      controls().setDraft(undefined)
    })
    await settle()
    act(() => controls().setBase('Body from disk'))
    await settle()
    await expectClearedUndoLeaves('Body from disk', onDraft)
  })

  it('after the editor switches notes, Undo does not write the first note into the second', async () => {
    vi.useFakeTimers()
    const { controls, onDraft } = renderHarness('Original body', 'note_aaaa1111')
    await settle()
    typeInEditor('Note A typed')
    await settle()
    act(() => controls().setNote('note_bbbb2222', 'Note B body'))
    await settle()
    await expectClearedUndoLeaves('Note B body', onDraft)
  })

  // FR5 + FR9 (NF3): the editor's normalize pass of the loaded note arrives late (the first note
  // opened after start-up), then a sync/outside change lands on the open, idle note. Nothing was
  // edited, so nothing is written, and the editor shows the incoming body.
  it('an open idle note shows an incoming change and never writes its stale copy back', async () => {
    vi.useFakeTimers()
    const { controls, onDraft } = renderHarness('Visit <https://example.com>')
    await settle()
    act(() => {
      mockEditor.onChange?.('Visit [https://example.com](https://example.com)', true)
    })
    await settle()
    expect(onDraft).not.toHaveBeenCalled()
    act(() => controls().setBase('Visit <https://example.com>, edited on the iPad'))
    await settle()
    await settle()
    expect(screen.getByTestId('editor-text').textContent).toBe('Visit <https://example.com>, edited on the iPad')
    expect(onDraft).not.toHaveBeenCalled()
  })

  it('a base body the editor already emitted is not pushed back over newer typing', async () => {
    vi.useFakeTimers()
    const { controls, onDraft } = renderHarness('Start')
    await settle()
    typeInEditor('Start, saved')
    // The save cleared the draft before the record reloaded the saved copy.
    act(() => controls().setDraft(undefined))
    await settle()
    act(() => controls().setBase('Start, saved'))
    await settle()
    expect(screen.getByTestId('editor-text').textContent).toBe('Start, saved')
    expect(onDraft).not.toHaveBeenCalledWith('Start')
  })
})

describe('pending editor commits on every flush path', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  type Panel = { id: string; objectId: string }

  /** The window's draft store as the shell has it: the ref is current at once, the rendered
   *  state (what an editor-state check reads) only after the next render. */
  function DraftWindowHarness({ controller, store, onSave }: {
    controller: { current: ReturnType<typeof useObjectDraft<Panel>> | null }
    store: { current: Record<string, string> }
    onSave: (body: string | undefined) => void
  }) {
    const [renderedDrafts] = useState<Record<string, string>>({})
    const panels: Panel[] = [{ id: 'note:note_flush123', objectId: 'note_flush123' }]
    controller.current = useObjectDraft<Panel>({
      panels,
      getPanelId: (panel) => panel.id,
      getSaveKey: (panel) => panel.objectId,
      // Rendered state: dirty only once a draft reached a render (never, in this harness).
      getState: (panel) => ({ dirty: renderedDrafts[panel.objectId] !== undefined, valid: true }),
      save: (panel) => onSave(store.current[panel.objectId]),
      delayMs: () => 60_000,
    })
    return (
      <MarkdownBodyEditor
        value="Typed"
        vaultPath="/vault"
        noteId="note_flush123"
        onChange={(next) => { store.current = { ...store.current, note_flush123: next } }}
      />
    )
  }

  function renderWindow() {
    const controller: { current: ReturnType<typeof useObjectDraft<Panel>> | null } = { current: null }
    const store = { current: {} as Record<string, string> }
    const onSave = vi.fn()
    render(<DraftWindowHarness controller={controller} store={store} onSave={onSave} />)
    return { controller: () => controller.current!, store, onSave }
  }

  it('save-all (quit, background, vault switch, LAN pre-sync) commits the editor\'s last typing and saves it', async () => {
    vi.useFakeTimers()
    const { controller, onSave } = renderWindow()
    // Typed less than the editor's commit debounce ago: nothing in the draft store yet.
    act(() => mockEditor.onChange?.('Typed, and the last words', false))
    expect(onSave).not.toHaveBeenCalled()

    await act(async () => { await controller().saveAllDirty() })

    expect(onSave).toHaveBeenCalledWith('Typed, and the last words')
  })

  it('a save before close commits the editor\'s pending typing first', () => {
    vi.useFakeTimers()
    const { controller, onSave } = renderWindow()
    act(() => mockEditor.onChange?.('Typed, then Cmd-W', false))

    act(() => { controller().saveBeforeClose({ id: 'note:note_flush123', objectId: 'note_flush123' }) })

    expect(onSave).toHaveBeenCalledWith('Typed, then Cmd-W')
  })
})
