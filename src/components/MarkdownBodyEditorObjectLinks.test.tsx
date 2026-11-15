import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { chatActionSpies } from '../test/chatActions.testkit'
import { kindMapFixture } from '../test/kindMapFixture'
import type { KindActions } from '../app/kindHooks/kindHooks'
import { forgetNoteAssetCleanup, hasPendingNoteAssetCleanup } from '../app/noteAssetCleanup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerCardReviewActions } from '../app/cardReviewActions'
import { markdownLinkSpans, objectReferenceDragMime } from '../domain/objectReferenceLinks'
import { markdownContentHash } from '../domain/markdownRevision'

const mockEditorState = vi.hoisted(() => ({
  imagePluginOptions: null as null | {
    disableImageResize?: boolean
    disableImageSettingsButton?: boolean
    EditImageToolbar?: () => React.ReactNode
    ImageDialog?: () => React.ReactNode
    imagePlaceholder?: () => React.ReactNode
    imagePreviewHandler?: (source: string) => Promise<string>
  },
  lastEditorProps: null as null | { suppressHtmlProcessing?: boolean; onChange?: (markdown: string, initialMarkdownNormalize: boolean) => void },
  imagePluginCalls: 0,
  toolbarPluginCalls: 0,
  focusCalls: 0,
  setMarkdownCalls: [] as string[],
  ignoreInsertMarkdown: false,
}))

const chatVaultMocks = vi.hoisted(() => ({
  recentChats: vi.fn<() => Promise<Array<{ remoteId: string; title: string }>>>(async () => []),
}))

vi.mock('@mdxeditor/editor', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <>{children}</>
  const plugin = () => ({})
  function renderedMarkdownHeadings(markdown: string, className?: string) {
    return (
      <div className={className} tabIndex={0}>
        {markdown.split(/\r?\n/).map((line, index) => {
          const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
          if (!match) return null
          const HeadingTag = `h${at(match, 1).length}` as keyof React.JSX.IntrinsicElements
          return (
            <HeadingTag key={`${index}-${match[2]}`}>
              <a href={`#${at(match, 2).toLowerCase().replace(/\s+/gu, '-')}`} />
              {match[2]}
            </HeadingTag>
          )
        })}
      </div>
    )
  }
  function renderedMarkdownImages(markdown: string) {
    const imageMatches = Array.from(markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu))
    return imageMatches.map((match, index) => (
      <img key={`${index}-${match[1]}`} src={match[1]} alt="" />
    ))
  }
  function renderedMarkdownLinks(markdown: string) {
    return markdownLinkSpans(markdown).flatMap((span, index) => {
      if (span.start > 0 && markdown[span.start - 1] === '!') return []
      return [(
        <a key={`${index}-${span.start}`} href={span.href}>{span.text}</a>
      )]
    })
  }
  const MDXEditor = forwardRef(function MockMDXEditor(
    props: { markdown: string; onChange?: (markdown: string, initialMarkdownNormalize: boolean) => void; suppressHtmlProcessing?: boolean; contentEditableClassName?: string },
    ref,
  ) {
    mockEditorState.lastEditorProps = props
    const markdownRef = useRef(props.markdown)
    useImperativeHandle(ref, () => ({
      getMarkdown: () => markdownRef.current,
      setMarkdown: (value: string) => {
        markdownRef.current = value
        mockEditorState.setMarkdownCalls.push(value)
      },
      insertMarkdown: (value: string) => {
        if (mockEditorState.ignoreInsertMarkdown) return
        markdownRef.current = markdownRef.current ? `${markdownRef.current}\n${value}` : value
      },
      focus: () => {
        mockEditorState.focusCalls += 1
      },
    }))
    return (
      <div
        className="markdown-body-mdxeditor"
        onDragOver={(event) => event.stopPropagation()}
        onDrop={(event) => event.stopPropagation()}
      >
        <p data-testid="editor-text">{props.markdown}</p>
        <div className="mdxeditor-root-contenteditable">
          {renderedMarkdownHeadings(props.markdown, props.contentEditableClassName)}
          {renderedMarkdownLinks(props.markdown)}
          {renderedMarkdownImages(props.markdown)}
        </div>
      </div>
    )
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
    imagePlugin: (options: { imagePreviewHandler?: (source: string) => Promise<string> }) => {
      mockEditorState.imagePluginCalls += 1
      mockEditorState.imagePluginOptions = options
      return {}
    },
    codeBlockPlugin: plugin,
    linkPlugin: plugin,
    listsPlugin: plugin,
    markdownShortcutPlugin: plugin,
    quotePlugin: plugin,
    realmPlugin: () => () => ({}),
    rootEditor$: {},
    tablePlugin: plugin,
    thematicBreakPlugin: plugin,
    toolbarPlugin: () => {
      mockEditorState.toolbarPluginCalls += 1
      return {}
    },
    useCodeBlockEditorContext: () => ({ setCode: vi.fn() }),
  }
})

vi.mock('../services/chatVault', () => ({
  setVaultChatArchived: vi.fn(),
  setVaultChatPinned: vi.fn(),
}))

import { openObjectChatMenuAtWith } from '../app/chatMenuActions'
import { MarkdownBodyEditor } from './MarkdownBodyEditor'
import { WorkspaceOverlayMenus } from './WorkspaceOverlayMenus'
import type { ObjectChatMenuState, ObjectContextMenuState, IdPopoverState } from '../app/types'
import { installMarkdownImageAssetMocks } from '../test/markdownImageTestUtils'
import { at } from '../test/at';

function mockSelectedMarkdownText(text: string) {
  const textNode = screen.getByTestId('editor-text').firstChild
  const rect = {
    left: 10,
    right: 80,
    top: 20,
    bottom: 40,
    width: 70,
    height: 20,
    x: 10,
    y: 20,
    toJSON: () => ({}),
  } as DOMRect
  vi.spyOn(window, 'getSelection').mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    toString: () => text,
    getRangeAt: () => ({
      commonAncestorContainer: textNode,
      getBoundingClientRect: () => rect,
    }),
  } as unknown as Selection)
  return rect
}

function appendMdxTransientPopup() {
  const popupContainer = document.createElement('div')
  popupContainer.className = 'mdxeditor-popup-container'
  popupContainer.innerHTML = '<div>Transient popup</div>'
  document.body.appendChild(popupContainer)
  return popupContainer
}

function urlDropDataTransfer(url = 'https://example.com/page', label = 'Example page') {
  return {
    types: ['text/uri-list', 'text/html', 'text/plain'],
    files: [],
    dropEffect: 'none',
    getData: vi.fn((format: string) => {
      if (format === 'text/uri-list') return url
      if (format === 'text/html') return `<a href="${url}">${label}</a>`
      if (format === 'text/plain') return url
      return ''
    }),
  }
}

async function openFirstImageEditPopover(container: HTMLElement) {
  fireEvent.mouseOver(container.querySelector('img') as HTMLImageElement)
  fireEvent.click(await screen.findByRole('button', { name: 'Edit image' }))
  return screen.findByLabelText('Image URL')
}

async function openFirstImageDeleteConfirmation(container: HTMLElement) {
  fireEvent.mouseOver(container.querySelector('img') as HTMLImageElement)
  fireEvent.click(await screen.findByRole('button', { name: 'Delete image' }))
  return screen.findByRole('alertdialog', { name: 'Delete image' })
}

function saveOpenImageUrlDraft() {
  fireEvent.click(screen.getByRole('button', { name: 'Save image' }))
}

async function changeFirstImageUrlDraft(container: HTMLElement, url: string) {
  await openFirstImageEditPopover(container)
  fireEvent.change(await screen.findByLabelText('Image URL'), { target: { value: url } })
  return screen.findByDisplayValue(url)
}

function renderRemoteImageEditor(
  onChange: React.ComponentProps<typeof MarkdownBodyEditor>['onChange'],
  value = 'Before\n\n![](https://example.com/image.png)\n\nAfter',
) {
  return render(
    <MarkdownBodyEditor
      value={value}
      vaultPath="/vault"
      noteId="note_12345678"
      onChange={onChange}
    />,
  )
}

async function saveFirstImageUrl(container: HTMLElement, url: string, commit: 'click' | 'pointerdown' | 'icon-pointerdown' = 'click') {
  await changeFirstImageUrlDraft(container, url)
  const saveButton = screen.getByRole('button', { name: 'Save image' })
  if (commit === 'pointerdown') {
    fireEvent.pointerDown(saveButton, { button: 0, pointerType: 'mouse' })
    return
  }
  if (commit === 'icon-pointerdown') {
    const saveIcon = saveButton.querySelector('svg')
    expect(saveIcon).not.toBeNull()
    fireEvent.pointerDown(saveIcon as SVGElement, { button: 0, pointerType: 'mouse' })
    return
  }
  fireEvent.click(saveButton)
}

function expectMarkdownChange(onChange: ReturnType<typeof vi.fn>, expected: unknown) {
  expect(onChange).toHaveBeenCalledWith(expected, expect.objectContaining({
    hash: expect.any(String),
    noteId: expect.any(String),
    previousHash: expect.any(String),
    previousRevision: expect.any(Number),
    revision: expect.any(Number),
    source: expect.any(String),
  }))
}

function expectNoMarkdownValue(onChange: ReturnType<typeof vi.fn>, value: string) {
  expect(onChange.mock.calls.some((call) => call[0] === value)).toBe(false)
}

function SelectionChatHarness({ openChatWithObjectContext }: { openChatWithObjectContext: (kind: 'note', id: string, chatId?: string, contextText?: string) => void }) {
  const [objectChatMenu, setObjectChatMenu] = useState<ObjectChatMenuState>(null)
  const [objectContextMenu, setObjectContextMenu] = useState<ObjectContextMenuState>(null)
  const [idPopover, setIdPopover] = useState<IdPopoverState>(null)
  const [chatActions] = useState(() => {
    const spies = chatActionSpies()
    spies.openWithContext.mockImplementation(openChatWithObjectContext)
    return spies.navActions
  })
  return (
    <>
      <MarkdownBodyEditor
        value="Selected note text"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
        onChatSelection={(text, rect) => {
          void openObjectChatMenuAtWith({
            vaultPath: '/vault',
            recentChats: () => chatVaultMocks.recentChats(),
            objectChatTargetLabel: (_kind, _id, fallback) => fallback,
            setObjectContextMenu,
            setWorkspaceTabContextMenu: vi.fn(),
            setObjectChatMenu,
          }, 'note', 'note_12345678', 'Selected note', rect.left, rect.bottom + 6, 'note:note_12345678', text)
        }}
      />
      <WorkspaceOverlayMenus
        deps={{
          workspaceReady: true,
          vaultPath: '/vault',
          objectContextMenu,
          setObjectContextMenu,
          objectChatMenu,
          setObjectChatMenu,
          idPopover,
          setIdPopover,
          objectBulkDeleteAction: () => ({ saved: true, disabledReason: '', onDelete: vi.fn() }),
          objectPinAction: () => ({ pinned: false, saved: true, onToggle: vi.fn() }),
          setObjectPinned: vi.fn(),
          objectArchiveAction: () => ({ archived: false, saved: true, onToggle: vi.fn() }),
          setObjectArchived: vi.fn(),
          snoozeTasksToTomorrow: vi.fn(),
          getTaskRecord: () => undefined,
          markTaskUrgent: vi.fn(),
          navActions: chatActions,
          copyText: vi.fn(),
          kindActions: kindMapFixture<KindActions>(() => ({}) as never),
          cardCreateFromCapture: vi.fn(async () => null),
        }}
      />
    </>
  )
}

describe('MarkdownBodyEditor object links', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    mockEditorState.imagePluginOptions = null
    mockEditorState.lastEditorProps = null
    mockEditorState.imagePluginCalls = 0
    mockEditorState.toolbarPluginCalls = 0
    mockEditorState.focusCalls = 0
    mockEditorState.setMarkdownCalls = []
    mockEditorState.ignoreInsertMarkdown = false
    chatVaultMocks.recentChats.mockReset()
    chatVaultMocks.recentChats.mockResolvedValue([])
    Reflect.deleteProperty(window, 'poutine')
  })

  it('suppresses raw HTML processing in vault markdown notes', () => {
    render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={vi.fn()} />,
    )

    expect(mockEditorState.lastEditorProps).toEqual(expect.objectContaining({ suppressHtmlProcessing: true }))
  })

  it('debounces parent markdown commits while typing and flushes on blur', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />,
    )

    act(() => {
      mockEditorState.lastEditorProps?.onChange?.('Existing a', false)
    })
    expect(onChange).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(299)
    })
    expect(onChange).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(onChange).toHaveBeenCalledWith('Existing a', expect.objectContaining({
      hash: markdownContentHash('Existing a'),
      revision: 1,
      source: 'typing',
    }))

    onChange.mockClear()
    act(() => {
      mockEditorState.lastEditorProps?.onChange?.('Existing ab', false)
    })
    expect(onChange).not.toHaveBeenCalled()

    const root = container.querySelector<HTMLElement>('.markdown-body-editor')
    expect(root).not.toBeNull()
    fireEvent.blur(root!)

    expect(onChange).toHaveBeenCalledWith('Existing ab', expect.objectContaining({
      hash: markdownContentHash('Existing ab'),
      revision: 2,
      source: 'typing',
    }))
  })

  it('keeps markdown edited in source mode when switching back to rich text', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />,
    )

    act(() => {
      mockEditorState.lastEditorProps?.onChange?.('Initial normalized', true)
    })
    expect(screen.getByTestId('editor-text')).toHaveTextContent('Existing')
    expect(onChange).not.toHaveBeenCalled()

    act(() => {
      vi.runOnlyPendingTimers()
    })
    // NF3/FR9: a normalize pass that arrives late (lazy first open) is still not an edit.
    act(() => {
      mockEditorState.lastEditorProps?.onChange?.('Late normalized', true)
      vi.advanceTimersByTime(300)
    })
    expect(onChange).not.toHaveBeenCalled()
    // Source mode reports its edits with the same flag; the user's typing marks them as edits.
    fireEvent.keyDown(screen.getByTestId('editor-text'), { key: 'c' })
    act(() => {
      mockEditorState.lastEditorProps?.onChange?.('Existing\n\n```text\nchanged\n```', true)
    })

    expect(screen.getByTestId('editor-text').textContent).toBe('Existing\n\n```text\nchanged\n```')

    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(onChange).toHaveBeenCalledWith('Existing\n\n```text\nchanged\n```', expect.objectContaining({
      hash: markdownContentHash('Existing\n\n```text\nchanged\n```'),
      revision: 1,
      source: 'source',
    }))
  })

  it('focuses the real editor after replacing a focused lazy fallback', async () => {
    const onAutoFocusConsumed = vi.fn()
    render(
      <MarkdownBodyEditor
        value="Existing"
        vaultPath="/vault"
        noteId="note_12345678"
        autoFocusOnMount
        onAutoFocusConsumed={onAutoFocusConsumed}
        onChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(mockEditorState.focusCalls).toBe(1)
    })
    expect(onAutoFocusConsumed).toHaveBeenCalled()
  })

  it('does not overwrite a locally revised editor with a stale external value', async () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const { rerender } = render(
      <MarkdownBodyEditor
        value="Draft body"
        valueRevision={0}
        valueHash={markdownContentHash('Draft body')}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    act(() => {
      mockEditorState.lastEditorProps?.onChange?.('Draft body with local edit', false)
      vi.advanceTimersByTime(300)
    })
    expect(onChange).toHaveBeenCalledWith('Draft body with local edit', expect.objectContaining({
      revision: 1,
      hash: markdownContentHash('Draft body with local edit'),
    }))
    onChange.mockClear()

    rerender(
      <MarkdownBodyEditor
        value=""
        valueRevision={0}
        valueHash={markdownContentHash('')}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    await act(async () => {})
    expect(onChange).toHaveBeenCalledWith('Draft body with local edit', expect.objectContaining({
      revision: 1,
      hash: markdownContentHash('Draft body with local edit'),
    }))
    expect(mockEditorState.setMarkdownCalls).toEqual([])
  })

  it('accepts a newer external markdown revision', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <MarkdownBodyEditor
        value="Draft body"
        valueRevision={0}
        valueHash={markdownContentHash('Draft body')}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    rerender(
      <MarkdownBodyEditor
        value="Externally updated body"
        valueRevision={2}
        valueHash={markdownContentHash('Externally updated body')}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    expect(mockEditorState.setMarkdownCalls).toContain('Externally updated body')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not rebuild editor plugins when parent callbacks change', () => {
    const { rerender } = render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={vi.fn()} onError={vi.fn()} />,
    )

    expect(mockEditorState.imagePluginCalls).toBe(1)
    expect(mockEditorState.toolbarPluginCalls).toBe(1)

    rerender(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={vi.fn()} onError={vi.fn()} />,
    )

    expect(mockEditorState.imagePluginCalls).toBe(1)
    expect(mockEditorState.toolbarPluginCalls).toBe(1)
  })

  it('disables built-in MDXEditor image UI in favor of Poutine image controls', () => {
    render(
      <MarkdownBodyEditor value="![chart](image_thumb.webp)" vaultPath="/vault" noteId="note_12345678" onChange={vi.fn()} onError={vi.fn()} />,
    )

    expect(mockEditorState.imagePluginOptions).toMatchObject({
      disableImageResize: true,
      disableImageSettingsButton: true,
    })
    expect(mockEditorState.imagePluginOptions?.ImageDialog?.()).toMatchObject({ type: React.Fragment })
    expect(mockEditorState.imagePluginOptions?.EditImageToolbar?.()).toMatchObject({ type: React.Fragment })
    expect(mockEditorState.imagePluginOptions?.imagePlaceholder?.()).toMatchObject({ type: React.Fragment })
  })

  it('inserts dragged object references as markdown links', async () => {
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />,
    )
    const editor = container.querySelector('.markdown-body-editor') as HTMLElement
    const dataTransfer = {
      types: [objectReferenceDragMime],
      dropEffect: 'none',
      getData: vi.fn((format: string) => format === objectReferenceDragMime
        ? JSON.stringify({ id: 'task_abc123xy', kind: 'task', title: 'Review launch plan' })
        : ''),
    }

    fireEvent.dragOver(editor, { dataTransfer })
    expect(dataTransfer.dropEffect).toBe('copy')
    fireEvent.drop(editor, { dataTransfer })

    await waitFor(() => expectMarkdownChange(onChange, 'Existing\n [Review launch plan](poutine://object/task_abc123xy) '))
    const popupContainer = appendMdxTransientPopup()
    await waitFor(() => expect(popupContainer.isConnected).toBe(false))
  })

  it('pastes an object link or an id as a titled link and leaves ordinary text', async () => {
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor
        value="Existing"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
        objectReferenceLabel={(id) => id === 'task_abc123xy' ? 'Review launch plan' : id}
      />,
    )
    const editor = container.querySelector('.markdown-body-editor') as HTMLElement
    const paste = (text: string) => fireEvent.paste(editor, {
      clipboardData: { getData: (type: string) => type === 'text/plain' ? text : '' },
    })

    paste('poutine://object/task_abc123xy')
    await waitFor(() => expectMarkdownChange(onChange, 'Existing\n[Review launch plan](poutine://object/task_abc123xy) '))

    onChange.mockClear()
    paste('task_abc123xy')
    await waitFor(() => expectMarkdownChange(onChange, 'Existing\n[Review launch plan](poutine://object/task_abc123xy) \n[Review launch plan](poutine://object/task_abc123xy) '))

    onChange.mockClear()
    paste('see task_abc123xy today')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('inserts dragged object references before the rich editor consumes the drop', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />,
    )
    const editorSurface = document.querySelector('.markdown-body-mdxeditor') as HTMLElement
    const dataTransfer = {
      types: [objectReferenceDragMime],
      dropEffect: 'none',
      getData: vi.fn((format: string) => format === objectReferenceDragMime
        ? JSON.stringify({ id: 'task_abc123xy', kind: 'task', title: 'Review launch plan' })
        : ''),
    }

    fireEvent.dragOver(editorSurface, { dataTransfer })
    expect(dataTransfer.dropEffect).toBe('copy')
    fireEvent.drop(editorSurface, { dataTransfer })

    await waitFor(() => expectMarkdownChange(onChange, 'Existing\n [Review launch plan](poutine://object/task_abc123xy) '))
  })

  it('separates dropped object links from neighboring rich links', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor value="[Existing link](poutine://object/task_existing)" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />,
    )
    const existingLink = screen.getByRole('link', { name: 'Existing link' })
    const dataTransfer = {
      types: [objectReferenceDragMime],
      dropEffect: 'none',
      getData: vi.fn((format: string) => format === objectReferenceDragMime
        ? JSON.stringify({ id: 'task_abc123xy', kind: 'task', title: 'Review launch plan' })
        : ''),
    }

    fireEvent.dragOver(existingLink, { dataTransfer })
    fireEvent.drop(existingLink, { dataTransfer })

    await waitFor(() => expectMarkdownChange(onChange, expect.stringContaining(' [Review launch plan](poutine://object/task_abc123xy) ')))
  })

  it('inserts dragged urls as markdown links', async () => {
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />,
    )
    const editor = container.querySelector('.markdown-body-editor') as HTMLElement
    const dataTransfer = urlDropDataTransfer()

    fireEvent.dragOver(editor, { dataTransfer })
    expect(dataTransfer.dropEffect).toBe('copy')
    fireEvent.drop(editor, { dataTransfer })

    await waitFor(() => expectMarkdownChange(onChange, 'Existing\n [Example page](https://example.com/page) '))
    const popupContainer = appendMdxTransientPopup()
    await waitFor(() => expect(popupContainer.isConnected).toBe(false))
  })

  it('reports an error when markdown insertion does not change the editor', async () => {
    mockEditorState.ignoreInsertMarkdown = true
    const onChange = vi.fn()
    const onError = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={onChange} onError={onError} />,
    )
    const editor = container.querySelector('.markdown-body-editor') as HTMLElement
    const dataTransfer = urlDropDataTransfer()

    fireEvent.dragOver(editor, { dataTransfer })
    fireEvent.drop(editor, { dataTransfer })

    await waitFor(() => expect(onError).toHaveBeenCalledWith('Markdown insert did not change the note.'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('saves dropped image files and inserts linked thumbnail markdown', async () => {
    const onChange = vi.fn()
    const { writeBinaryFile } = installMarkdownImageAssetMocks({
      naturalWidth: 640,
      naturalHeight: 480,
      randomUUID: '12345678-90ab-cdef-1234-567890abcdef',
    })
    const { container } = render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />,
    )
    const editor = container.querySelector('.markdown-body-editor') as HTMLElement
    const file = new File(['image'], 'Dragged Image.png', { type: 'image/png' })
    const dataTransfer = {
      types: ['Files'],
      files: [file],
      dropEffect: 'none',
      getData: vi.fn(() => ''),
    }

    fireEvent.dragOver(editor, { dataTransfer })
    expect(dataTransfer.dropEffect).toBe('copy')
    fireEvent.drop(editor, { dataTransfer })

    await waitFor(() => expectMarkdownChange(onChange, 'Existing\n\n\n[![Dragged Image](1234567890ab-dragged-image_thumb.webp)](1234567890ab-dragged-image.webp)\n\n'))
    const popupContainer = appendMdxTransientPopup()
    await waitFor(() => expect(popupContainer.isConnected).toBe(false))
    expect(writeBinaryFile).toHaveBeenCalledWith('/vault/note/assets/note_12345678/1234567890ab-dragged-image.webp', expect.any(Uint8Array))
    expect(writeBinaryFile).toHaveBeenCalledWith('/vault/note/assets/note_12345678/1234567890ab-dragged-image_thumb.webp', expect.any(Uint8Array))
  })

  it('saves dropped image data urls instead of inserting them as text', async () => {
    const onChange = vi.fn()
    const { canvasSizes, writeBinaryFile } = installMarkdownImageAssetMocks({
      naturalWidth: 1400,
      naturalHeight: 1000,
      randomUUID: 'abcdef12-3456-7890-abcd-ef1234567890',
    })
    const { container } = render(
      <MarkdownBodyEditor value="Existing" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />,
    )
    const editor = container.querySelector('.markdown-body-editor') as HTMLElement
    const imageDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBwgHBgkIBwgKCg=='
    const dataTransfer = {
      types: ['text/uri-list', 'text/plain'],
      files: [],
      dropEffect: 'none',
      getData: vi.fn((format: string) => format === 'text/uri-list' || format === 'text/plain' ? imageDataUrl : ''),
    }

    fireEvent.dragOver(editor, { dataTransfer })
    expect(dataTransfer.dropEffect).toBe('copy')
    fireEvent.drop(editor, { dataTransfer })

    await waitFor(() => expectMarkdownChange(onChange, 'Existing\n\n\n[![dropped-image](abcdef123456-dropped-image_thumb.webp)](abcdef123456-dropped-image.webp)\n\n'))
    expect(onChange.mock.calls.some((call) => String(call[0]).includes('data:image/jpeg'))).toBe(false)
    expect(canvasSizes).toEqual(expect.arrayContaining([{ width: 700, height: 500 }, { width: 360, height: 257 }]))
    expect(writeBinaryFile).toHaveBeenCalledWith('/vault/note/assets/note_12345678/abcdef123456-dropped-image.webp', expect.any(Uint8Array))
    expect(writeBinaryFile).toHaveBeenCalledWith('/vault/note/assets/note_12345678/abcdef123456-dropped-image_thumb.webp', expect.any(Uint8Array))
  })

  it('deletes remote images from the hover action without deleting untrusted files', async () => {
    const onChange = vi.fn()
    const deleteFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { deleteFile },
    })
    const { container } = renderRemoteImageEditor(onChange)

    expect(await openFirstImageDeleteConfirmation(container)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete image' }))

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]?.[0]).toContain('Before')
    expect(onChange.mock.calls[0]?.[0]).toContain('After')
    expect(onChange.mock.calls[0]?.[0]).not.toContain('https://example.com/image.png')
    expect(deleteFile).not.toHaveBeenCalled()
  })

  it('removing a vault image deletes no file before the note saves; it only requests the cleanup (READ-2)', async () => {
    const onChange = vi.fn()
    const deleteFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { deleteFile, readBinaryFile: vi.fn(async () => [1, 2, 3]) },
    })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:poutine-image')
    const { container } = renderRemoteImageEditor(onChange, 'Before\n\n![Shot](abc123-shot_thumb.webp)\n\nAfter')

    expect(await openFirstImageDeleteConfirmation(container)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete image' }))

    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    expect(onChange.mock.calls[0]?.[0]).not.toContain('abc123-shot_thumb.webp')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(deleteFile).not.toHaveBeenCalled()
    expect(hasPendingNoteAssetCleanup('/vault', 'note_12345678')).toBe(true)
    forgetNoteAssetCleanup('/vault', 'note_12345678')
  })

  it('does not restore a deleted image from a stale external value', async () => {
    const onChange = vi.fn()
    const original = 'Before\n\n![](https://example.com/image.png)\n\nAfter'
    const { container, rerender } = renderRemoteImageEditor(onChange, original)

    await openFirstImageDeleteConfirmation(container)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete image' }))

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]?.[0]).not.toContain('https://example.com/image.png')

    rerender(
      <MarkdownBodyEditor
        value={original}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    expect(screen.getByTestId('editor-text')).not.toHaveTextContent('https://example.com/image.png')
    expect(container.querySelector('img')).toBeNull()
  })

  it('does not delete images when delete confirmation is canceled', async () => {
    const onChange = vi.fn()
    const { container } = renderRemoteImageEditor(onChange)

    expect(await openFirstImageDeleteConfirmation(container)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog', { name: 'Delete image' })).not.toBeInTheDocument()
  })

  it('shows image delete confirmation when the delete icon svg receives the pointer event', async () => {
    const onChange = vi.fn()
    const { container } = renderRemoteImageEditor(onChange)

    fireEvent.mouseOver(container.querySelector('img') as HTMLImageElement)
    const deleteButton = await screen.findByRole('button', { name: 'Delete image' })
    const iconTarget = deleteButton.querySelector('svg')
    expect(iconTarget).not.toBeNull()
    fireEvent.pointerDown(iconTarget as SVGSVGElement, { button: 0, pointerType: 'mouse' })

    expect(await screen.findByRole('alertdialog', { name: 'Delete image' })).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps image hover actions reachable while crossing the hover gap', async () => {
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor
        value="Before\n\n![](https://example.com/image.png)\n\nAfter"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    fireEvent.mouseOver(container.querySelector('img') as HTMLImageElement)
    const editButton = await screen.findByRole('button', { name: 'Edit image' })
    vi.useFakeTimers()
    fireEvent.mouseOver(screen.getByTestId('editor-text'))
    act(() => vi.advanceTimersByTime(200))
    expect(screen.getByRole('button', { name: 'Delete image' })).toBeInTheDocument()

    fireEvent.mouseEnter(editButton)
    act(() => vi.advanceTimersByTime(400))

    expect(screen.getByRole('button', { name: 'Edit image' })).toBeInTheDocument()
    vi.useRealTimers()
  })

  it('keeps the image action layer stable across repeated image hover events', async () => {
    const { container } = render(
      <MarkdownBodyEditor
        value="Before\n\n![](https://example.com/image.png)\n\nAfter"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )
    const image = container.querySelector('img') as HTMLImageElement

    fireEvent.mouseOver(image)
    const firstLayer = (await screen.findByRole('button', { name: 'Edit image' })).closest('.markdown-image-actions')
    fireEvent.mouseOver(image)
    fireEvent.mouseOver(image)

    expect(screen.getByRole('button', { name: 'Edit image' }).closest('.markdown-image-actions')).toBe(firstLayer)
  })

  it('supports image hover actions through real pointer clicks', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor
        value="Before\n\n![](https://example.com/image.png)\n\nAfter"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )
    const image = container.querySelector('img') as HTMLImageElement

    await user.hover(image)
    await user.click(await screen.findByRole('button', { name: 'Expand image' }))
    expect(await screen.findByRole('dialog', { name: 'Image preview' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete image' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit image' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Expand image' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Unexpand image' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close image' }))

    await user.hover(image)
    await user.click(await screen.findByRole('button', { name: 'Edit image' }))
    expect(await screen.findByRole('dialog', { name: 'Edit image' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await user.hover(image)
    await user.click(await screen.findByRole('button', { name: 'Delete image' }))
    expect(await screen.findByRole('alertdialog', { name: 'Delete image' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirm delete image' }))
    expect(onChange.mock.calls.some((call) => String(call[0]).includes('https://example.com/image.png'))).toBe(false)
  })

  it('edits rendered image sources through the app image popover', async () => {
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor
        value="Before\n\n![](old_thumb.webp)\n\nAfter"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    await changeFirstImageUrlDraft(container, 'https://example.com/image.png')
    await screen.findByDisplayValue('https://example.com/image.png')
    fireEvent.click(screen.getByRole('button', { name: 'Save image' }))

    await waitFor(() => expectMarkdownChange(onChange, 'Before\\n\\n![](https://example.com/image.png)\\n\\nAfter'))
  })

  it('commits an image edit from the save button pointerdown before popovers can close', async () => {
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor
        value="Before\n\n![](old_thumb.webp)\n\nAfter"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    await saveFirstImageUrl(container, 'https://example.com/image.png', 'pointerdown')

    await waitFor(() => expectMarkdownChange(onChange, 'Before\\n\\n![](https://example.com/image.png)\\n\\nAfter'))
  })

  it('does not dismiss the image edit popover when save pointerdown targets the icon', async () => {
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor
        value="Before\n\n![](old_thumb.webp)\n\nAfter"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    await saveFirstImageUrl(container, 'https://example.com/image.png', 'icon-pointerdown')

    await waitFor(() => expectMarkdownChange(onChange, 'Before\\n\\n![](https://example.com/image.png)\\n\\nAfter'))
  })

  it('does not apply an empty external markdown value while an image edit popover is active', async () => {
    const onChange = vi.fn()
    const markdown = 'Before\n\n![](https://example.com/image.png)\n\nAfter'
    const { container, rerender } = render(
      <MarkdownBodyEditor
        value={markdown}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    fireEvent.mouseOver(container.querySelector('img') as HTMLImageElement)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit image' }))
    expect(await screen.findByLabelText('Image URL')).toHaveFocus()

    rerender(
      <MarkdownBodyEditor
        value=""
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    await waitFor(() => expectMarkdownChange(onChange, markdown))
    expect(screen.getByTestId('editor-text')).toHaveTextContent('https://example.com/image.png')
  })

  it('does not revert an edited image URL when the editor reports the previous markdown', async () => {
    const onChange = vi.fn()
    const original = 'Before\n\n![](old_thumb.webp)\n\nAfter'
    const edited = 'Before\n\n![](https://example.com/missing-image.png)\n\nAfter'
    const { container } = renderRemoteImageEditor(onChange, original)

    await saveFirstImageUrl(container, 'https://example.com/missing-image.png')

    expectMarkdownChange(onChange, edited)
    mockEditorState.lastEditorProps?.onChange?.(original, false)
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 350))
    })

    expectNoMarkdownValue(onChange, original)
    expect(onChange).toHaveBeenLastCalledWith(edited, expect.objectContaining({
      hash: markdownContentHash(edited),
      revision: 1,
    }))
    expect(screen.getByTestId('editor-text')).toHaveTextContent('https://example.com/missing-image.png')
  })

  it('does not revert an edited image URL when a stale parent value arrives after save', async () => {
    const onChange = vi.fn()
    const original = 'Before\n\n![](old_thumb.webp)\n\nAfter'
    const staleParent = 'Before\n\n\n\n![](old_thumb.webp)\n\nAfter'
    const edited = 'Before\n\n![](https://example.com/missing-image.png)\n\nAfter'
    const { container, rerender } = renderRemoteImageEditor(onChange, original)

    await saveFirstImageUrl(container, 'https://example.com/missing-image.png')

    expectMarkdownChange(onChange, edited)
    onChange.mockClear()

    rerender(
      <MarkdownBodyEditor
        value={staleParent}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    await waitFor(() => expectMarkdownChange(onChange, edited))
    expect(mockEditorState.setMarkdownCalls).not.toContain(original)
    expect(screen.getByTestId('editor-text')).toHaveTextContent('https://example.com/missing-image.png')
  })

  it('saves the edited image URL even after the editor reports a fallback image source', async () => {
    const onChange = vi.fn()
    const original = 'Before\n\n![](https://example.com/old-image.png)\n\nAfter'
    const fallback = 'Before\n\n![](data:image/svg+xml,%3Csvg%3E%3C/svg%3E)\n\nAfter'
    const edited = 'Before\n\n![](https://example.com/missing-image.png)\n\nAfter'
    const { container } = renderRemoteImageEditor(onChange, original)

    await openFirstImageEditPopover(container)
    mockEditorState.lastEditorProps?.onChange?.(fallback, false)
    fireEvent.change(await screen.findByLabelText('Image URL'), { target: { value: 'https://example.com/missing-image.png' } })
    saveOpenImageUrlDraft()

    expectMarkdownChange(onChange, edited)
    expect(screen.queryByText('Unable to update this image.')).not.toBeInTheDocument()
  })

  it('keeps a saved image URL across a remount while the parent holds it as the draft', async () => {
    const onChange = vi.fn()
    const original = 'Before\n\n![](https://example.com/old-image.png)\n\nAfter'
    const edited = 'Before\n\n![](https://example.com/missing-image.png)\n\nAfter'
    const { container, unmount } = render(
      <MarkdownBodyEditor
        value={original}
        vaultPath="/vault"
        noteId="note_image_remount"
        onChange={onChange}
      />,
    )

    fireEvent.mouseOver(container.querySelector('img') as HTMLImageElement)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit image' }))
    fireEvent.change(await screen.findByLabelText('Image URL'), { target: { value: 'https://example.com/missing-image.png' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save image' }))
    expectMarkdownChange(onChange, edited)

    unmount()
    // The parent's value is the draft the editor committed: the draft store owns unsaved edits.
    render(
      <MarkdownBodyEditor
        value={edited}
        vaultPath="/vault"
        noteId="note_image_remount"
        onChange={onChange}
      />,
    )

    expect(screen.getByTestId('editor-text')).toHaveTextContent('https://example.com/missing-image.png')
    expect(screen.getByTestId('editor-text')).not.toHaveTextContent('https://example.com/old-image.png')
  })

  it('shows the newer file body after a remount and never re-emits the body it showed before', async () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const { unmount } = render(
      <MarkdownBodyEditor value="- [ ] Ship it" vaultPath="/vault" noteId="note_remount_stale" onChange={onChange} />,
    )
    act(() => {
      mockEditorState.lastEditorProps?.onChange?.('- [ ] Ship it today', false)
      vi.advanceTimersByTime(300)
    })
    expectMarkdownChange(onChange, '- [ ] Ship it today')
    unmount()
    onChange.mockClear()

    // Saved, then changed while the panel was unmounted (sync, another window, the checkbox
    // projection): a fresh panel hands the file body over at revision 0.
    render(
      <MarkdownBodyEditor value="- [x] Ship it today" valueRevision={0} vaultPath="/vault" noteId="note_remount_stale" onChange={onChange} />,
    )
    await act(async () => {
      vi.advanceTimersByTime(1_000)
      await Promise.resolve()
    })

    expect(screen.getByTestId('editor-text').textContent).toBe('- [x] Ship it today')
    expectNoMarkdownValue(onChange, '- [ ] Ship it today')
  })

  it('uses the markdown URL when editing a broken image rendered with a fallback source', async () => {
    const brokenUrl = 'https://example.com/missing-image.png'
    const fallbackSvg = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg"%3E%3C/svg%3E'
    const { container } = render(
      <MarkdownBodyEditor
        value={`Before\n\n![](${brokenUrl})\n\nAfter`}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )
    const image = container.querySelector('img') as HTMLImageElement
    image.setAttribute('src', fallbackSvg)

    fireEvent.mouseOver(image)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit image' }))

    expect(await screen.findByLabelText('Image URL')).toHaveValue(brokenUrl)
  })

  it('uses current markdown when a rendered image keeps a stale src after URL edit', async () => {
    const onChange = vi.fn()
    const originalUrl = 'https://example.com/old-image.png'
    const editedUrl = 'https://example.com/new-image.png'
    const { container } = renderRemoteImageEditor(onChange, `Before\n\n![](${originalUrl})\n\nAfter`)

    await saveFirstImageUrl(container, editedUrl)
    expectMarkdownChange(onChange, `Before\n\n![](${editedUrl})\n\nAfter`)

    const renderedRoot = container.querySelector('.mdxeditor-root-contenteditable') as HTMLElement
    renderedRoot.className = 'stale-render-root'
    const image = container.querySelector('img') as HTMLImageElement
    image.setAttribute('src', originalUrl)

    fireEvent.mouseOver(image)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit image' }))

    expect(await screen.findByLabelText('Image URL')).toHaveValue(editedUrl)
  })

  it('does not reset edited image URL draft when the edit popover is hovered before save', async () => {
    const onChange = vi.fn()
    const originalUrl = 'https://example.com/old-image.png'
    const editedUrl = 'https://example.com/not-found-image.png'
    const { container } = renderRemoteImageEditor(onChange, `Before\n\n![](${originalUrl})\n\nAfter`)

    await changeFirstImageUrlDraft(container, editedUrl)
    fireEvent.mouseEnter(screen.getByRole('dialog', { name: 'Edit image' }))
    expect(screen.getByLabelText('Image URL')).toHaveValue(editedUrl)
    saveOpenImageUrlDraft()

    expectMarkdownChange(onChange, `Before\n\n![](${editedUrl})\n\nAfter`)
  })

  it('hides the image edit popover when tapping normal editor content', async () => {
    const { container } = render(
      <MarkdownBodyEditor
        value="Before\n\n![](old_thumb.webp)\n\nAfter"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.mouseOver(container.querySelector('img') as HTMLImageElement)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit image' }))
    expect(await screen.findByLabelText('Image URL')).toBeInTheDocument()

    fireEvent.pointerDown(screen.getByTestId('editor-text'))

    await waitFor(() => expect(screen.queryByLabelText('Image URL')).not.toBeInTheDocument())
  })

  it('shows the app link popover when hovering a rendered link', async () => {
    render(
      <MarkdownBodyEditor
        value="[Example](https://example.com)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.mouseOver(screen.getByRole('link', { name: 'Example' }))

    expect(await screen.findByRole('button', { name: 'Open link' })).toHaveTextContent('https://example.com')
    expect(screen.getByRole('button', { name: 'Edit link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove link' })).toBeInTheDocument()
  })

  it('opens the link edit popover from the pencil action', async () => {
    const { container } = render(
      <MarkdownBodyEditor
        value="[Example](https://example.com)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Example' }))
    const editButton = await screen.findByRole('button', { name: 'Edit link' })
    fireEvent.mouseLeave(container.querySelector('.markdown-body-editor') as HTMLElement, { relatedTarget: editButton })
    fireEvent.click(editButton)

    expect(await screen.findByRole('dialog', { name: 'Edit link' })).toBeInTheDocument()
    expect(screen.getByLabelText('URL')).toHaveValue('https://example.com')
    expect(screen.getByLabelText('Text')).toHaveValue('Example')
  })

  it('keeps the link edit popover open when a pending hover close timer fires', async () => {
    const { container } = render(
      <MarkdownBodyEditor
        value="[Example](https://example.com)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.mouseOver(screen.getByRole('link', { name: 'Example' }))
    const editButton = await screen.findByRole('button', { name: 'Edit link' })
    vi.useFakeTimers()
    try {
      fireEvent.mouseLeave(container.querySelector('.markdown-body-editor') as HTMLElement, { relatedTarget: document.body })
      fireEvent.pointerDown(editButton, { button: 0, pointerType: 'mouse' })
      act(() => vi.advanceTimersByTime(400))

      expect(screen.getByRole('dialog', { name: 'Edit link' })).toBeInTheDocument()
      expect(screen.getByLabelText('URL')).toHaveValue('https://example.com')
      expect(screen.getByLabelText('Text')).toHaveValue('Example')
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the link edit popover when the pencil icon svg receives the pointer event', async () => {
    render(
      <MarkdownBodyEditor
        value="[Example](https://example.com)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.mouseOver(screen.getByRole('link', { name: 'Example' }))
    const editButton = await screen.findByRole('button', { name: 'Edit link' })
    const iconTarget = editButton.querySelector('svg')
    expect(iconTarget).not.toBeNull()
    fireEvent.pointerDown(iconTarget as SVGSVGElement, { button: 0, pointerType: 'mouse' })

    expect(await screen.findByRole('dialog', { name: 'Edit link' })).toBeInTheDocument()
    expect(screen.getByLabelText('URL')).toHaveValue('https://example.com')
  })

  it('saves link URL and text edits from the app link popover', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor
        value="Before [Example](https://example.com) after"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Example' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit link' }))
    fireEvent.change(await screen.findByLabelText('URL'), { target: { value: 'https://openai.com' } })
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'OpenModel' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }))

    expectMarkdownChange(onChange, 'Before [OpenModel](https://openai.com) after')
    expect(screen.queryByRole('dialog', { name: 'Edit link' })).not.toBeInTheDocument()
  })

  it('does not reset edited link drafts when the edit popover receives pointer events', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor
        value="Before [Example](https://example.com) after"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Example' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit link' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit link' })
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://openai.com' } })
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'OpenModel' } })
    fireEvent.mouseEnter(dialog)
    fireEvent.pointerDown(dialog)
    fireEvent.mouseDown(dialog)

    expect(screen.getByLabelText('URL')).toHaveValue('https://openai.com')
    expect(screen.getByLabelText('Text')).toHaveValue('OpenModel')
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }))
    expectMarkdownChange(onChange, 'Before [OpenModel](https://openai.com) after')
  })

  it('keeps the link popover reachable while crossing the hover gap', async () => {
    const { container } = render(
      <MarkdownBodyEditor
        value="[Example](https://example.com)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.mouseOver(screen.getByRole('link', { name: 'Example' }))
    const openButton = await screen.findByRole('button', { name: 'Open link' })
    vi.useFakeTimers()
    fireEvent.mouseLeave(container.querySelector('.markdown-body-editor') as HTMLElement, { relatedTarget: document.body })
    act(() => vi.advanceTimersByTime(200))
    expect(screen.getByRole('button', { name: 'Edit link' })).toBeInTheDocument()

    fireEvent.mouseEnter(openButton)
    act(() => vi.advanceTimersByTime(400))

    expect(screen.getByRole('button', { name: 'Edit link' })).toBeInTheDocument()
    vi.useRealTimers()
  })

  it('hides the link popover after leaving the editor and popover', async () => {
    const { container } = render(
      <MarkdownBodyEditor
        value="[Example](https://example.com)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.mouseOver(screen.getByRole('link', { name: 'Example' }))
    expect(await screen.findByRole('button', { name: 'Open link' })).toBeInTheDocument()
    vi.useFakeTimers()
    fireEvent.mouseLeave(container.querySelector('.markdown-body-editor') as HTMLElement, { relatedTarget: document.body })
    act(() => vi.advanceTimersByTime(400))

    expect(screen.queryByRole('button', { name: 'Open link' })).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it('hides the app link popover when tapping normal editor content', async () => {
    render(
      <MarkdownBodyEditor
        value="Body text\n\n[Example](https://example.com)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Example' }))
    expect(await screen.findByRole('button', { name: 'Open link' })).toBeInTheDocument()

    fireEvent.pointerDown(screen.getByTestId('editor-text'))

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open link' })).not.toBeInTheDocument())
  })

  it('shows the app link popover when clicking a rendered object link', async () => {
    const onOpenObjectReference = vi.fn()
    render(
      <MarkdownBodyEditor
        value="[Review launch plan](poutine://object/task_abc123xy)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
        onOpenObjectReference={onOpenObjectReference}
      />,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Review launch plan' }))

    const openButton = await screen.findByRole('button', { name: 'Open link' })
    expect(openButton).toHaveTextContent('Review launch plan')
    expect(openButton.textContent ?? '').not.toContain('poutine://')
    expect(onOpenObjectReference).not.toHaveBeenCalled()

    fireEvent.click(openButton)
    expect(onOpenObjectReference).toHaveBeenCalledWith('task_abc123xy', 'new-group')
  })

  it('opens the later object link when two links share a label and the href was sanitized', async () => {
    const onOpenObjectReference = vi.fn()
    render(
      <MarkdownBodyEditor
        value="[Same](poutine://object/task_abc123xy) and [Same](poutine://object/task_def45678)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
        onOpenObjectReference={onOpenObjectReference}
      />,
    )

    const links = screen.getAllByRole('link', { name: 'Same' })
    expect(links).toHaveLength(2)
    for (const link of links) {
      link.setAttribute('href', 'about:blank')
      link.removeAttribute('data-object-id')
    }
    fireEvent.click(at(links, 1))

    const openButton = await screen.findByRole('button', { name: 'Open link' })
    expect(openButton).toHaveTextContent('Same')
    expect(openButton.textContent ?? '').not.toContain('poutine://')
    // Cmd-click opens in the same group (the open click mapping).
    fireEvent.click(openButton, { metaKey: true })
    expect(onOpenObjectReference).toHaveBeenCalledWith('task_def45678', 'same-group-background')
  })

  it('recovers rendered object link urls when the editor sanitizes href to about blank', async () => {
    const onOpenObjectReference = vi.fn()
    render(
      <MarkdownBodyEditor
        value="[Steam shirts](poutine://object/task_abc123xy)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
        onOpenObjectReference={onOpenObjectReference}
      />,
    )

    const link = screen.getByRole('link', { name: 'Steam shirts' })
    link.setAttribute('href', 'about:blank')
    fireEvent.click(link)

    const openButton = await screen.findByRole('button', { name: 'Open link' })
    expect(openButton).toHaveTextContent('Steam shirts')
    expect(openButton.textContent ?? '').not.toContain('poutine://')
    // Opt-click replaces the current tab (the open click mapping).
    fireEvent.click(openButton, { altKey: true })
    expect(onOpenObjectReference).toHaveBeenCalledWith('task_abc123xy', 'replace-current')
  })

  it('unlinks the hovered link by position and keeps its text when two labels match', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor
        value="[Same](poutine://object/task_abc123xy) and [Same](poutine://object/task_def45678)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    const links = screen.getAllByRole('link', { name: 'Same' })
    fireEvent.click(at(links, 1))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove link' }))

    expectMarkdownChange(onChange, '[Same](poutine://object/task_abc123xy) and Same')
  })

  it('keeps a bracketed label when the rendered text was cleared', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor
        value={'Before [Plan \\[v2\\]](poutine://object/task_abc123xy) after'}
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    const link = screen.getByRole('link', { name: 'Plan [v2]' })
    link.textContent = ''
    fireEvent.click(link)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove link' }))

    expectMarkdownChange(onChange, 'Before Plan [v2] after')
  })

  it('unlinks the later copy when two links share a url', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor
        value="[One](https://example.com/a) and [Two](https://example.com/a)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Two' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove link' }))

    expectMarkdownChange(onChange, '[One](https://example.com/a) and Two')
  })

  it('shows the live object title in the link popover instead of a stale label or the poutine address', async () => {
    render(
      <MarkdownBodyEditor
        value="[Old name](poutine://object/task_abc123xy)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
        objectReferenceLabel={(id) => id === 'task_abc123xy' ? 'Live plan' : id}
      />,
    )

    fireEvent.mouseOver(screen.getByRole('link', { name: 'Old name' }))

    const openButton = await screen.findByRole('button', { name: 'Open link' })
    expect(openButton).toHaveTextContent('Live plan')
    expect(openButton.textContent ?? '').not.toContain('poutine://')
  })

  it('saves object link edits when the rendered href was sanitized to about blank', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor
        value="Before [Steam shirts](poutine://object/task_abc123xy) after"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    const link = screen.getByRole('link', { name: 'Steam shirts' })
    link.setAttribute('href', 'about:blank')
    fireEvent.click(link)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit link' }))
    fireEvent.change(await screen.findByLabelText('Text'), { target: { value: 'Steam shirt task' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }))

    expectMarkdownChange(onChange, 'Before [Steam shirt task](poutine://object/task_abc123xy) after')
  })

  it('uses only the app edit popover for rendered object links', async () => {
    render(
      <MarkdownBodyEditor
        value="[Steam shirtss](poutine://object/task_sample5678)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Steam shirtss' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit link' }))

    expect(await screen.findByRole('dialog', { name: 'Edit link' })).toBeInTheDocument()
    expect(screen.getByLabelText('URL')).toHaveValue('poutine://object/task_sample5678')
    expect(screen.getByLabelText('Text')).toHaveValue('Steam shirtss')
    expect(screen.queryByText('Link title')).not.toBeInTheDocument()
  })

  it('removes rendered links through the app link popover', async () => {
    const onChange = vi.fn()
    render(
      <MarkdownBodyEditor
        value="Before [Example](https://example.com) after"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={onChange}
      />,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Example' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove link' }))

    expectMarkdownChange(onChange, 'Before Example after')
  })

  it('removes empty heading self-links from the rendered markdown preview', async () => {
    render(
      <MarkdownBodyEditor
        value="# Launch Plan"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(document.querySelector('.markdown-body-content h1 > a[href^="#"]')).toBeNull()
    })
    expect(screen.getByRole('heading', { name: 'Launch Plan' })).toBeInTheDocument()
  })

  it('removes empty heading self-links from the live editor surface', async () => {
    render(
      <MarkdownBodyEditor
        value="# Live Heading"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(document.querySelector('.mdxeditor-root-contenteditable h1 > a[href]')).toBeNull()
    })
    expect(screen.getByRole('heading', { name: 'Live Heading' })).toBeInTheDocument()
  })

  it('removes dash heading self-links from the live editor surface', async () => {
    render(
      <MarkdownBodyEditor
        value="# Dash Heading"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )
    const heading = await screen.findByRole('heading', { name: 'Dash Heading' })
    act(() => {
      const anchor = document.createElement('a')
      anchor.href = '#dash-heading'
      anchor.textContent = '-'
      heading.prepend(anchor)
      mockEditorState.lastEditorProps?.onChange?.('# Dash Heading', false)
    })

    await waitFor(() => {
      expect(document.querySelector('.mdxeditor-root-contenteditable h1 > a[href]')).toBeNull()
    })
    expect(screen.getByRole('heading', { name: 'Dash Heading' })).toBeInTheDocument()
  })

  it('offers chat with selected note text', async () => {
    const onChatSelection = vi.fn()
    const { container } = render(
      <MarkdownBodyEditor
        value="Selected note text"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
        onChatSelection={onChatSelection}
      />,
    )
    const rect = mockSelectedMarkdownText('Selected note text')

    fireEvent.mouseUp(container.querySelector('.markdown-body-editor') as HTMLElement)
    fireEvent.click(await screen.findByRole('button', { name: /chat with selected note text/i }))

    expect(onChatSelection).toHaveBeenCalledWith('Selected note text', rect)
  })

  it('offers Make card on a selection even when chat is not wired', async () => {
    const openDraft = vi.fn()
    const unregister = registerCardReviewActions({
      undoGrade: async () => null,
      suspend: async () => null,
      buryUntilTomorrow: async () => null,
      openDraft,
      readCard: async () => null,
    })
    const { container } = render(
      <MarkdownBodyEditor
        value="Selected note text"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )
    mockSelectedMarkdownText('Selected note text')
    fireEvent.mouseUp(container.querySelector('.markdown-body-editor') as HTMLElement)
    fireEvent.click(await screen.findByRole('button', { name: 'Make card' }))
    expect(openDraft).toHaveBeenCalledWith({
      front: 'Selected note text',
      sourceId: 'note_12345678',
      sourceAnchor: 'Selected note text',
    }, 'new-group')
    unregister()
  })

  it('opens the object chat menu with New chat for selected note text even with no saved chats', async () => {
    const openChatWithObjectContext = vi.fn()
    render(<SelectionChatHarness openChatWithObjectContext={openChatWithObjectContext} />)
    mockSelectedMarkdownText('Selected note text')

    fireEvent.mouseUp(screen.getByTestId('editor-text').closest('.markdown-body-editor') as HTMLElement)
    fireEvent.click(await screen.findByRole('button', { name: /chat with selected note text/i }))

    expect(await screen.findByRole('menuitem', { name: 'New chat' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'No recent chats' })).toBeDisabled())

    fireEvent.click(screen.getByRole('menuitem', { name: 'New chat' }))
    expect(openChatWithObjectContext).toHaveBeenCalledWith('note', 'note_12345678', undefined, 'Selected note text')
  })

  it('adds recent chats to the selection chat menu when they load', async () => {
    const openChatWithObjectContext = vi.fn()
    let resolveChats: (value: Array<{ remoteId: string; title: string }>) => void = () => undefined
    chatVaultMocks.recentChats.mockReturnValue(new Promise<Array<{ remoteId: string; title: string }>>((resolve) => { resolveChats = resolve }))
    render(<SelectionChatHarness openChatWithObjectContext={openChatWithObjectContext} />)
    mockSelectedMarkdownText('Selected note text')

    fireEvent.mouseUp(screen.getByTestId('editor-text').closest('.markdown-body-editor') as HTMLElement)
    fireEvent.click(await screen.findByRole('button', { name: /chat with selected note text/i }))

    expect(await screen.findByRole('menuitem', { name: 'New chat' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Loading chats…' })).toBeDisabled()
    await act(async () => {
      resolveChats([{ remoteId: 'chat_existing', title: 'Existing chat' }])
    })
    const existingChat = await screen.findByRole('menuitem', { name: 'Existing chat' })

    fireEvent.click(existingChat)
    expect(openChatWithObjectContext).toHaveBeenCalledWith('note', 'note_12345678', 'chat_existing', 'Selected note text')
  })

  it('loads saved note image previews through the binary vault bridge', async () => {
    const readBinaryFile = vi.fn(async () => [1, 2, 3])
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readBinaryFile },
    })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:poutine-image')

    render(
      <MarkdownBodyEditor
        value="![Screenshot](image_thumb.webp)"
        vaultPath="/vault"
        noteId="note_12345678"
        onChange={vi.fn()}
      />,
    )

    const previewUrl = await mockEditorState.imagePluginOptions?.imagePreviewHandler?.('image_thumb.webp')

    expect(readBinaryFile).toHaveBeenCalledWith('/vault/note/assets/note_12345678/image_thumb.webp')
    expect(previewUrl).toBe('blob:poutine-image')
  })

  it('copies in an image pasted from another note when this note\'s folder does not have it', async () => {
    let adopted = false
    const readBinaryFile = vi.fn(async (path: string) => {
      if (!adopted) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
      return [7]
    })
    Object.defineProperty(window, 'poutine', { configurable: true, value: { readBinaryFile } })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pasted')
    const adoptMissingImage = vi.fn(async () => {
      adopted = true
      return true
    })

    render(
      <MarkdownBodyEditor
        value="![Pasted](pasted_thumb.webp)"
        vaultPath="/vault"
        noteId="note_12345678"
        adoptMissingImage={adoptMissingImage}
        onChange={vi.fn()}
      />,
    )

    const previewUrl = await mockEditorState.imagePluginOptions?.imagePreviewHandler?.('pasted_thumb.webp')
    expect(adoptMissingImage).toHaveBeenCalledWith('pasted_thumb.webp')
    expect(readBinaryFile).toHaveBeenLastCalledWith('/vault/note/assets/note_12345678/pasted_thumb.webp')
    expect(previewUrl).toBe('blob:pasted')
  })

  it('does not resolve note-scoped markdown image paths', async () => {
    const readBinaryFile = vi.fn(async () => [1, 2, 3])
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readBinaryFile },
    })

    render(
      <MarkdownBodyEditor
        value="![Screenshot](assets/note_other/image_thumb.webp)"
        vaultPath="/vault"
        noteId="note_current"
        onChange={vi.fn()}
      />,
    )

    const previewUrl = await mockEditorState.imagePluginOptions?.imagePreviewHandler?.('assets/note_other/image_thumb.webp')

    expect(readBinaryFile).not.toHaveBeenCalled()
    expect(previewUrl).toBe('assets/note_other/image_thumb.webp')
  })
})
