import { useCaptureFlow } from './useCaptureFlow'
import { capturedPageFile, captureThen } from '../app/captureFlow'
import { safeExternalUrl } from '../domain/safeExternalUrl'
import { Suspense, createContext, useCallback, useContext, useId, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from 'react'
import {
  MDXEditor,
  defaultSvgIcons,
  type IconKey,
  type MDXEditorMethods,
  type ViewMode,
  codeBlockPlugin,
  diffSourcePlugin,
  headingsPlugin,
  imagePlugin,
  linkPlugin,
  listsPlugin,
  markdownShortcutPlugin,
  quotePlugin,
  realmPlugin,
  rootEditor$,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
  activeEditor$,
  currentBlockType$,
  currentListType$,
  convertSelectionToNode$,
  applyFormat$,
  applyListType$,
  insertCodeBlock$,
  insertTable$,
  insertThematicBreak$,
  useCellValue,
  usePublisher,
  viewMode$,
} from '@mdxeditor/editor'
import { $createHeadingNode, $createQuoteNode } from '@lexical/rich-text'
import { installNoteUndoHistory } from './markdownUndoHistory'
import { $createParagraphNode, $createRangeSelection, $getNearestNodeFromDOMNode, $getRoot, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, $setSelection, type BaseSelection, CLEAR_HISTORY_COMMAND, COMMAND_PRIORITY_CRITICAL, INDENT_CONTENT_COMMAND, OUTDENT_CONTENT_COMMAND, REDO_COMMAND, UNDO_COMMAND, type EditorState, type LexicalEditor, type LexicalNode } from 'lexical'
import { $isLinkNode } from '@lexical/link'
import { $isListItemNode, $isListNode } from '@lexical/list'
import { addedCheckboxTaskId, deletedLinkedCheckboxTasks, noteCheckboxItemAt, unlinkNoteCheckboxTask } from '../domain/noteCheckboxTasks'
import { publishLinkedCheckboxLineRemoved, reportUiPromiseFailure } from '../app/appNoticeStore'
import {
  Bold,
  Code2,
  Check,
  ChevronDown,
  Copy,
  Camera,
  FileText,
  GitCompare,
  FolderOpen,
  ImageDown,
  ImagePlus,
  Italic,
  Link,
  Link2Off,
  List,
  ListChecks,
  ListOrdered,
  Redo2,
  Table2,
  Underline,
  Undo2,
  X,
} from 'lucide-react'
import { EditActionIcon } from './ActionIcons'
import { useDeviceClass } from '../app/deviceClassContext'
import { openModeForClick, type OpenClickEvent } from '../app/openModeForClick'
import type { WorkspaceOpenMode } from '../app/types'
import { renameTargetProps } from '../app/renameFlow'
import { isDesktopDeviceClass, type DeviceClass } from '../app/deviceClass'
import type { LinkedTaskLineView } from '../domain/noteTaskRow'
import { checklistItemTaskId, isObjectLinkAnchorHref, objectHrefForAnchor, objectLinkContentRoot, paintLinkedTaskRows, paintNoteBacklinkLine, stampMarkdownObjectIdentities, taskRowToggleTarget } from './markdownObjectIdentity'
import { escapeRegExp } from '../domain/regExpEscape'
import { describeElement, recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { markdownCommitDelayMs } from '../domain/largeNoteBudget'
import {
  hasObjectReferenceDragData,
  markdownForDroppedObject,
  markdownLinkSpans,
  type MarkdownLinkSpan,
  objectLinkFromPastedText,
  objectLinkPreviewLabel,
  objectReferenceIdFromUrl,
  objectReferenceMarkdown,
  objectReferencePayloadFromDrag,
} from '../domain/objectReferenceLinks'
import { noteCheckboxSubItems } from '../domain/noteCheckboxTasks'
import { promoteWithSubItemsLabel } from '../domain/noteFeatureCopy'
import { registerNoteFindController } from '../app/noteFind'
import { createNoteFindController } from './noteFindController'
import { markdownContentHash } from '../domain/markdownRevision'
import { poutineViewCodeBlockDescriptor } from './poutineViewCodeBlockDescriptor'
import { markdownFidelityPlugin, plainTextCodeBlockDescriptor } from './markdownFidelityPlugin'
import type { ObjectReferenceOption } from './ObjectReferenceDisplay'
import { objectReferenceSearchEmptyLabel, type ObjectReferenceSearch } from '../app/objectLinkSearch'
import { detectMarkdownStyle, type MarkdownStyle } from '../domain/markdownStructure'
import { objectLinkTriggerPattern, objectLinkTriggerQuery } from './markdownObjectLinkSearch'
import { ReferenceResultList } from './ObjectReferenceDisplay'
import { platformApi } from '../platform/platformApi'
import { requestNoteAssetCleanup } from '../app/noteAssetCleanup'
import { registerPendingEditorCommit } from '../app/pendingEditorCommits'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { AssetPreviewOverlay, MarkdownCheckboxActionLayer, MarkdownImageActionLayer, MarkdownSelectionActionLayer, type MarkdownImageActionId } from './MarkdownAssets'
import { AssetManager } from './markdownAssetManager'
import { AnchoredPopover } from './AnchoredPopover'
import { FileInput, MenuItem } from './FormAtoms'
import { ObjectKindIcon } from './ObjectKindIcon'
import { checklistInputRulePlugin } from './markdownChecklistInputRule'
import { isRemoteMarkdownImageUrl, remoteMarkdownImageUrls } from '../domain/markdownHtmlImage'
import { $remoteImageLinkUrl, $showCachedRemoteImages, safeHtmlImagePlugin } from './markdownSafeHtmlImageVisitor'
import { remoteImageFailureMessage, remoteImageUrlRejection } from '../domain/remoteImageFetch'
import { readIntakeBytes } from '../domain/fileIntake'
import { pathBaseName } from '../domain/vaultPathIdentity'
import { cacheRemoteImage, cacheRemoteImageBytes, cachedRemoteImagePath, findCachedRemoteImages, isRemoteImageCached, remoteImageCacheVersion, subscribeRemoteImageCache } from '../services/remoteImageCache'
import { TextButton } from './TextButton'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { scrollBehavior, useMotionPresenceValue } from './motionHooks'
import { TextInput } from './TextInput'
import { EditorTextBridge } from './TextareaInput'
import { ActionIconButton } from './ActionIconButton'
import { roundedRectMetrics } from './rectGeometry'
import {
  isMarkdownMenuId,
  markdownCommandById,
  markdownMenuCommandIds,
  markdownDocumentKey,
  markdownEditorToMarkdownOptionsForStyle,
  normalizeVaultMarkdown,
  noteToolbarLayout,
  parseNoteHeadings,
  removeMarkdownImageSource,
  encodeRemoteImage,
  saveCompressedNoteImage,
  toggleMarkdownCodeBlockInDocument,
  touchOnlyMarkdownCommandIds,
  type MarkdownCommand,
  type MarkdownMenuId,
  type NoteHeading,
  type MarkdownCommandId,
  isAllowedMarkdownImageUri,
  isAllowedMarkdownLinkUri,
} from './MarkdownBodyEditorModel'
import type { NoteEditorChrome as NoteEditorChromeKind, NoteEditorToolbar } from '../app/platformPolicy'
import { useNoteEditorToolbar } from '../app/noteEditorToolbar'
import { cx } from '../app/uiText'
import { NoteAttachSheet, type NoteAttachSource } from './NoteAttachSheet'
import { MarkdownCommandIcon, toolbarIconSize, toolbarIconStrokeWidth } from './markdownCommandIcons'
import { preloadableLazy } from './preloadableLazy'
import { requestAppCommand } from '../platform/appCommandRequests'
import { commitLiveTableKind, liveTableKindLabel, poutineViewKinds, registerLiveTableTarget } from '../app/noteLiveTableCommand'
import { openCardDraft } from '../app/cardReviewActions'
import { escapeKeyName, isEnterKey, isEscapeKey, noteEditorKeyAction } from '../app/keyboardMatch'
import { focusPanelHeader } from '../app/panelFocusEvents'
import { escapeHasCloser } from './modalLayer'
import { useNoteEditorLayout } from './noteEditorLayout'
import { collapsedSectionRanges, collapsedSectionStylesheet } from './noteSectionCollapse'
import { addMarkdownTableColumn, addMarkdownTableRow, markdownTableStyle, preserveMarkdownTables, removeMarkdownTableColumn, removeMarkdownTableRow } from '../domain/markdownTables'
import { cancelFrame, requestFrame } from '../platform/animationFrame'
import { errorMessageOr } from '../domain/errors.ts'
import { decodeJsonOrThrow, isOneOf, isOptional, isShape } from '../domain/jsonDecode'
import { applyComboboxFieldAttributes, useComboboxKeys } from './comboboxKeys'
import { useObjectPickerSearch } from './objectPicker'

const isMarkdownStyle = isShape<MarkdownStyle>({
  bullet: isOptional(isOneOf('-', '*', '+')),
  emphasis: isOptional(isOneOf('*', '_')),
  strong: isOptional(isOneOf('*', '_')),
  fence: isOptional(isOneOf('`', '~')),
  rule: isOptional(isOneOf('-', '*', '_')),
})

import { ActionMenu } from './ActionMenu'
import { NoteContentsButton, type NoteContents } from './NoteContentsMenu'
import { lastInputWasKey } from './inputModality'
import { nowMs } from '../domain/dateKeys'

// iPhone/iPad keyboard pill + bottom toolbar (N1): its own chunk, never loaded on the Mac.
const NoteEditorChrome = preloadableLazy('NoteEditorChrome', async () => (await import('./NoteEditorChrome')).NoteEditorChrome)

/**
 * Note-chrome inputs for the toolbar rendered inside MDXEditor's realm. Passed by
 * context (not through the memoized plugin list) so dictation state changes do
 * not rebuild the editor's plugins.
 */
type NoteChromeContextValue = {
  chrome: NoteEditorChromeKind
  toolbar?: NoteEditorToolbar
  dictation?: ReactNode
  onAttachFiles?: (files: File[], source: NoteAttachSource) => void
  /** The note's headings for the toolbar's Contents button. */
  contents?: NoteContents
}
const NoteChromeContext = createContext<NoteChromeContextValue>({ chrome: 'toolbar' })

export type MarkdownBodyEditorProps = {
  value: string
  valueRevision?: number
  valueHash?: string
  explicitReloadToken?: string
  vaultPath: string
  noteId: string
  disabled?: boolean
  ariaLabel?: string
  /** Shown in an empty, editable body (U5: empty notes had no affordance on iPhone). */
  placeholder?: string
  /** Read-model object search for `[[` and the toolbar object-link picker (src/app/objectLinkSearch.ts). */
  searchObjectReferences?: ObjectReferenceSearch
  /** Opens a linked object where the Open click chose (the open click mapping: plain = new group). */
  onOpenObjectReference?: (id: string, mode: WorkspaceOpenMode) => void
  /** Live title for an object id. The link popover uses it instead of the poutine:// address. */
  objectReferenceLabel?: (id: string) => string
  /** Optional non-image file drop handler: creates a source linked to the note and returns its link payload. */
  /** A dropped or chosen file to keep as a source. The editor never reads it: the source intake checks it first. */
  onAttachFile?: (file: File) => Promise<{ id: string; title: string } | null>
  onChatSelection?: (text: string, rect: DOMRect) => void
  /**
   * A bare image source this note's folder does not have (image markdown pasted from another
   * note): copy it in from the note it came from. Resolves true once the file is there.
   */
  adoptMissingImage?: (source: string) => Promise<boolean>
  /**
   * Promote an unlinked checklist item to a task. Receives the checkbox index
   * in document order plus the editor's flushed markdown; may resolve to a
   * rewrite the editor applies to its own latest markdown (e.g. the task link),
   * so typing during the async save is never overwritten.
   */
  onPromoteCheckbox?: (request: MarkdownCheckboxPromoteRequest) => Promise<MarkdownCheckboxPromoteRewrite | null | undefined> | void
  /** Undo of a promote dropped the new task link: delete that task (TIN9). */
  onUndoPromotedTask?: (taskId: string) => void
  /**
   * Linked tasks of the body that were deleted: their lines show a Missing state and offer
   * Promote again (TIN5).
   */
  missingTaskIds?: ReadonlySet<string>
  /**
   * Live task lines for linked checklist rows (TIN7): status, name, due date and assignee.
   * The markdown link text stays a cache; a stale cache shows the live name in the row.
   */
  linkedTaskLines?: ReadonlyMap<string, LinkedTaskLineView>
  /** The row name was edited. The task is the name's source of truth. */
  onRenameLinkedTask?: (taskId: string, name: string) => void
  /** The row's status box was clicked. */
  onToggleLinkedTask?: (taskId: string) => void
  autoFocusOnMount?: boolean
  onAutoFocusConsumed?: () => void
  onChange: (value: string, metadata: MarkdownBodyEditorChangeMetadata) => void
  /** Focus left the editor (FR75: ends the body field-undo session). */
  onBlur?: () => void
  onError?: (message: string) => void
  /** `'notes'` (iPhone/iPad, N1): Notes-style chrome — keyboard pill, bottom toolbar, Title first line, collapsible sections. */
  chrome?: NoteEditorChromeKind
  /** The body's first line is the object's title (a note): the Rename command focuses it and selects that line. */
  renameTarget?: boolean
  /** `'notes'` chrome: a compact line rendered under the first (title) line, e.g. the note's project and people. */
  titleAccessory?: ReactNode
  /** Note-body dictation in either chrome (the keyboard pill, or the end of the top toolbar); receives the insert-at-caret callback. */
  renderDictation?: (insertText: (text: string) => void) => ReactNode
  /** Filled with the editor's imperative commands for the panel's ••• menu. */
  commandsRef?: MutableRefObject<MarkdownBodyEditorCommands | null>
  /** Rich-text line to mark. The note panel omits this for plain text and source view. */
  highlightLine?: number
  /** The view mode changed (the toolbar's Source toggle, or `commandsRef.setViewMode`). */
  onViewModeChange?: (mode: ViewMode) => void
  /** The workspace panel id. Notes pass `note:…` so Find stays in this editor (NF9). */
  panelId?: string
}

/** Imperative editor commands a panel can run from its header menu (N1). */
export type MarkdownBodyEditorCommands = {
  setViewMode: (mode: ViewMode) => void
  /** Flushes pending typing, rewrites the whole markdown and commits it. */
  rewriteMarkdown: (transform: (markdown: string) => string) => void
  /** Drops typing not committed yet (the draft it belongs to is being discarded). */
  discardPendingChange: () => void
}

export type MarkdownCheckboxPromoteRequest = { checkboxIndex: number; markdown: string; withSubItems?: boolean }
export type MarkdownCheckboxPromoteRewrite = (markdown: string) => string

export type MarkdownBodyEditorChangeSource =
  | 'typing'
  | 'toolbar'
  | 'popover'
  | 'source'
  | 'drop'
  | 'programmatic'

export type MarkdownBodyEditorChangeMetadata = {
  noteId: string
  revision: number
  previousRevision: number
  hash: string
  previousHash: string
  source: MarkdownBodyEditorChangeSource
}

type ImageActionState = {
  previewSrc: string
  markdownSrc: string
  fullPath: string
  thumbPath: string
  rect: DOMRect
}

function sameImageActionTarget(left: ImageActionState | null, right: ImageActionState) {
  if (!left) return false
  return left.previewSrc === right.previewSrc
    && left.markdownSrc === right.markdownSrc
    && left.fullPath === right.fullPath
    && left.thumbPath === right.thumbPath
    && Math.round(left.rect.left) === Math.round(right.rect.left)
    && Math.round(left.rect.top) === Math.round(right.rect.top)
    && Math.round(left.rect.right) === Math.round(right.rect.right)
    && Math.round(left.rect.bottom) === Math.round(right.rect.bottom)
}

function imageActionDiagnosticDetails(action: ImageActionState | null | undefined) {
  if (!action) return null
  const details: Record<string, unknown> = {
    previewSrc: action.previewSrc.slice(0, 180),
    markdownSrc: action.markdownSrc.slice(0, 180),
    thumbPath: action.thumbPath.slice(0, 180),
    fullPath: action.fullPath.slice(0, 180),
    rect: roundedRectDiagnosticDetails(action.rect),
  }
  if ('draftSrc' in action && typeof action.draftSrc === 'string') details.draftSrc = action.draftSrc.slice(0, 180)
  if ('error' in action && typeof action.error === 'string') details.error = action.error
  return details
}

type ImageEditState = ImageActionState & {
  draftSrc: string
  error?: string
}

type LinkActionState = {
  href: string
  text: string
  rect: DOMRect
  editing: boolean
  draftHref: string
  draftText: string
  /** Start of the codec span for this anchor. -1 when the anchor is not a markdown link. */
  spanStart: number
  error?: string
  /** The address of the remote image this link stands in for (not cached yet), else ''. */
  remoteImageUrl?: string
  /** Load image is downloading it. */
  loadingImage?: boolean
}

function linkActionDiagnosticDetails(action: LinkActionState | null | undefined) {
  if (!action) return null
  return {
    href: action.href.slice(0, 180),
    text: action.text.slice(0, 180),
    editing: action.editing,
    draftHref: action.draftHref.slice(0, 180),
    draftText: action.draftText.slice(0, 180),
    hasError: Boolean(action.error),
    rect: roundedRectDiagnosticDetails(action.rect),
  }
}

function roundedRectDiagnosticDetails(rect: DOMRect) {
  return roundedRectMetrics(rect)
}

function elementRectDiagnosticDetails(element: Element | null | undefined) {
  if (!(element instanceof HTMLElement)) return null
  const rect = element.getBoundingClientRect()
  return {
    element: markdownProbeElementDetails(element),
    rect: roundedRectMetrics(rect),
  }
}

function markdownDiagnosticHash(value: string) {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) {
    hash = (Math.imul(31, hash) + value.charCodeAt(index)) | 0
  }
  return (hash >>> 0).toString(36)
}

function markdownDiagnosticSummary(value: string) {
  return {
    length: value.length,
    hash: markdownDiagnosticHash(value),
  }
}

/** Shape only: diagnostics never carry note text or image paths (V2, PV1). */
function markdownDiagnosticDetails(value: string) {
  return {
    ...markdownDiagnosticSummary(value),
    imageCount: markdownImageSources(value).length,
  }
}

type CheckboxActionState = {
  checkboxIndex: number
  /** Viewport x of the item's left edge: the layer sits just left of its checkbox. */
  left: number
  /** Viewport y of the middle of the item's first line, where the checkbox is drawn. */
  lineMiddle: number
}

/** How long the Promote layer stays after the pointer leaves its item, so the pointer can cross to it. */
const CHECKBOX_ACTION_CLOSE_DELAY_MS = 250

function checkboxActionAnchor(item: HTMLElement): Omit<CheckboxActionState, 'checkboxIndex'> {
  const rect = item.getBoundingClientRect()
  const style = getComputedStyle(item)
  const lineHeight = Number.parseFloat(style.lineHeight) || (Number.parseFloat(style.fontSize) || 16) * 1.4
  return { left: rect.left, lineMiddle: rect.top + (Number.parseFloat(style.paddingTop) || 0) + lineHeight / 2 }
}

type ChecklistContextMenuState = {
  checkboxIndex: number
  x: number
  y: number
  promote: boolean
  unlink: boolean
}

type ObjectLinkSearchState = {
  query: string
  left: number
  top: number
}


/** Shared query filter for object-link pickers (toolbar popover and caret `[[` search). */
function caretRectFromSelection(selection: Selection) {
  const range = selection.getRangeAt(0).cloneRange()
  range.collapse(true)
  const rect = range.getBoundingClientRect()
  if (rect.top || rect.left || rect.width || rect.height) return rect
  const anchor = selection.anchorNode
  const element = anchor instanceof HTMLElement ? anchor : anchor?.parentElement
  return element?.getBoundingClientRect() ?? rect
}

type SelectionActionState = {
  text: string
  rect: DOMRect
}

type MarkdownInputProbePointer = {
  at: number
  pointerType: string
  target: ReturnType<typeof markdownProbeElementDetails>
}

const markdownToolbarIcons: Partial<Record<IconKey, ReactElement>> = {
  undo: <Undo2 data-directional size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  redo: <Redo2 data-directional size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  format_bold: <Bold size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  format_italic: <Italic size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  format_underlined: <Underline size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  format_list_bulleted: <List size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  format_list_numbered: <ListOrdered size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  format_list_checked: <ListChecks size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  link: <Link size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  link_off: <Link2Off size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  add_photo: <ImagePlus size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  table: <Table2 size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  rich_text: <FileText size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  difference: <GitCompare size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  markdown: <Code2 size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
  frame_source: <Code2 size={toolbarIconSize} strokeWidth={toolbarIconStrokeWidth} aria-hidden="true" />,
}

function markdownToolbarIcon(name: IconKey) {
  return markdownToolbarIcons[name] ?? defaultSvgIcons[name]
}

function HiddenMdxImageUi() {
  return <></>
}

function markdownProbeElementDetails(element: EventTarget | Element | null | undefined) {
  return describeElement(element, 'markdown')
}

function markdownProbeDetails(root: HTMLElement | null, target: EventTarget | null) {
  const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const editable = root?.querySelector<HTMLElement>('.markdown-body-content, .mdxeditor-root-contenteditable, .cm-content') ?? null
  return {
    target: markdownProbeElementDetails(target),
    activeElement: markdownProbeElementDetails(activeElement),
    editable: markdownProbeElementDetails(editable),
    activeInsideRoot: Boolean(activeElement && root?.contains(activeElement)),
    targetInsideEditable: Boolean(target instanceof Node && editable?.contains(target)),
    selectionTextLength: window.getSelection()?.toString().length ?? 0,
  }
}

/** The compact details line under the title (N1): positioned below the first block, which reserves its height as margin. */
function NoteTitleAccessory({ top, onHeight, children }: { top: number; onHeight: (height: number) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return undefined
    const report = () => onHeight(Math.round(element.getBoundingClientRect().height))
    report()
    if (typeof ResizeObserver === 'undefined') return () => onHeight(0)
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => {
      observer.disconnect()
      onHeight(0)
    }
  }, [onHeight])
  return <div ref={ref} className="note-title-accessory" style={{ top }}>{children}</div>
}

function tooltipForMarkdownCommand(command: MarkdownCommand, platform: DeviceClass) {
  if (platform === 'iphone') return command.label
  return command.shortcut ? `${command.label} (${command.shortcut})` : command.label
}

function isImageLinkSpan(markdown: string, start: number) {
  if (markdown[start - 1] !== '!') return false
  let slashes = 0
  for (let cursor = start - 2; cursor >= 0 && markdown[cursor] === '\\'; cursor -= 1) slashes += 1
  return slashes % 2 === 0
}

function contentLinkSpans(markdown: string) {
  return markdownLinkSpans(markdown).filter((span) => !isImageLinkSpan(markdown, span.start))
}

function contentLinkAnchors(root: ParentNode) {
  return Array.from(root.querySelectorAll('a')).filter((anchor) => !isDecorativeHeadingAnchor(anchor))
}

/**
 * The codec span for a rendered anchor. Position lines the anchors up with the
 * spans. An object link that Lexical sanitized falls back to the same position
 * among object links, then to one href. Never the link text: matching the label
 * drops it, and two links can share one.
 */
function linkSpanForAnchor(markdown: string, anchor: HTMLAnchorElement, root: ParentNode): MarkdownLinkSpan | undefined {
  const spans = contentLinkSpans(markdown)
  const anchors = contentLinkAnchors(root)
  const index = anchors.indexOf(anchor)
  if (index >= 0 && anchors.length === spans.length) return spans[index]
  const objectAnchors = anchors.filter((candidate) => isObjectLinkAnchorHref(candidate.getAttribute('href') ?? '') || Boolean(candidate.dataset.objectId))
  const objectIndex = objectAnchors.indexOf(anchor)
  if (objectIndex >= 0) {
    const objectSpans = spans.filter((span) => objectReferenceIdFromUrl(span.href))
    const span = objectSpans[objectIndex]
    if (span) return span
  }
  const href = objectHrefForAnchor(anchor, markdown, root)
  const hrefMatches = spans.filter((span) => span.href === href)
  return hrefMatches.length === 1 ? hrefMatches[0] : undefined
}

function replaceMarkdownLinkForAction(markdown: string, action: LinkActionState, replacer: (text: string) => string) {
  const spans = contentLinkSpans(markdown)
  const byPosition = action.spanStart >= 0 ? spans.find((span) => span.start === action.spanStart) : undefined
  const hrefMatches = spans.filter((span) => span.href === action.href)
  const span = byPosition ?? (hrefMatches.length === 1 ? hrefMatches[0] : undefined)
  if (!span) return { markdown, replaced: false }
  return { markdown: markdown.slice(0, span.start) + replacer(span.text) + markdown.slice(span.end), replaced: true }
}



/** Editors that already watch Undo for a promoted task link (TIN9). One listener per Lexical editor. */
const promoteUndoBound = new WeakSet<LexicalEditor>()

/** Task ids of `poutine://object/` links in this editor state. Model URL, not the DOM href. */
function taskIdsLinkedInEditorState(editorState: EditorState): ReadonlySet<string> {
  const ids = new Set<string>()
  editorState.read(() => {
    const visit = (node: LexicalNode): void => {
      if ($isLinkNode(node)) {
        const id = objectReferenceIdFromUrl(node.getURL())
        if (id) ids.add(id)
      }
      if ($isElementNode(node)) for (const child of node.getChildren()) visit(child)
    }
    visit($getRoot())
  })
  return ids
}

/** Whether a checklist item links a task that exists (a dead link, its task deleted, does not count: TIN5). */
function checklistItemLinksLiveTask(element: HTMLElement, markdown: string, missingTaskIds: ReadonlySet<string> | undefined): boolean {
  const taskId = checklistItemTaskId(element, markdown)
  return Boolean(taskId) && !missingTaskIds?.has(taskId)
}

function replaceMarkdownImageSource(markdown: string, source: string, replacement: string) {
  const sourcePattern = escapeRegExp(source)
  const fullSource = AssetManager.fullMarkdownSourceFromThumb(source)
  const fullSourcePattern = escapeRegExp(fullSource)
  const replacementSource = AssetManager.escapeMarkdownLinkUrl(replacement)
  const replacementFullSource = AssetManager.escapeMarkdownLinkUrl(AssetManager.fullMarkdownSourceFromThumb(replacement))
  let replaced = false
  const replaceFirstImageSource = (input: string) => input.replace(
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- source is escaped before being interpolated into a Markdown image matcher.
    new RegExp(`(!\\[[^\\]]*\\]\\()${sourcePattern}((?:\\s+"[^"]*")?\\))`, 'u'),
    (match, prefix: string, suffix: string) => {
      replaced = true
      return `${prefix}${replacementSource}${suffix}`
    },
  )
  const nextMarkdown = replaceFirstImageSource(markdown).replace(
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- source is escaped before being interpolated into a Markdown image matcher.
    new RegExp(`(\\[!\\[[^\\]]*\\]\\([^\\)]*\\)\\]\\()${fullSourcePattern}(\\))`, 'u'),
    (_match, prefix: string, suffix: string) => `${prefix}${replacementFullSource}${suffix}`,
  )
  return { markdown: nextMarkdown, replaced }
}

function markdownImageSources(markdown: string) {
  return Array.from(markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu))
    .map((match) => (match[1] ?? '').trim())
    .filter(Boolean)
}

function isRenderedImageFallbackMutation(previousMarkdown: string, nextMarkdown: string) {
  if (previousMarkdown === nextMarkdown) return false
  const previousSources = markdownImageSources(previousMarkdown)
  const nextSources = markdownImageSources(nextMarkdown)
  if (previousSources.length === 0 || previousSources.length !== nextSources.length) return false
  let repaired = nextMarkdown
  let changedFallbackSource = false
  for (const [index, source] of nextSources.entries()) {
    const previousSource = previousSources[index] ?? ''
    if (source === previousSource) continue
    if (!/^data:image\/svg\+xml/iu.test(source) || /^data:image\/svg\+xml/iu.test(previousSource)) return false
    const repairedNext = replaceMarkdownImageSource(repaired, source, previousSource)
    if (!repairedNext.replaced) return false
    repaired = repairedNext.markdown
    changedFallbackSource = true
  }
  return changedFallbackSource && repaired === previousMarkdown
}

function recoverMarkdownImageSourceFromRenderedImage(markdown: string, element: HTMLImageElement, previewSrc: string, vaultPath: string, root: Element | null) {
  const sources = markdownImageSources(markdown)
  if (sources.length === 0) return ''
  const contentRoot = element.closest('.markdown-body-content, .mdxeditor-root-contenteditable')
  const renderedImages = Array.from((contentRoot ?? root)?.querySelectorAll('img') ?? [])
  const index = renderedImages.indexOf(element)
  const indexedSource = index >= 0 ? sources[index] : ''
  if (indexedSource) return indexedSource
  if (sources.length === 1) return sources[0]
  return sources.find((source) => source === previewSrc || AssetManager.markdownSourceFromPreview(vaultPath, previewSrc) === source) ?? ''
}

function selectedMarkdownOrFallback(editor: MDXEditorMethods | null, fallback: string) {
  const selected = editor?.getSelectionMarkdown?.().trim()
  return selected || fallback
}

const defaultMarkdownCodeBlockLanguage = 'text'
type MarkdownHeadingTag = 'h1' | 'h2' | 'h3' | 'h4'

type MarkdownTransformResult = {
  markdown: string
  changed: boolean
}

const markdownPopupThemeVariables = [
  '--panel',
  '--panel-2',
  '--field-bg',
  '--field-bg-focus',
  '--field-border',
  '--field-border-focus',
  '--field-focus-ring',
  '--type-color-primary',
  '--type-color-secondary',
  '--type-color-field',
  '--field-placeholder',
  '--button-bg',
  '--button-text',
  '--button-hover',
  '--button-text-hover',
  '--accent',
  '--accent-bg',
  '--accent-text',
  '--border',
  '--border-strong',
]

const markdownInsertPopupSuppressionMs = 800
/** A shrink by more than this many characters is recorded as a diagnostic. */
const shrinkDiagnosticChars = 64

function removeMarkdownPopupContainers(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('.mdxeditor-popup-container').forEach((container) => {
    container.remove()
  })
}

function isDecorativeHeadingAnchor(anchor: HTMLAnchorElement) {
  const href = anchor.getAttribute('href')?.trim() ?? ''
  if (!href.startsWith('#')) return false
  const text = anchor.textContent?.trim() ?? ''
  return text === '' || /^[-#¶§]+$/u.test(text)
}

function removeEmptyHeadingAnchorLinks(root: ParentNode = document) {
  root.querySelectorAll<HTMLAnchorElement>('.markdown-body-mdxeditor :is(.markdown-body-content, .mdxeditor-root-contenteditable) :is(h1, h2, h3, h4, h5, h6) > a[href]').forEach((anchor) => {
    if (isDecorativeHeadingAnchor(anchor)) anchor.remove()
  })
}

function syncMarkdownPopupChromeSoon() {
  requestFrame(() => removeEmptyHeadingAnchorLinks(document))
}

const markdownPopoverTextInputControlClass = 'field-control text-input-control'

function isEditableMarkdownImageSource(value: string) {
  const trimmed = value.trim()
  if (!trimmed || /\s/u.test(trimmed)) return false
  if (/^[a-z][a-z0-9+.-]*:/iu.test(trimmed)) return isAllowedMarkdownImageUri(trimmed)
  if (trimmed.startsWith('//')) return false
  return !trimmed.startsWith('#') && !trimmed.startsWith('<') && !trimmed.includes('>')
}

function syncMarkdownPopupChrome(root: ParentNode = document, options: { suppressTransientPopups?: boolean } = {}) {
  if (options.suppressTransientPopups) {
    removeMarkdownPopupContainers(root)
    return
  }
  removeEmptyHeadingAnchorLinks(root)
  const appShell = document.querySelector<HTMLElement>('.app-shell[data-theme]')
  const appStyle = appShell ? window.getComputedStyle(appShell) : null
  root.querySelectorAll<HTMLElement>('.mdxeditor-popup-container').forEach((container) => {
    if (appShell?.dataset.theme) container.dataset.theme = appShell.dataset.theme
    if (!appStyle) return
    for (const variable of markdownPopupThemeVariables) {
      const value = appStyle.getPropertyValue(variable)
      if (value) container.style.setProperty(variable, value)
    }
  })
}

type MarkdownToolbarProps = {
  editorRef: MutableRefObject<MDXEditorMethods | null>
  disabled: boolean
  searchObjectReferences?: ObjectReferenceSearch
  /** The note being edited: the Insert ▸ Object link picker never offers it, like the `[[` picker. */
  noteId?: string
  insertMarkdown: (markdown: string) => void | Promise<void>
  replaceMarkdown?: (markdown: string) => void
  /** Promote the checklist item under the caret; the command is hidden without it. */
  promoteChecklistItem?: () => void
  /** `'notes'` (iPhone/iPad, N1): the touch layout, which offers the touch-only commands (Attach, Hide keyboard…). */
  chrome?: NoteEditorChromeKind
  /** Which toolbar to draw; defaults to `useNoteEditorToolbar` (the platform's, a narrow iPad window on the pill). */
  toolbar?: NoteEditorToolbar
  onAttachFiles?: (files: File[], source: NoteAttachSource) => void
  dictation?: ReactNode
  /** Downloads and caches a remote image (SEC-2) before Insert image puts its address in the note. */
  cacheRemoteImage?: (url: string) => Promise<void>
}

type LiveTableMenuState = { x: number; y: number; maxWidth: number }

/** The view picker opens under its button and wraps within the editor's width (never wider than the panel). */
function liveTableMenuPlacement(button: DOMRect, editor: DOMRect | undefined): LiveTableMenuState {
  if (!editor) return { x: button.left, y: button.bottom, maxWidth: Math.max(160, window.innerWidth - 16) }
  const roomRight = editor.right - button.left
  // Too little room right of the button: start at the editor's left edge and use its full width.
  if (roomRight < 240) return { x: editor.left, y: button.bottom, maxWidth: editor.width }
  return { x: button.left, y: button.bottom, maxWidth: roomRight }
}

type MarkdownToolbarPopover =
  | { kind: 'link'; x: number; y: number; text: string; url: string; error?: string }
  | { kind: 'image'; x: number; y: number; url: string; error?: string; busy?: boolean }
  | { kind: 'object-link'; x: number; y: number; query: string }


/** The note body's accessible name (A11-10); every other MDXEditor string keeps its default. */
const noteBodyAccessibleName = 'Note body'

/** MDXEditor's `translation`: the content area is "Note body", other keys keep their defaults with interpolations filled. */
function noteEditorTranslation(key: string, defaultValue: string, interpolations?: Record<string, unknown>): string {
  if (key === 'contentArea.editableMarkdown') return noteBodyAccessibleName
  return defaultValue.replace(/\{\{\s*(\w+)\s*\}\}/gu, (match, name: string) => (interpolations && name in interpolations ? String(interpolations[name]) : match))
}

const toolbarMenuLabels: Record<MarkdownMenuId, string> = { heading: 'Heading level', 'format-menu': 'Format', 'list-menu': 'List', 'insert-menu': 'Insert' }

/** A command button sits on the top toolbar (`bar`) or on the keyboard pill / bottom bar (`chrome`). */
type MarkdownToolbarPlace = 'bar' | 'chrome'

export function MarkdownToolbar({ editorRef, disabled, searchObjectReferences, noteId, insertMarkdown, replaceMarkdown, promoteChecklistItem, cacheRemoteImage: cacheRemoteImageForInsert, ...chromeProps }: MarkdownToolbarProps) {
  const platform = useDeviceClass()
  const chromeContext = useContext(NoteChromeContext)
  const chrome = chromeProps.chrome ?? chromeContext.chrome
  const onAttachFiles = chromeProps.onAttachFiles ?? chromeContext.onAttachFiles
  const dictation = chromeProps.dictation ?? chromeContext.dictation
  const contents = chromeContext.contents
  const platformToolbar = useNoteEditorToolbar()
  const toolbarKind = chromeProps.toolbar ?? chromeContext.toolbar ?? platformToolbar
  const touch = chrome === 'notes'
  const [attachOpen, setAttachOpen] = useState(false)
  const cameraFlow = useCaptureFlow()
  const convertSelectionToNode = usePublisher(convertSelectionToNode$)
  /**
   * Turns the caret's block (or each selected one) into a heading, quote or paragraph. MDXEditor's
   * applyBlockType$ has no listener (it does nothing); convertSelectionToNode$ sets the block type on
   * the selection, and on a list item turns just that item into a paragraph.
   */
  function setBlockType(type: MarkdownHeadingTag | 'quote' | 'paragraph') {
    convertSelectionToNode(() => (type === 'paragraph' ? $createParagraphNode() : type === 'quote' ? $createQuoteNode() : $createHeadingNode(type)))
  }
  const applyFormat = usePublisher(applyFormat$)
  const applyListType = usePublisher(applyListType$)
  const insertCodeBlock = usePublisher(insertCodeBlock$)
  const insertTable = usePublisher(insertTable$)
  const insertThematicBreak = usePublisher(insertThematicBreak$)
  const activeEditor = useCellValue(activeEditor$)
  const currentBlockType = useCellValue(currentBlockType$)
  const currentListType = useCellValue(currentListType$)
  const viewMode = useCellValue(viewMode$)
  const setViewMode = usePublisher(viewMode$)
  const [chromeRoot, setChromeRoot] = useState<HTMLElement | null>(null)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const shortcutActionsRef = useRef({
    disabled: false,
    code: () => undefined as void,
    heading: () => undefined as void,
    link: () => undefined as void,
    checklist: () => undefined as void,
    promote: () => undefined as void,
  })
  /** Commands this editor cannot offer: Promote without a handler, the touch-only ones on the Mac, dictation and Contents without their control. */
  function offers(id: MarkdownCommandId) {
    if (id === 'promote-task') return Boolean(promoteChecklistItem)
    if (id === 'dictation') return Boolean(dictation)
    if (id === 'contents') return Boolean(contents)
    return touch || !touchOnlyMarkdownCommandIds.has(id)
  }
  // A menu opens under a top-toolbar button, and above a pill or bottom-bar button (the keyboard is below).
  const [toolbarMenu, setToolbarMenu] = useState<{ kind: MarkdownMenuId; left: number; top: number; placement: 'bottom-start' | 'top-start' } | null>(null)
  // A toolbar menu takes focus, and the editor drops its selection when it blurs. What the caret
  // was on when the menu opened is kept here and put back before the chosen command runs.
  const menuCaretRef = useRef<{ selection: BaseSelection | null; blockType: string; listType: string } | null>(null)
  const [liveTableMenu, setLiveTableMenu] = useState<LiveTableMenuState | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const liveTableReleaseRef = useRef<(() => void) | null>(null)
  const claimLiveTable = useCallback(() => {
    liveTableReleaseRef.current?.()
    liveTableReleaseRef.current = registerLiveTableTarget({
      insert: (markdown) => { void insertMarkdown(markdown) },
      // The app menu's Insert view: under the toolbar, within the editor.
      openKindMenu: () => setLiveTableMenu((current) => {
        if (current) return current
        const toolbar = toolbarRef.current?.getBoundingClientRect()
        const editor = toolbarRef.current?.closest<HTMLElement>('.markdown-body-editor')?.getBoundingClientRect()
        return toolbar ? liveTableMenuPlacement(toolbar, editor) : { x: 32, y: 48, maxWidth: Math.max(160, window.innerWidth - 64) }
      }),
    })
  }, [insertMarkdown])
  useEffect(() => {
    claimLiveTable()
    return () => liveTableReleaseRef.current?.()
  }, [claimLiveTable])
  const [toolbarPopover, setToolbarPopover] = useState<MarkdownToolbarPopover | null>(null)
  const visibleToolbarMenu = disabled ? null : toolbarMenu
  const visibleToolbarPopover = disabled ? null : toolbarPopover
  const toolbarMenuPresence = useMotionPresenceValue(visibleToolbarMenu)
  const toolbarPopoverPresence = useMotionPresenceValue(visibleToolbarPopover)
  const toolbarObjectLinkQuery = visibleToolbarPopover?.kind === 'object-link' ? visibleToolbarPopover.query : null
  const toolbarObjectLinkPicker = useObjectPickerSearch(searchObjectReferences, toolbarObjectLinkQuery, 'toolbarObjectLink', noteId)
  const filteredObjectReferenceOptions = toolbarObjectLinkPicker.results
  const toolbarObjectLinkKeys = useComboboxKeys({
    items: toolbarObjectLinkPicker.results,
    open: toolbarObjectLinkQuery !== null,
    search: { query: toolbarObjectLinkQuery, ...toolbarObjectLinkPicker },
    onChoose: (option) => selectObjectReference(option),
  })

  const toolbarDismissIgnoreRefs = [toolbarRef]

  function openToolbarMenu(kind: MarkdownMenuId, event: MouseEvent<HTMLButtonElement>) {
    if (disabled) return
    setToolbarPopover(null)
    if (toolbarMenu?.kind === kind) {
      setToolbarMenu(null)
      return
    }
    let selection: BaseSelection | null = null
    activeEditor?.getEditorState().read(() => { selection = $getSelection()?.clone() ?? null })
    menuCaretRef.current = { selection, blockType: currentBlockType, listType: currentListType }
    const buttonRect = event.currentTarget.getBoundingClientRect()
    const above = Boolean(event.currentTarget.closest('.note-keyboard-toolbar, .note-bottom-toolbar'))
    setToolbarMenu({ kind, left: buttonRect.left, top: above ? buttonRect.top - 6 : buttonRect.bottom + 6, placement: above ? 'top-start' : 'bottom-start' })
  }

  /**
   * Runs a block or format command where the caret was: from a toolbar menu, the selection the
   * menu kept goes back first; the editor's own commands then act on that line or text in place
   * (no markdown reload, so the caret stays and empty lines are kept), and the editor takes focus
   * back at the same spot.
   */
  function onCaret(run: (caret: { blockType: string; listType: string }) => void) {
    if (disabled) return
    const kept = menuCaretRef.current
    menuCaretRef.current = null
    const selection = kept?.selection
    if (activeEditor && selection) activeEditor.update(() => $setSelection(selection.clone()), { discrete: true })
    run(kept ?? { blockType: currentBlockType, listType: currentListType })
    activeEditor?.focus()
    setToolbarMenu(null)
  }

  function toggleListType(kind: 'bullet' | 'number' | 'check') {
    // Off turns just the caret's item into a paragraph (REMOVE_LIST would undo the whole list).
    onCaret(({ listType }) => (listType === kind ? setBlockType('paragraph') : applyListType(kind)))
  }

  function openLinkFromShortcut() {
    if (disabled) return
    setToolbarMenu(null)
    const selectedText = selectedMarkdownOrFallback(editorRef.current, '')
    const selection = window.getSelection()
    const rect = selection && selection.rangeCount > 0
      ? selection.getRangeAt(0).getBoundingClientRect()
      : toolbarRef.current?.getBoundingClientRect()
    setToolbarPopover({
      kind: 'link',
      x: rect?.left ?? 0,
      y: (rect?.bottom ?? 0) + 6,
      text: selectedText,
      url: '',
    })
  }

  function openToolbarPopover(kind: MarkdownToolbarPopover['kind'], event: MouseEvent<HTMLButtonElement>) {
    if (disabled) return
    setToolbarMenu(null)
    const rect = event.currentTarget.getBoundingClientRect()
    const selectedText = selectedMarkdownOrFallback(editorRef.current, '')
    if (visibleToolbarPopover?.kind === kind) {
      setToolbarPopover(null)
      return
    }
    if (kind === 'link') {
      setToolbarPopover({ kind, x: rect.left, y: rect.bottom + 6, text: selectedText, url: '' })
    } else if (kind === 'image') {
      setToolbarPopover({ kind, x: rect.left, y: rect.bottom + 6, url: '' })
    } else {
      setToolbarPopover({ kind, x: rect.left, y: rect.bottom + 6, query: '' })
    }
  }

  function commitMarkdownTransform(transform: (markdown: string, selectedMarkdown: string) => MarkdownTransformResult, fallbackInsert?: (selectedMarkdown: string) => string) {
    if (disabled) return
    const editor = editorRef.current
    if (!editor) return
    const selectedMarkdown = editor.getSelectionMarkdown?.() ?? ''
    const currentMarkdown = editor.getMarkdown()
    const next = transform(currentMarkdown, selectedMarkdown)
    if (next.changed) {
      const normalized = normalizeVaultMarkdown(next.markdown)
      editor.setMarkdown(normalized)
      replaceMarkdown?.(normalized)
      return
    }
    if (!fallbackInsert) return
    const markdown = fallbackInsert(selectedMarkdown)
    const result = insertMarkdown(markdown)
    if (result && typeof result.catch === 'function') void result.catch((error: unknown) => reportUiPromiseFailure(error))
  }

  function chooseHeading(tag: MarkdownHeadingTag | 'paragraph') {
    removeMarkdownPopupContainers()
    onCaret(() => setBlockType(tag))
    syncMarkdownPopupChromeSoon()
  }

  /** Table, row and column under the caret (MDXEditor table editor markup: tbody rows = markdown rows, first cell is a tool cell). */
  function tableCaretPosition() {
    const root = toolbarRef.current?.closest('.markdown-body-editor')
    const selection = document.getSelection()
    const anchor = selection?.anchorNode instanceof Element ? selection.anchorNode : selection?.anchorNode?.parentElement
    const cell = anchor?.closest<HTMLTableCellElement>('td:not([data-tool-cell]), th:not([data-tool-cell])')
    const table = cell?.closest('table')
    if (!root || !cell || !table || !root.contains(table)) return null
    const tables = Array.from(root.querySelectorAll('.markdown-body-content table')).filter((element) => !element.parentElement?.closest('table'))
    const rows = Array.from(table.querySelectorAll(':scope > tbody > tr'))
    const row = cell.parentElement
    const cells = row ? Array.from(row.children).filter((element) => !element.hasAttribute('data-tool-cell')) : []
    return { tableIndex: tables.indexOf(table), row: row ? rows.indexOf(row) : -1, column: cells.indexOf(cell) }
  }

  function runTableCommand(transform: (markdown: string, position: { tableIndex: number; row: number; column: number }) => string) {
    const position = tableCaretPosition()
    if (!position || position.tableIndex < 0 || position.row < 0 || position.column < 0) return
    commitMarkdownTransform((markdown) => {
      const next = transform(markdown, position)
      return { markdown: next, changed: next !== markdown }
    })
  }

  /** Every toolbar's commands (top toolbar, keyboard pill, bottom bar): one runner, acting where the caret is. */
  function runCommand(id: MarkdownCommandId, event?: MouseEvent<HTMLButtonElement>) {
    if (disabled) return
    const editor = editorRef.current
    if (isMarkdownMenuId(id)) {
      if (event) openToolbarMenu(id, event)
      return
    }
    switch (id) {
    // Format, list, quote and heading act on the caret's line or the selection in place, through
    // the editor's own commands: a whole-document markdown rewrite re-imports the note, drops its
    // empty lines, moves the caret to the start and, with no selection, hit the first line.
    case 'bold':
    case 'italic':
    case 'strikethrough':
    case 'code':
      onCaret(() => applyFormat(id))
      return
    case 'quote':
      onCaret(({ blockType }) => setBlockType(blockType === 'quote' ? 'paragraph' : 'quote'))
      return
    case 'style-body':
      chooseHeading('paragraph')
      return
    case 'style-h1':
    case 'style-h2':
    case 'style-h3':
    case 'style-h4':
      chooseHeading(`h${id.slice(-1)}` as MarkdownHeadingTag)
      return
    case 'style-code-block':
      onCaret(() => {
        const selected = editor?.getSelectionMarkdown?.() ?? ''
        if (selected.trim()) commitMarkdownTransform((markdown, selectedMarkdown) => toggleMarkdownCodeBlockInDocument(markdown, selectedMarkdown))
        else insertCodeBlock({ language: defaultMarkdownCodeBlockLanguage })
      })
      return
    case 'bullet-list':
      toggleListType('bullet')
      return
    case 'numbered-list':
      toggleListType('number')
      return
    case 'check-list':
      toggleListType('check')
      return
    case 'indent':
      onCaret(() => { activeEditor?.dispatchCommand(INDENT_CONTENT_COMMAND, undefined) })
      return
    case 'outdent':
      onCaret(() => { activeEditor?.dispatchCommand(OUTDENT_CONTENT_COMMAND, undefined) })
      return
    case 'promote-task':
      if (currentListType === 'check') promoteChecklistItem?.()
      return
    case 'link':
    case 'image':
    case 'object-link':
      // An image file is copied into the note's folder; an address is downloaded and cached first (SEC-2).
      if (event) openToolbarPopover(id, event)
      return
    case 'attach':
      setToolbarMenu(null)
      setAttachOpen(true)
      return
    case 'insert-view': {
      setToolbarMenu(null)
      requestAppCommand('notes.insertLiveTable')
      const rect = event?.currentTarget instanceof HTMLElement ? event.currentTarget.getBoundingClientRect() : null
      const editorRect = (toolbarRef.current?.closest<HTMLElement>('.markdown-body-editor') ?? toolbarRef.current)?.getBoundingClientRect()
      if (rect) setLiveTableMenu(liveTableMenuPlacement(rect, editorRect))
      return
    }
    case 'table':
      onCaret(() => insertTable({ rows: 2, columns: 2 }))
      return
    case 'divider':
      onCaret(() => insertThematicBreak())
      return
    case 'table-add-row':
      runTableCommand((markdown, position) => addMarkdownTableRow(markdown, position.tableIndex, position.row))
      return
    case 'table-add-column':
      runTableCommand((markdown, position) => addMarkdownTableColumn(markdown, position.tableIndex, position.column))
      return
    case 'table-remove-row':
      runTableCommand((markdown, position) => removeMarkdownTableRow(markdown, position.tableIndex, position.row))
      return
    case 'table-remove-column':
      runTableCommand((markdown, position) => removeMarkdownTableColumn(markdown, position.tableIndex, position.column))
      return
    case 'undo':
      activeEditor?.dispatchCommand(UNDO_COMMAND, undefined)
      return
    case 'redo':
      activeEditor?.dispatchCommand(REDO_COMMAND, undefined)
      return
    case 'copy':
      void navigator.clipboard?.writeText(editor?.getMarkdown() ?? '')
      return
    case 'source-toggle':
      setToolbarMenu(null)
      setViewMode(viewMode === 'source' ? 'rich-text' : 'source')
      return
    case 'dismiss-keyboard': {
      const active = document.activeElement
      if (active instanceof HTMLElement) active.blur()
      return
    }
    case 'new-note':
      requestAppCommand('new.note')
      return
    case 'capture':
      // The quick-capture entry point (Q1 owns capture itself). Explicit empty text: never read the clipboard.
      requestAppCommand({ id: 'quickEntry.open', text: '', source: 'manual' })
      return
    default:
      // Dictation and Contents are their own controls (`renderItem`).
      return
    }
  }

  /**
   * One command's control on any toolbar: dictation and Contents are their own controls, the
   * Source toggle is pressed in source view, the rest are buttons that run `runCommand`. Null when
   * this editor does not offer the command.
   */
  function renderItem(id: MarkdownCommandId, place: MarkdownToolbarPlace): ReactNode {
    if (!offers(id)) return null
    const placeClass = place === 'chrome' ? 'note-chrome-button' : undefined
    if (id === 'dictation') return <span key={id} className={place === 'bar' ? 'markdown-toolbar-dictation' : 'note-chrome-dictation'}>{dictation}</span>
    if (id === 'contents') {
      return contents ? <NoteContentsButton key={id} contents={contents} disabled={disabled} iconSize={toolbarIconSize} iconStrokeWidth={toolbarIconStrokeWidth} tooltip={isDesktopDeviceClass(platform)} className={placeClass} /> : null
    }
    if (id === 'source-toggle') {
      const sourceMode = viewMode === 'source'
      const sourceToggleLabel = sourceMode ? 'Show rich text' : 'Show markdown source'
      return (
        <button
          key={id}
          type="button"
          className={cx('button-base button-icon-toolbar markdown-toolbar-button markdown-source-toggle', placeClass)}
          aria-label="Markdown source"
          aria-pressed={sourceMode}
          title={sourceToggleLabel}
          data-tooltip={isDesktopDeviceClass(platform) ? sourceToggleLabel : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => runCommand(id)}
        >
          <MarkdownCommandIcon id={id} />
        </button>
      )
    }
    const command = markdownCommandById(id, platform)
    const isHeadingCommand = id === 'heading'
    const opensMenu = isMarkdownMenuId(id)
    const hasToolbarPopover = visibleToolbarPopover?.kind === id
    // Promote acts on the checklist item under the caret, so it is off anywhere else.
    const unavailable = id === 'promote-task' && currentListType !== 'check'
    return (
      <button
        key={id}
        type="button"
        className={cx('button-base button-icon-toolbar markdown-toolbar-button', isHeadingCommand && 'markdown-toolbar-heading-button', placeClass)}
        aria-label={command.label}
        title={tooltipForMarkdownCommand(command, platform)}
        data-tooltip={isDesktopDeviceClass(platform) ? tooltipForMarkdownCommand(command, platform) : undefined}
        disabled={disabled || unavailable}
        aria-expanded={opensMenu ? visibleToolbarMenu?.kind === id : hasToolbarPopover || undefined}
        aria-haspopup={opensMenu || id === 'link' || id === 'image' || id === 'object-link' ? 'menu' : undefined}
        // Keep the editor's focus and selection (on touch the keyboard stays up). Not on pointerdown: WebKit then drops the tap's click.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => runCommand(id, event)}
      >
        {isHeadingCommand ? <span aria-hidden="true">H</span> : <MarkdownCommandIcon id={id} />}
      </button>
    )
  }

  function updateToolbarPopover(patch: { query?: string; text?: string; url?: string; error?: string; busy?: boolean }) {
    setToolbarPopover((current) => {
      if (!current) return current
      if (current.kind === 'object-link') {
        return {
          ...current,
          query: typeof patch.query === 'string' ? patch.query : current.query,
        }
      }
      if (current.kind === 'image') {
        return {
          ...current,
          url: typeof patch.url === 'string' ? patch.url : current.url,
          error: patch.error,
          busy: patch.busy ?? false,
        }
      }
      return {
        ...current,
        text: typeof patch.text === 'string' ? patch.text : current.text,
        url: typeof patch.url === 'string' ? patch.url : current.url,
        error: patch.error,
      }
    })
  }

  function insertPopoverMarkdown(markdown: string, fallbackError: string, onInserted?: () => void) {
    try {
      const result = insertMarkdown(markdown)
      if (result && typeof result.then === 'function') {
        void (async () => {
          try {
            await result
            onInserted?.()
            setToolbarPopover(null)
          } catch (error) {
            updateToolbarPopover({ error: errorMessageOr(error, fallbackError) })
          }
        })()
        return
      }
      onInserted?.()
      setToolbarPopover(null)
    } catch (error) {
      updateToolbarPopover({ error: errorMessageOr(error, fallbackError) })
    }
  }

  function submitLinkPopover() {
    if (visibleToolbarPopover?.kind !== 'link') return
    const url = visibleToolbarPopover.url.trim()
    const text = visibleToolbarPopover.text.trim() || 'Link'
    if (!url) {
      updateToolbarPopover({ error: 'Enter a URL before inserting the link.' })
      return
    }
    if (!isAllowedMarkdownLinkUri(url)) {
      updateToolbarPopover({ error: 'Enter a well-formed URI before inserting the link.' })
      return
    }
    insertPopoverMarkdown(`[${text}](${url})`, 'Unable to insert link.')
  }


  /** Downloads and caches the address first (SEC-2), so the inserted image shows from the cache at once. */
  async function submitImagePopover() {
    if (visibleToolbarPopover?.kind !== 'image' || visibleToolbarPopover.busy) return
    const url = visibleToolbarPopover.url.trim()
    if (!url) {
      updateToolbarPopover({ error: 'Enter an image address, or choose a file.' })
      return
    }
    const rejection = remoteImageUrlRejection(url)
    if (rejection) {
      updateToolbarPopover({ error: remoteImageFailureMessage(rejection) })
      return
    }
    if (!cacheRemoteImageForInsert) {
      updateToolbarPopover({ error: 'This device cannot download images.' })
      return
    }
    updateToolbarPopover({ busy: true })
    try {
      await cacheRemoteImageForInsert(url)
    } catch (error) {
      updateToolbarPopover({ error: errorMessageOr(error, 'Unable to download the image.') })
      return
    }
    insertPopoverMarkdown(`![](${url.includes(' ') ? `<${url}>` : url})`, 'Unable to insert image.')
  }

  function chooseImageFile() {
    setToolbarPopover(null)
    imageInputRef.current?.click()
  }

  /** Camera for the note (iPhone sheet and the Mac image popover): the capture flow's pages are attached like picked photos. */
  function captureIntoNote(mode: 'photo' | 'document') {
    setToolbarPopover(null)
    void captureThen(cameraFlow.ports, { mode, purpose: 'note' }, (pages) => onAttachFiles?.(pages.map((page, index) => capturedPageFile(page, index)), 'camera'))
  }

  function selectObjectReference(option: ObjectReferenceOption) {
    insertPopoverMarkdown(objectReferenceMarkdown({
      id: option.id,
      kind: option.kind,
      title: option.title,
    }), 'Unable to insert object link.')
  }

  function renderToolbarPopover(popover: MarkdownToolbarPopover) {
    if (popover.kind === 'object-link') {
      return (
        <AnchoredPopover
          className="markdown-insert-popover markdown-object-link-popover"
          role="dialog"
          aria-label="Insert object link"
          anchorRect={anchoredPointRect(popover.x, popover.y)}
          placement="bottom-start"
          offset={0}
          motionState={toolbarPopoverPresence.state}
          onDismiss={() => setToolbarPopover(null)}
          dismissIgnoreRefs={toolbarDismissIgnoreRefs}
          onClick={(event) => event.stopPropagation()}
        >
          <TextInput
            label="Search objects"
            value={popover.query}
            placeholder="Search objects"
            autoFocus
            blurOnEnter={false}
            controlClassName={markdownPopoverTextInputControlClass}
            {...toolbarObjectLinkKeys.fieldProps}
            onKeyDown={(event) => toolbarObjectLinkKeys.onKeyDown(event)}
            onChange={(query) => updateToolbarPopover({ query })}
          />
          <ReferenceResultList
            options={filteredObjectReferenceOptions}
            combobox={toolbarObjectLinkKeys.listbox}
            emptyLabel={searchObjectReferences ? objectReferenceSearchEmptyLabel(searchObjectReferences, 'No matches') : 'No objects available'}
            onSelect={selectObjectReference}
          />
          <div className="markdown-insert-popover-actions">
            <ActionIconButton label="Cancel" variant="toolbar" onClick={() => setToolbarPopover(null)}>
              <X size={18} aria-hidden="true" />
            </ActionIconButton>
          </div>
        </AnchoredPopover>
      )
    }
    if (popover.kind === 'image') {
      return (
        <AnchoredPopover
          className="markdown-insert-popover"
          role="dialog"
          aria-label="Insert image"
          anchorRect={anchoredPointRect(popover.x, popover.y)}
          placement="bottom-start"
          offset={0}
          motionState={toolbarPopoverPresence.state}
          onDismiss={() => setToolbarPopover(null)}
          dismissIgnoreRefs={toolbarDismissIgnoreRefs}
          onClick={(event) => event.stopPropagation()}
        >
          <TextInput label="Image address" value={popover.url} placeholder="https://example.com/image.png" autoFocus blurOnEnter={false} disabled={popover.busy} controlClassName={markdownPopoverTextInputControlClass} invalid={Boolean(popover.error)} onChange={(url) => updateToolbarPopover({ url, error: undefined })} onKeyDown={(event) => { if (isEnterKey(event)) { event.preventDefault(); void submitImagePopover() } }} />
          {popover.error ? <div className="markdown-insert-popover-error" role="alert">{popover.error}</div> : null}
          {popover.busy ? <div className="markdown-insert-popover-status" role="status">Downloading the image…</div> : null}
          <div className="markdown-insert-popover-actions">
            <TextButton icon={<FolderOpen size={16} aria-hidden="true" />} disabled={popover.busy} onClick={chooseImageFile}>Choose file…</TextButton>
            {cameraFlow.available && onAttachFiles ? <TextButton icon={<Camera size={16} aria-hidden="true" />} disabled={popover.busy} onClick={() => captureIntoNote('photo')}>Camera</TextButton> : null}
            <ActionIconButton label="Cancel" variant="toolbar" onClick={() => setToolbarPopover(null)}>
              <X size={18} aria-hidden="true" />
            </ActionIconButton>
            <ActionIconButton label="Insert" variant="toolbar" disabled={popover.busy} onClick={() => { void submitImagePopover() }}>
              <Check size={18} aria-hidden="true" />
            </ActionIconButton>
          </div>
        </AnchoredPopover>
      )
    }
    return (
      <AnchoredPopover
        className="markdown-insert-popover"
        role="dialog"
        aria-label="Insert link"
        anchorRect={anchoredPointRect(popover.x, popover.y)}
        placement="bottom-start"
        offset={0}
        motionState={toolbarPopoverPresence.state}
        onDismiss={() => setToolbarPopover(null)}
        dismissIgnoreRefs={toolbarDismissIgnoreRefs}
        onClick={(event) => event.stopPropagation()}
      >
        <TextInput label="URL" value={popover.url} placeholder="https://example.com" autoFocus blurOnEnter={false} controlClassName={markdownPopoverTextInputControlClass} invalid={Boolean(popover.error)} onChange={(url) => updateToolbarPopover({ url, error: undefined })} />
        <TextInput label="Text" value={popover.text} placeholder="Link" controlClassName={markdownPopoverTextInputControlClass} onChange={(text) => updateToolbarPopover({ text, error: undefined })} />
        {popover.error ? <div className="markdown-insert-popover-error" role="alert">{popover.error}</div> : null}
        <div className="markdown-insert-popover-actions">
          <ActionIconButton label="Cancel" variant="toolbar" onClick={() => setToolbarPopover(null)}>
            <X size={18} aria-hidden="true" />
          </ActionIconButton>
          <ActionIconButton label="Insert" variant="toolbar" onClick={submitLinkPopover}>
            <Check size={18} aria-hidden="true" />
          </ActionIconButton>
        </div>
      </AnchoredPopover>
    )
  }

  // The keydown listener reads the latest actions; they are stored after render, never during it.
  useLayoutEffect(() => {
    shortcutActionsRef.current = {
      disabled,
      code: () => { onCaret(() => applyFormat('code')) },
      heading: () => { onCaret(() => setBlockType('h2')) },
      link: () => { openLinkFromShortcut() },
      checklist: () => { toggleListType('check') },
      promote: () => { promoteChecklistItem?.() },
    }
  })
  useEffect(() => {
    const onKeyDown = (event: Event) => {
      const keyEvent = event as KeyboardEvent
      const actions = shortcutActionsRef.current
      if (actions.disabled) return
      const root = toolbarRef.current?.closest('.markdown-body-editor')
      if (!root || !root.contains(keyEvent.target instanceof Node ? keyEvent.target : null)) return
      const shortcut = noteEditorKeyAction(keyEvent, keyEvent.target)
      if (!shortcut) return
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      if (shortcut === 'code') actions.code()
      else if (shortcut === 'heading') actions.heading()
      else if (shortcut === 'checklist') actions.checklist()
      else if (shortcut === 'promote') actions.promote()
      else actions.link()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const currentToolbarMenu = toolbarMenuPresence.present
  const currentToolbarPopover = toolbarPopoverPresence.present
  const liveTableMenuLayer = liveTableMenu ? (
    <ActionMenu
      className="markdown-heading-menu markdown-view-menu"
      aria-label="Insert live table"
      anchorRect={anchoredPointRect(liveTableMenu.x, liveTableMenu.y)}
      placement="bottom-start"
      offset={0}
      style={{ maxWidth: liveTableMenu.maxWidth }}
      onDismiss={() => setLiveTableMenu(null)}
    >
      {poutineViewKinds.map((kind) => (
        <MenuItem key={kind} variant="toolbar-text" bare onClick={() => { commitLiveTableKind(kind); setLiveTableMenu(null) }}>
          <ObjectKindIcon kind={kind} />
          {liveTableKindLabel(kind)}
        </MenuItem>
      ))}
    </ActionMenu>
  ) : null
  const imageFileInput = <FileInput ref={imageInputRef} accept="image/*" multiple onFiles={(files) => onAttachFiles?.(files, 'photo')} />
  const sourceMode = viewMode === 'source'
  const toolbarMenuLayer = currentToolbarMenu ? (
    <ActionMenu
      className="markdown-heading-menu"
      aria-label={toolbarMenuLabels[currentToolbarMenu.kind]}
      anchorRect={anchoredPointRect(currentToolbarMenu.left, currentToolbarMenu.top)}
      placement={currentToolbarMenu.placement}
      offset={0}
      keepTextFocusOnTouch
      motionState={toolbarMenuPresence.state}
      onDismiss={() => setToolbarMenu(null)}
      dismissIgnoreRefs={toolbarDismissIgnoreRefs}
      onClick={(event) => event.stopPropagation()}
    >
      {markdownMenuCommandIds[currentToolbarMenu.kind].filter(offers).map((id) => {
        const command = markdownCommandById(id, platform)
        return (
          <MenuItem
            key={id}
            variant="toolbar-icon"
            bare
            className="markdown-heading-menu-button"
            aria-label={command.label}
            title={currentToolbarMenu.kind === 'heading' ? undefined : tooltipForMarkdownCommand(command, platform)}
            disabled={disabled}
            // On touch the editor keeps focus while the menu is open: a tap must not take it.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => runCommand(id, event)}
          >
            <MarkdownCommandIcon id={id} />
          </MenuItem>
        )
      })}
    </ActionMenu>
  ) : null
  const sharedLayers = (
    <>
      {toolbarMenuLayer}
      {currentToolbarPopover ? renderToolbarPopover(currentToolbarPopover) : null}
      {liveTableMenuLayer}
      {imageFileInput}
      {touch ? (
        <NoteAttachSheet
          open={attachOpen}
          onClose={() => setAttachOpen(false)}
          onAttachFiles={onAttachFiles}
          {...(cameraFlow.available && onAttachFiles ? { onCapture: captureIntoNote } : {})}
        />
      ) : null}
      {cameraFlow.sheet}
    </>
  )

  if (toolbarKind === 'pill') {
    return (
      <div
        ref={(element) => {
          toolbarRef.current = element
          setChromeRoot(element?.closest<HTMLElement>('.markdown-body-editor') ?? null)
        }}
        className="markdown-toolbar markdown-toolbar-notes"
        data-platform={platform}
      >
        <Suspense fallback={null}>
          <NoteEditorChrome
            editorRoot={chromeRoot}
            disabled={disabled}
            sourceMode={sourceMode}
            renderItem={(id) => renderItem(id, 'chrome')}
            covered={attachOpen || visibleToolbarPopover !== null}
          />
        </Suspense>
        {sharedLayers}
      </div>
    )
  }

  // In source view the formatting buttons do not apply: the strip names the mode, and the pinned group keeps the Source toggle and Contents.
  const barGroups = noteToolbarLayout.bar
    .map((ids) => ids.map((id) => renderItem(id, 'bar')).filter((node) => node !== null))
    .filter((nodes) => nodes.length > 0)
  const pinned = noteToolbarLayout['bar-pinned'].flat().filter((id) => !sourceMode || id === 'source-toggle' || id === 'contents')

  return (
    <>
      {sourceMode ? <span className="markdown-toolbar-source-title">Markdown source</span> : (
        <div ref={toolbarRef} className="markdown-toolbar" data-platform={platform} role="toolbar" aria-label="Markdown formatting toolbar">
          <div className="markdown-toolbar-primary">
            {barGroups.map((nodes, index) => (
              <div key={index} className="markdown-toolbar-group" data-group={index}>
                {index > 0 ? <span className="markdown-toolbar-separator" aria-hidden="true" /> : null}
                {nodes}
              </div>
            ))}
          </div>
          {sharedLayers}
        </div>
      )}
      {/* Pinned at the end, outside the scrolling buttons: always in view, in either view mode. */}
      <div className="markdown-toolbar-pinned">
        {pinned.map((id) => renderItem(id, 'bar'))}
      </div>
    </>
  )
}

export function MarkdownBodyEditor({
  value,
  valueRevision,
  valueHash,
  explicitReloadToken,
  vaultPath,
  noteId,
  disabled = false,
  ariaLabel = 'Body',
  placeholder = 'Start writing…',
  searchObjectReferences,
  onOpenObjectReference,
  objectReferenceLabel,
  onAttachFile,
  onChatSelection,
  adoptMissingImage,
  onPromoteCheckbox,
  onUndoPromotedTask,
  missingTaskIds,
  linkedTaskLines,
  onRenameLinkedTask,
  onToggleLinkedTask,
  autoFocusOnMount = false,
  onAutoFocusConsumed,
  onChange,
  onBlur,
  onError,
  chrome = 'toolbar',
  renameTarget = false,
  titleAccessory,
  renderDictation,
  commandsRef,
  panelId,
  highlightLine,
  onViewModeChange,
}: MarkdownBodyEditorProps) {
  const deviceClass = useDeviceClass()
  const notesChrome = chrome === 'notes'
  const noteToolbar = useNoteEditorToolbar()
  const realmRef = useRef<{ pub: (node: typeof viewMode$, value: ViewMode) => void } | null>(null)
  const onViewModeChangeRef = useRef(onViewModeChange)
  useEffect(() => { onViewModeChangeRef.current = onViewModeChange })
  const editorInstanceId = useId().replace(/[^a-zA-Z0-9_-]/gu, '')
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null)
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<string>>(() => new Set())
  const [titleAccessoryHeight, setTitleAccessoryHeight] = useState(0)
  // The document this editor shows. A mounting editor always starts from the parent's value:
  // the parent's draft holds every edit this editor committed (an unmount flushes the pending
  // one), and with no draft the value is the file. No module-level copy of an earlier mount's
  // text is restored, so a body that changed on disk while the panel was unmounted is never
  // replaced by (and autosaved over with) the text shown before.
  const draftCacheKey = useMemo(() => markdownDocumentKey(vaultPath, noteId), [noteId, vaultPath])
  const initialMarkdown = value
  const initialRevision = valueRevision ?? 0
  const initialHash = valueHash ?? markdownContentHash(initialMarkdown)
  const editorRef = useRef<MDXEditorMethods | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  // A11-10: the note body is a multiline text area (MDXEditor's root has no aria-multiline,
  // so VoiceOver reported a one-line field). Lexical remounts nodes as the note changes, so an
  // observer keeps the editor's own elements named: each table cell editor is a "Table cell"
  // text box, and a checklist (Lexical's <li role="checkbox"> items) is a group, not a list.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const name = () => {
      root.querySelector('.markdown-body-content')?.setAttribute('aria-multiline', 'true')
      for (const cell of root.querySelectorAll<HTMLElement>('.markdown-body-content [contenteditable][role="textbox"]:not([aria-label]):not([aria-labelledby])')) cell.setAttribute('aria-label', 'Table cell')
      for (const item of root.querySelectorAll<HTMLElement>('.markdown-body-content li[role="checkbox"]')) {
        const list = item.parentElement
        if (!list || list.hasAttribute('role') || (list.tagName !== 'UL' && list.tagName !== 'OL')) continue
        list.setAttribute('role', 'group')
        list.setAttribute('aria-label', 'Checklist')
      }
    }
    name()
    const observer = new MutationObserver(name)
    observer.observe(root, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])

  // Lexical focuses a checklist item when its box is clicked (so arrows and Space can move between
  // and toggle items). After a click that focus must not draw the keyboard ring around the item;
  // the item is focused again without it. Arrow keys between items still show the ring.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    let refocusing = false
    const onFocusIn = (event: FocusEvent) => {
      const item = event.target
      if (refocusing || !(item instanceof HTMLElement) || !item.matches('li[role="checkbox"]') || lastInputWasKey() || !item.matches(':focus-visible')) return
      refocusing = true
      try {
        item.blur()
        item.focus({ focusVisible: false, preventScroll: true })
      } finally {
        refocusing = false
      }
    }
    root.addEventListener('focusin', onFocusIn)
    return () => root.removeEventListener('focusin', onFocusIn)
  }, [])
  const clearImageEditActionRef = useRef<(reason: string, details?: Record<string, unknown>) => void>(() => undefined)
  const updateActiveHeadingFromDomRef = useRef<() => void>(() => undefined)
  const onChangeRef = useRef(onChange)
  const onErrorRef = useRef(onError)
  const onOpenObjectReferenceRef = useRef(onOpenObjectReference)
  const adoptMissingImageRef = useRef(adoptMissingImage)
  const lastMarkdownRef = useRef(initialMarkdown)
  const vaultPathRef = useRef(vaultPath)
  /** Remote image addresses an image node asked for before their file was cached. */
  const remoteImagesAwaitingCacheRef = useRef(new Set<string>())
  /** Caches the image addresses a local edit added (set after render; SEC-2). */
  const cacheInsertedRemoteImagesRef = useRef<(previous: string, next: string) => void>(() => undefined)
  const localRevisionRef = useRef(initialRevision)
  const localMarkdownHashRef = useRef(initialHash)
  const lastAcceptedExternalRevisionRef = useRef(valueRevision ?? initialRevision)
  const lastAcceptedExternalHashRef = useRef(valueHash ?? markdownContentHash(value))
  const lastExplicitReloadTokenRef = useRef(explicitReloadToken)
  const lastDraftCacheKeyRef = useRef(draftCacheKey)
  const initialMarkdownRef = useRef(initialMarkdown)
  // MDXEditor freezes tablePipeAlign when its realm is created (the table plugin
  // has no update), and a note editor often mounts before the body arrives, so
  // export keeps the padded default. Remember the loaded note's style and restyle
  // on the way out (markdownTables.ts).
  const loadedTableStyleRef = useRef(markdownTableStyle(initialMarkdown))
  const imageObjectUrlsRef = useRef(new Map<string, string>())
  const imageMarkdownSourceByUrlRef = useRef(new Map<string, string>())
  const lastProbePointerRef = useRef<MarkdownInputProbePointer | null>(null)
  const missingInputTimerRef = useRef<number | null>(null)
  const suppressTransientPopupsUntilRef = useRef(0)
  const pendingMarkdownCommitRef = useRef<{ markdown: string; metadata: MarkdownBodyEditorChangeMetadata } | null>(null)
  const pendingMarkdownTimerRef = useRef<number | null>(null)
  const pendingParentMarkdownAckRef = useRef<{ noteId?: string; markdown: string; revision: number; hash: string } | null>(null)
  const pendingProgrammaticMarkdownRef = useRef<{ noteId?: string; previous: string; expected: string; revision: number; hash: string } | null>(null)
  const lastLocalMarkdownCommitRef = useRef<{ noteId?: string; markdown: string; revision: number; hash: string; at: number } | null>(null)
  // NF3: only a user edit can produce a save. Set by the user's own input on this editor (keys,
  // typing, paste, cut, drop, pointer); a load or the editor's first normalize pass is never a change.
  const userInputSinceLoadRef = useRef(false)
  const linkActionCloseTimerRef = useRef<number | null>(null)
  const linkActionPopoverHoveredRef = useRef(false)
  const imageActionCloseTimerRef = useRef<number | null>(null)
  const [imageAction, setImageAction] = useState<ImageActionState | null>(null)
  const [imageEditAction, setImageEditAction] = useState<ImageEditState | null>(null)
  const [pendingImageDelete, setPendingImageDelete] = useState<ImageActionState | null>(null)
  const [linkAction, setLinkAction] = useState<LinkActionState | null>(null)
  const [selectionAction, setSelectionAction] = useState<SelectionActionState | null>(null)
  const [checkboxAction, setCheckboxAction] = useState<CheckboxActionState | null>(null)
  const checkboxActionCloseTimerRef = useRef<number | null>(null)
  const [checklistContextMenu, setChecklistContextMenu] = useState<ChecklistContextMenuState | null>(null)
  const [objectLinkSearch, setObjectLinkSearch] = useState<ObjectLinkSearchState | null>(null)
  const lexicalEditorRef = useRef<LexicalEditor | null>(null)
  useEffect(() => {
    if (!panelId) return undefined
    return registerNoteFindController(panelId, createNoteFindController(lexicalEditorRef))
  }, [panelId])
  const objectLinkSearchRef = useRef(objectLinkSearch)
  objectLinkSearchRef.current = objectLinkSearch
  const detectObjectLinkTriggerRef = useRef<() => void>(() => undefined)
  const [expandedImage, setExpandedImage] = useState<{ src: string; label: string } | null>(null)
  const [expandedImageStyle, setExpandedImageStyle] = useState<CSSProperties>({})
  const objectLinkPicker = useObjectPickerSearch(searchObjectReferences, objectLinkSearch?.query ?? null, 'objectLink', noteId)
  const objectLinkResults = objectLinkPicker.results
  const objectLinkKeys = useComboboxKeys({
    items: objectLinkPicker.results,
    open: (objectLinkSearch?.query ?? null) !== null,
    search: { query: objectLinkSearch?.query ?? null, ...objectLinkPicker },
    onChoose: (option) => chooseObjectLinkResult(option),
    onClose: () => dismissObjectLinkSearch(),
  })
  // The `[[` query Escape closed: the trigger stays closed for it until the query changes (the
  // key-up after Escape would find the same `[[query` before the caret and open it again).
  const dismissedObjectLinkQueryRef = useRef<string | null>(null)
  // The note body drives the caret `[[` picker's list: while it is open, the Lexical root names the
  // list and its highlighted row (aria-controls, aria-activedescendant) from the combobox owner.
  const objectLinkControls = objectLinkSearch ? objectLinkKeys.fieldProps['aria-controls'] : undefined
  const objectLinkActive = objectLinkSearch ? objectLinkKeys.fieldProps['aria-activedescendant'] : undefined
  useEffect(() => {
    const field = rootRef.current?.querySelector('.markdown-body-content')
    applyComboboxFieldAttributes(field, objectLinkControls === undefined ? null : { 'aria-controls': objectLinkControls, 'aria-activedescendant': objectLinkActive })
  }, [objectLinkActive, objectLinkControls])
  const [editorMarkdown, setEditorMarkdown] = useState(initialMarkdown)
  // Write the note back with the markers it already uses (`-` vs `*`, `_` vs `*`, …);
  // the serializer options only change when the detected style does.
  const markdownStyleKey = useMemo(() => JSON.stringify(detectMarkdownStyle(value ?? '')), [value])
  const toMarkdownOptions = useMemo(() => markdownEditorToMarkdownOptionsForStyle(decodeJsonOrThrow(markdownStyleKey, isMarkdownStyle)), [markdownStyleKey])
  const headings = useMemo(() => parseNoteHeadings(editorMarkdown), [editorMarkdown])
  const scrollToHeadingRef = useRef<(heading: NoteHeading) => void>(() => undefined)
  const [activeHeadingId, setActiveHeadingId] = useState('')
  const visibleActiveHeadingId = headings.some((heading) => heading.id === activeHeadingId)
    ? activeHeadingId
    : headings[0]?.id ?? ''
  const recordImageActionDiagnostic = useCallback((event: string, details: Record<string, unknown> = {}) => {
    recordRuntimeDiagnostic({
      category: 'markdown-image-actions',
      event,
      details: {
        noteId,
        disabled,
        markdown: markdownDiagnosticSummary(lastMarkdownRef.current),
        imageAction: imageActionDiagnosticDetails(imageAction),
        imageEditAction: imageActionDiagnosticDetails(imageEditAction),
        activeElement: markdownProbeElementDetails(document.activeElement),
        ...details,
      },
    })
  }, [disabled, imageAction, imageEditAction, noteId])
  useEffect(() => {
    if (!imageAction && !imageEditAction && !pendingImageDelete && !expandedImage) return

    function imagePopoverEventDetails(event: globalThis.MouseEvent | globalThis.PointerEvent) {
      const pointTarget = typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(event.clientX, event.clientY)
        : null
      const layers = Array.from(document.querySelectorAll(
        '.markdown-image-actions, .markdown-image-delete-popover, .markdown-image-edit-popover, .asset-preview-overlay',
      )).map((layer) => elementRectDiagnosticDetails(layer))
      const path = typeof event.composedPath === 'function'
        ? event.composedPath().slice(0, 10).map((entry) => markdownProbeElementDetails(entry instanceof Element ? entry : null))
        : []
      const targetElement = event.target instanceof Element ? event.target : null
      const pointElement = pointTarget instanceof Element ? pointTarget : null
      return {
        eventType: event.type,
        clientX: Math.round(event.clientX),
        clientY: Math.round(event.clientY),
        button: event.button,
        pointerType: 'pointerType' in event ? event.pointerType : undefined,
        target: markdownProbeElementDetails(event.target),
        pointTarget: markdownProbeElementDetails(pointTarget),
        targetImageActionButton: markdownProbeElementDetails(targetElement?.closest('button')),
        pointImageActionButton: markdownProbeElementDetails(pointElement?.closest('button')),
        targetInsideImageLayer: targetElement ? Boolean(targetElement.closest('.markdown-image-actions, .markdown-image-delete-popover, .markdown-image-edit-popover, .asset-preview-overlay')) : false,
        pointInsideImageLayer: pointElement ? Boolean(pointElement.closest('.markdown-image-actions, .markdown-image-delete-popover, .markdown-image-edit-popover, .asset-preview-overlay')) : false,
        layers,
        path,
      }
    }

    function recordDocumentImageActionEvent(event: globalThis.MouseEvent | globalThis.PointerEvent) {
      recordImageActionDiagnostic('source_event_capture', imagePopoverEventDetails(event))
    }

    const eventOptions = { capture: true } as const
    document.addEventListener('pointerdown', recordDocumentImageActionEvent, eventOptions)
    document.addEventListener('pointerup', recordDocumentImageActionEvent, eventOptions)
    document.addEventListener('click', recordDocumentImageActionEvent, eventOptions)
    document.addEventListener('mousedown', recordDocumentImageActionEvent, eventOptions)
    document.addEventListener('mouseup', recordDocumentImageActionEvent, eventOptions)
    return () => {
      document.removeEventListener('pointerdown', recordDocumentImageActionEvent, eventOptions)
      document.removeEventListener('pointerup', recordDocumentImageActionEvent, eventOptions)
      document.removeEventListener('click', recordDocumentImageActionEvent, eventOptions)
      document.removeEventListener('mousedown', recordDocumentImageActionEvent, eventOptions)
      document.removeEventListener('mouseup', recordDocumentImageActionEvent, eventOptions)
    }
  }, [expandedImage, imageAction, imageEditAction, pendingImageDelete, recordImageActionDiagnostic])
  const recordLinkActionDiagnostic = useCallback((event: string, details: Record<string, unknown> = {}) => {
    recordRuntimeDiagnostic({
      category: 'markdown-link-actions',
      event,
      details: {
        noteId,
        disabled,
        markdown: markdownDiagnosticSummary(lastMarkdownRef.current),
        linkAction: linkActionDiagnosticDetails(linkAction),
        activeElement: markdownProbeElementDetails(document.activeElement),
        ...details,
      },
    })
  }, [disabled, linkAction, noteId])
  const markdownStateDiagnostic = useCallback(() => {
    const editorMarkdown = editorRef.current?.getMarkdown?.()
    const incomingHash = valueHash ?? markdownContentHash(value)
    return {
      prop: {
        ...markdownDiagnosticDetails(value),
        revision: valueRevision ?? null,
        hash: incomingHash,
      },
      lastAccepted: markdownDiagnosticDetails(lastMarkdownRef.current),
      localRevision: localRevisionRef.current,
      localHash: localMarkdownHashRef.current,
      lastAcceptedExternalRevision: lastAcceptedExternalRevisionRef.current,
      lastAcceptedExternalHash: lastAcceptedExternalHashRef.current,
      editor: typeof editorMarkdown === 'string' ? markdownDiagnosticDetails(normalizeVaultMarkdown(editorMarkdown)) : null,
      pendingCommit: pendingMarkdownCommitRef.current ? {
        ...markdownDiagnosticDetails(pendingMarkdownCommitRef.current.markdown),
        revision: pendingMarkdownCommitRef.current.metadata.revision,
        source: pendingMarkdownCommitRef.current.metadata.source,
      } : null,
      pendingParentAck: pendingParentMarkdownAckRef.current ? {
        noteId: pendingParentMarkdownAckRef.current.noteId,
        revision: pendingParentMarkdownAckRef.current.revision,
        hash: pendingParentMarkdownAckRef.current.hash,
        markdown: markdownDiagnosticDetails(pendingParentMarkdownAckRef.current.markdown),
      } : null,
      lastLocalCommit: lastLocalMarkdownCommitRef.current ? {
        noteId: lastLocalMarkdownCommitRef.current.noteId,
        revision: lastLocalMarkdownCommitRef.current.revision,
        hash: lastLocalMarkdownCommitRef.current.hash,
        ageMs: nowMs() - lastLocalMarkdownCommitRef.current.at,
        markdown: markdownDiagnosticDetails(lastLocalMarkdownCommitRef.current.markdown),
      } : null,
      pendingProgrammatic: pendingProgrammaticMarkdownRef.current ? {
        noteId: pendingProgrammaticMarkdownRef.current.noteId,
        revision: pendingProgrammaticMarkdownRef.current.revision,
        hash: pendingProgrammaticMarkdownRef.current.hash,
        previous: markdownDiagnosticDetails(pendingProgrammaticMarkdownRef.current.previous),
        expected: markdownDiagnosticDetails(pendingProgrammaticMarkdownRef.current.expected),
      } : null,
    }
  }, [value, valueHash, valueRevision])
  useEffect(() => {
    if (!linkAction) return

    function linkPopoverEventDetails(event: globalThis.MouseEvent | globalThis.PointerEvent) {
      const pointTarget = typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(event.clientX, event.clientY)
        : null
      const popovers = Array.from(document.querySelectorAll('.markdown-link-action-popover'))
        .map((popover) => elementRectDiagnosticDetails(popover))
      const path = typeof event.composedPath === 'function'
        ? event.composedPath().slice(0, 8).map((entry) => markdownProbeElementDetails(entry instanceof Element ? entry : null))
        : []
      return {
        eventType: event.type,
        clientX: Math.round(event.clientX),
        clientY: Math.round(event.clientY),
        button: event.button,
        pointerType: 'pointerType' in event ? event.pointerType : undefined,
        target: markdownProbeElementDetails(event.target),
        pointTarget: markdownProbeElementDetails(pointTarget),
        targetInsideLinkPopover: event.target instanceof Element && Boolean(event.target.closest('.markdown-link-action-popover')),
        pointInsideLinkPopover: pointTarget instanceof Element && Boolean(pointTarget.closest('.markdown-link-action-popover')),
        popoverHovered: linkActionPopoverHoveredRef.current,
        popovers,
        path,
      }
    }

    function recordDocumentLinkPopoverPointer(event: globalThis.MouseEvent | globalThis.PointerEvent) {
      recordLinkActionDiagnostic('source_event_capture', linkPopoverEventDetails(event))
    }

    const eventOptions = { capture: true } as const
    document.addEventListener('pointerdown', recordDocumentLinkPopoverPointer, eventOptions)
    document.addEventListener('pointerup', recordDocumentLinkPopoverPointer, eventOptions)
    document.addEventListener('click', recordDocumentLinkPopoverPointer, eventOptions)
    document.addEventListener('mousedown', recordDocumentLinkPopoverPointer, eventOptions)
    document.addEventListener('mouseup', recordDocumentLinkPopoverPointer, eventOptions)
    return () => {
      document.removeEventListener('pointerdown', recordDocumentLinkPopoverPointer, eventOptions)
      document.removeEventListener('pointerup', recordDocumentLinkPopoverPointer, eventOptions)
      document.removeEventListener('click', recordDocumentLinkPopoverPointer, eventOptions)
      document.removeEventListener('mousedown', recordDocumentLinkPopoverPointer, eventOptions)
      document.removeEventListener('mouseup', recordDocumentLinkPopoverPointer, eventOptions)
    }
  }, [linkAction, recordLinkActionDiagnostic])
  const onPromoteCheckboxRef = useRef(onPromoteCheckbox)
  const onUndoPromotedTaskRef = useRef(onUndoPromotedTask)
  const missingTaskIdsRef = useRef(missingTaskIds)
  /** Task ids this editor's Promote created. Undo of that link deletes the task (TIN9). */
  const promotedTaskIdsRef = useRef(new Set<string>())
  /** Markdown before an Undo command, so the historic update can see the link it dropped. */
  const pendingUndoMarkdownRef = useRef<string | null>(null)
  useEffect(() => {
    onChangeRef.current = onChange
    onErrorRef.current = onError
    onOpenObjectReferenceRef.current = onOpenObjectReference
    onPromoteCheckboxRef.current = onPromoteCheckbox
    onUndoPromotedTaskRef.current = onUndoPromotedTask
    adoptMissingImageRef.current = adoptMissingImage
    missingTaskIdsRef.current = missingTaskIds
  }, [adoptMissingImage, missingTaskIds, onChange, onError, onOpenObjectReference, onPromoteCheckbox, onUndoPromotedTask])

  const linkedTaskLinesRef = useRef(linkedTaskLines)
  const onRenameLinkedTaskRef = useRef(onRenameLinkedTask)
  const onToggleLinkedTaskRef = useRef(onToggleLinkedTask)
  const highlightLineRef = useRef(highlightLine)
  highlightLineRef.current = highlightLine
  const scrolledBacklinkLineRef = useRef<number | undefined>(undefined)
  const paintTaskRowsRef = useRef(() => {})
  paintTaskRowsRef.current = () => {
    const root = rootRef.current
    if (!root) return
    stampMarkdownObjectIdentities(lexicalEditorRef.current)
    paintLinkedTaskRows(root, {
      markdown: lastMarkdownRef.current,
      lines: linkedTaskLinesRef.current,
      missingTaskIds: missingTaskIdsRef.current,
      onRename: (taskId, name) => onRenameLinkedTaskRef.current?.(taskId, name),
    })
    const line = highlightLineRef.current
    const marked = paintNoteBacklinkLine(root, lastMarkdownRef.current, line)
    if (line === undefined) scrolledBacklinkLineRef.current = undefined
    else if (marked && scrolledBacklinkLineRef.current !== line) {
      marked.scrollIntoView({ block: 'center' })
      scrolledBacklinkLineRef.current = line
    }
  }
  useEffect(() => {
    linkedTaskLinesRef.current = linkedTaskLines
    onRenameLinkedTaskRef.current = onRenameLinkedTask
    onToggleLinkedTaskRef.current = onToggleLinkedTask
  })
  // TIN5 Missing and TIN7 live task rows. The editor re-renders lines outside React, so the
  // marks follow its DOM. Object ids are stamped from the lexical URL, never recovered by text.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const mark = () => paintTaskRowsRef.current()
    mark()
    const editor = lexicalEditorRef.current
    const unregister = typeof editor?.registerUpdateListener === 'function' ? editor.registerUpdateListener(() => mark()) : undefined
    const observer = new MutationObserver(mark)
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    const onPointerDown = (event: PointerEvent) => {
      const taskId = taskRowToggleTarget(event)
      if (!taskId) return
      event.preventDefault()
      event.stopPropagation()
      onToggleLinkedTaskRef.current?.(taskId)
    }
    root.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      unregister?.()
      observer.disconnect()
      root.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [highlightLine, linkedTaskLines, missingTaskIds, noteId])

  const clearPendingLinkActionClose = useCallback(() => {
    if (linkActionCloseTimerRef.current === null) return
    window.clearTimeout(linkActionCloseTimerRef.current)
    linkActionCloseTimerRef.current = null
  }, [])

  const linkActionPopoverIsInteractive = useCallback(() => {
    if (linkActionPopoverHoveredRef.current) return true
    const activeElement = document.activeElement
    return activeElement instanceof HTMLElement && Boolean(activeElement.closest('.markdown-link-action-popover'))
  }, [])

  const scheduleLinkActionClose = useCallback(() => {
    clearPendingLinkActionClose()
    recordLinkActionDiagnostic('close_scheduled')
    linkActionCloseTimerRef.current = window.setTimeout(() => {
      recordLinkActionDiagnostic('close_timer_fired')
      setLinkAction((current) => {
        if (current && linkActionPopoverIsInteractive()) {
          recordLinkActionDiagnostic('close_timer_preserved_popover')
          return current
        }
        if (current?.editing) {
          recordLinkActionDiagnostic('close_timer_preserved_edit')
          return current
        }
        return null
      })
      linkActionCloseTimerRef.current = null
    }, 350)
  }, [clearPendingLinkActionClose, linkActionPopoverIsInteractive, recordLinkActionDiagnostic])

  useEffect(() => () => clearPendingLinkActionClose(), [clearPendingLinkActionClose])

  const clearPendingImageActionClose = useCallback(() => {
    if (imageActionCloseTimerRef.current === null) return
    window.clearTimeout(imageActionCloseTimerRef.current)
    imageActionCloseTimerRef.current = null
  }, [])

  const scheduleImageActionClose = useCallback(() => {
    clearPendingImageActionClose()
    recordImageActionDiagnostic('close_scheduled')
    imageActionCloseTimerRef.current = window.setTimeout(() => {
      recordImageActionDiagnostic('close_timer_fired')
      setImageAction(null)
      imageActionCloseTimerRef.current = null
    }, 350)
  }, [clearPendingImageActionClose, recordImageActionDiagnostic])

  function clearImageEditAction(reason: string, details: Record<string, unknown> = {}) {
    recordImageActionDiagnostic('edit_popover_cleared', {
      reason,
      ...details,
      state: markdownStateDiagnostic(),
    })
    setImageEditAction(null)
  }
  clearImageEditActionRef.current = clearImageEditAction

  useEffect(() => () => clearPendingImageActionClose(), [clearPendingImageActionClose])

  const clearPendingMarkdownCommit = useCallback(() => {
    pendingMarkdownCommitRef.current = null
    if (pendingMarkdownTimerRef.current !== null) {
      window.clearTimeout(pendingMarkdownTimerRef.current)
      pendingMarkdownTimerRef.current = null
    }
  }, [])

  const markLocalMarkdownChange = useCallback((markdown: string, options: { source?: MarkdownBodyEditorChangeSource } = {}) => {
    const previousRevision = localRevisionRef.current
    const previousHash = localMarkdownHashRef.current
    const nextRevision = previousRevision + 1
    const nextHash = markdownContentHash(markdown)
    // An image address the user just put in the note is downloaded and cached now (SEC-2).
    if (options.source === 'typing' || options.source === 'toolbar' || options.source === 'popover') cacheInsertedRemoteImagesRef.current(lastMarkdownRef.current, markdown)
    lastMarkdownRef.current = markdown
    localRevisionRef.current = nextRevision
    localMarkdownHashRef.current = nextHash
    setEditorMarkdown((current) => current === markdown ? current : markdown)
    const now = nowMs()
    const metadata: MarkdownBodyEditorChangeMetadata = {
      noteId,
      revision: nextRevision,
      previousRevision,
      hash: nextHash,
      previousHash,
      source: options.source ?? 'programmatic',
    }
    pendingParentMarkdownAckRef.current = { noteId, markdown, revision: nextRevision, hash: nextHash }
    lastLocalMarkdownCommitRef.current = { noteId, markdown, revision: nextRevision, hash: nextHash, at: now }
    return metadata
  }, [noteId])

  /** Commits the debounced typing now; true when there was some. */
  const flushPendingMarkdownChange = useCallback((): boolean => {
    if (pendingMarkdownTimerRef.current !== null) {
      window.clearTimeout(pendingMarkdownTimerRef.current)
      pendingMarkdownTimerRef.current = null
    }
    const pending = pendingMarkdownCommitRef.current
    if (pending === null) return false
    pendingMarkdownCommitRef.current = null
    onChangeRef.current(pending.markdown, pending.metadata)
    return true
  }, [])

  // Every save path (save-all, a save before close) commits this editor's typing first.
  useEffect(() => registerPendingEditorCommit(vaultPath, noteId, flushPendingMarkdownChange), [flushPendingMarkdownChange, noteId, vaultPath])

  const scheduleMarkdownChangeCommit = useCallback((markdown: string, metadata: MarkdownBodyEditorChangeMetadata) => {
    pendingMarkdownCommitRef.current = { markdown, metadata }
    if (pendingMarkdownTimerRef.current !== null) window.clearTimeout(pendingMarkdownTimerRef.current)
    pendingMarkdownTimerRef.current = window.setTimeout(() => {
      pendingMarkdownTimerRef.current = null
      const pending = pendingMarkdownCommitRef.current
      if (pending === null) return
      pendingMarkdownCommitRef.current = null
      onChangeRef.current(pending.markdown, pending.metadata)
    }, markdownCommitDelayMs(markdown.length))
  }, [])

  useEffect(() => () => {
    flushPendingMarkdownChange()
  }, [flushPendingMarkdownChange])

  useEffect(() => {
    userInputSinceLoadRef.current = false
  }, [draftCacheKey])

  const markUserInput = useCallback(() => {
    userInputSinceLoadRef.current = true
  }, [])

  useEffect(() => {
    const urls = imageObjectUrlsRef.current
    const sources = imageMarkdownSourceByUrlRef.current
    return () => {
      for (const url of urls.values()) URL.revokeObjectURL(url)
      urls.clear()
      sources.clear()
    }
  }, [vaultPath, noteId])

  useEffect(() => {
    const shouldSuppressTransientPopups = () => nowMs() < suppressTransientPopupsUntilRef.current
    syncMarkdownPopupChrome(document, { suppressTransientPopups: shouldSuppressTransientPopups() })
    const observer = new MutationObserver(() => {
      syncMarkdownPopupChrome(document, { suppressTransientPopups: shouldSuppressTransientPopups() })
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const incomingHash = valueHash ?? markdownContentHash(value)
    const incomingRevision = valueRevision ?? lastAcceptedExternalRevisionRef.current
    const explicitReload = explicitReloadToken !== undefined && explicitReloadToken !== lastExplicitReloadTokenRef.current
    const documentChanged = draftCacheKey !== lastDraftCacheKeyRef.current
    const currentRevision = localRevisionRef.current
    const currentHash = localMarkdownHashRef.current

    const reemitCurrentMarkdown = () => {
      const metadata: MarkdownBodyEditorChangeMetadata = {
        noteId,
        revision: localRevisionRef.current,
        previousRevision: localRevisionRef.current,
        hash: localMarkdownHashRef.current,
        previousHash: localMarkdownHashRef.current,
        source: 'programmatic',
      }
      window.queueMicrotask(() => {
        onChangeRef.current(lastMarkdownRef.current, metadata)
      })
    }

    if (value === lastMarkdownRef.current && incomingHash === localMarkdownHashRef.current) {
      lastAcceptedExternalRevisionRef.current = Math.max(lastAcceptedExternalRevisionRef.current, incomingRevision)
      lastAcceptedExternalHashRef.current = incomingHash
      if (pendingParentMarkdownAckRef.current?.noteId === noteId && pendingParentMarkdownAckRef.current.hash === incomingHash) {
        pendingParentMarkdownAckRef.current = null
      }
      if (lastLocalMarkdownCommitRef.current?.noteId === noteId && lastLocalMarkdownCommitRef.current.hash === incomingHash) {
        lastLocalMarkdownCommitRef.current = null
      }
      if (pendingProgrammaticMarkdownRef.current?.noteId === noteId && pendingProgrammaticMarkdownRef.current.hash === incomingHash) {
        pendingProgrammaticMarkdownRef.current = null
      }
      // Already showing this value: an explicit reload or a document switch to it is done.
      lastDraftCacheKeyRef.current = draftCacheKey
      lastExplicitReloadTokenRef.current = explicitReloadToken
      // Same text can still be a different note, or a discard that landed on the text already shown.
      // Lexical's history must not undo back into the previous document.
      if (explicitReload || documentChanged) lexicalEditorRef.current?.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
      return
    }

    const shouldApplyExternal = explicitReload
      || documentChanged
      || incomingRevision > currentRevision
      || (incomingRevision === currentRevision && incomingHash === currentHash)

    if (!shouldApplyExternal) {
      recordRuntimeDiagnostic({
        category: 'markdown-editor',
        event: 'external_value_ignored_stale_revision',
        details: {
          noteId,
          explicitReload,
          documentChanged,
          incomingRevision,
          incomingHash,
          localRevision: currentRevision,
          localHash: currentHash,
          incoming: markdownDiagnosticDetails(value),
          local: markdownDiagnosticDetails(lastMarkdownRef.current),
          state: markdownStateDiagnostic(),
        },
      })
      reemitCurrentMarkdown()
      return
    }

    recordRuntimeDiagnostic({
      category: 'markdown-editor',
      event: explicitReload ? 'external_value_applied_explicit_reload' : 'external_value_applied_revision',
      details: {
        noteId,
        explicitReload,
        documentChanged,
        incomingRevision,
        incomingHash,
        previousRevision: currentRevision,
        previousHash: currentHash,
        incoming: markdownDiagnosticDetails(value),
        previous: markdownDiagnosticDetails(lastMarkdownRef.current),
        state: markdownStateDiagnostic(),
      },
    })
    lastDraftCacheKeyRef.current = draftCacheKey
    lastExplicitReloadTokenRef.current = explicitReloadToken
    lastAcceptedExternalRevisionRef.current = incomingRevision
    lastAcceptedExternalHashRef.current = incomingHash
    localRevisionRef.current = Math.max(currentRevision, incomingRevision)
    localMarkdownHashRef.current = incomingHash
    lastMarkdownRef.current = value
    loadedTableStyleRef.current = markdownTableStyle(value)
    pendingParentMarkdownAckRef.current = null
    pendingProgrammaticMarkdownRef.current = null
    lastLocalMarkdownCommitRef.current = null
    clearPendingMarkdownCommit()
    setEditorMarkdown(value)
    editorRef.current?.setMarkdown(value)
    // setMarkdown records a Lexical history entry. Drop it, and every entry from the note this
    // replaced, so Undo cannot write the discarded or previous note back and autosave it.
    lexicalEditorRef.current?.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
  }, [clearPendingMarkdownCommit, draftCacheKey, explicitReloadToken, markdownStateDiagnostic, noteId, value, valueHash, valueRevision])

  useEffect(() => {
    if (!autoFocusOnMount || disabled) return undefined
    const frame = window.requestAnimationFrame(() => {
      recordRuntimeDiagnostic({
        category: 'markdown-editor',
        event: 'autofocus_after_lazy_mount',
        details: { noteId },
      })
      editorRef.current?.focus()
      onAutoFocusConsumed?.()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [autoFocusOnMount, disabled, noteId, onAutoFocusConsumed])

  useEffect(() => {
    if (isDesktopDeviceClass(deviceClass)) return undefined
    const root = rootRef.current
    if (!root) return undefined

    function clearMissingInputTimer() {
      if (missingInputTimerRef.current === null) return
      window.clearTimeout(missingInputTimerRef.current)
      missingInputTimerRef.current = null
    }

    function recordProbe(event: string, details: Record<string, unknown>) {
      recordRuntimeDiagnostic({
        category: 'markdown-input',
        event,
        details: {
          deviceClass,
          noteId,
          disabled,
          valueLength: lastMarkdownRef.current.length,
          ...details,
        },
      })
    }

    function handlePointerDown(event: PointerEvent) {
      const pointerType = event.pointerType || 'unknown'
      lastProbePointerRef.current = {
        at: nowMs(),
        pointerType,
        target: markdownProbeElementDetails(event.target),
      }
      clearMissingInputTimer()
      recordProbe('pointer_down', {
        pointerType,
        isPrimary: event.isPrimary,
        button: event.button,
        details: markdownProbeDetails(root, event.target),
      })
      missingInputTimerRef.current = window.setTimeout(() => {
        const lastPointer = lastProbePointerRef.current
        if (!lastPointer) return
        recordProbe('input_missing_after_pointer', {
          elapsedMs: nowMs() - lastPointer.at,
          pointer: lastPointer,
          details: markdownProbeDetails(root, document.activeElement),
        })
      }, 4000)
    }

    function handleFocusIn(event: FocusEvent) {
      recordProbe('focus_in', {
        details: markdownProbeDetails(root, event.target),
      })
    }

    function handleFocusOut(event: FocusEvent) {
      recordProbe('focus_out', {
        relatedTarget: markdownProbeElementDetails(event.relatedTarget),
        details: markdownProbeDetails(root, event.target),
      })
    }

    function handleBeforeInput(event: Event) {
      clearMissingInputTimer()
      const inputEvent = event as InputEvent
      recordProbe('beforeinput', {
        inputType: inputEvent.inputType,
        dataLength: inputEvent.data?.length ?? 0,
        isComposing: inputEvent.isComposing,
        pointer: lastProbePointerRef.current,
        details: markdownProbeDetails(root, event.target),
      })
    }

    function handleInput(event: Event) {
      clearMissingInputTimer()
      recordProbe('input', {
        pointer: lastProbePointerRef.current,
        details: markdownProbeDetails(root, event.target),
      })
    }

    root.addEventListener('pointerdown', handlePointerDown, true)
    root.addEventListener('focusin', handleFocusIn, true)
    root.addEventListener('focusout', handleFocusOut, true)
    root.addEventListener('beforeinput', handleBeforeInput, true)
    root.addEventListener('input', handleInput, true)
    return () => {
      clearMissingInputTimer()
      root.removeEventListener('pointerdown', handlePointerDown, true)
      root.removeEventListener('focusin', handleFocusIn, true)
      root.removeEventListener('focusout', handleFocusOut, true)
      root.removeEventListener('beforeinput', handleBeforeInput, true)
      root.removeEventListener('input', handleInput, true)
    }
  }, [deviceClass, disabled, noteId])

  useEffect(() => {
    if (headings.length === 0) return undefined
    const timeout = requestFrame(() => {
      const root = rootRef.current
      if (!root) return
      const renderedHeadings = richTextHeadingElements(root)
      for (const [index, heading] of headings.entries()) {
        renderedHeadings[index]?.setAttribute('id', heading.id)
      }
      removeEmptyHeadingAnchorLinks(root)
      updateActiveHeadingFromDomRef.current()
    })
    return () => cancelFrame(timeout)
  }, [headings, value])

  useEffect(() => {
    if (headings.length === 0) return undefined
    const root = rootRef.current
    const scrollRoot = markdownScrollRoot(root)
    const target = scrollRoot ?? window
    const handler = () => updateActiveHeadingFromDomRef.current()
    target.addEventListener('scroll', handler, { passive: true })
    window.addEventListener('resize', handler)
    return () => {
      target.removeEventListener('scroll', handler)
      window.removeEventListener('resize', handler)
    }
  }, [headings])

  const uploadImage = useCallback(async (file: File) => {
    try {
      const saved = await saveCompressedNoteImage({ file, vaultPath, noteId })
      return saved.thumbRelative
    } catch (error) {
      onErrorRef.current?.(errorMessageOr(error, 'Unable to save image.'))
      throw error
    }
  }, [noteId, vaultPath])

  const imageUrlForMarkdownSource = useCallback(async (source: string) => {
    // A remote image never loads from its address (SEC-2): it shows only from the vault's cache
    // (src/services/remoteImageCache.ts); not cached, the import visitors make it a link.
    const remote = isRemoteMarkdownImageUrl(source)
    const path = remote ? cachedRemoteImagePath(vaultPath, source) : AssetManager.markdownSourceToVaultPath(vaultPath, noteId, source)
    if (remote && !path) {
      // Drawn again once the cache has it (a rich paste whose image is downloaded after it lands).
      remoteImagesAwaitingCacheRef.current.add(source)
      return ''
    }
    if (!path) return source
    const api = platformApi()
    if (!api?.readBinaryFile) return AssetManager.fileUrlForPath(path)
    const cached = imageObjectUrlsRef.current.get(path)
    if (cached) {
      imageMarkdownSourceByUrlRef.current.set(cached, source)
      return cached
    }
    let bytes: Uint8Array
    try {
      bytes = await api.readBinaryFile(path)
    } catch (error) {
      // Not in this note's folder (pasted from another note): copied in from its note, then read.
      // best-effort: adopting a missing image is optional; the original read error is rethrown
      if (remote || !isMissingFileError(error) || !(await adoptMissingImageRef.current?.(source).catch(() => false))) throw error
      bytes = await api.readBinaryFile(path)
    }
    const url = AssetManager.objectUrlFromBytes(bytes)
    imageObjectUrlsRef.current.set(path, url)
    imageMarkdownSourceByUrlRef.current.set(url, source)
    return url
  }, [noteId, vaultPath])

  const previewImage = useCallback(async (source: string) => imageUrlForMarkdownSource(source), [imageUrlForMarkdownSource])

  // Remote images (SEC-2, src/services/remoteImageCache.ts): an opened note looks up its images' files;
  // an address a local edit adds is downloaded and cached; when the cache gains a file, each link
  // standing in for that image becomes the image, in place.
  useLayoutEffect(() => {
    vaultPathRef.current = vaultPath
    cacheInsertedRemoteImagesRef.current = (previous, next) => {
      if (disabled) return
      const before = new Set(remoteMarkdownImageUrls(previous))
      for (const url of remoteMarkdownImageUrls(next)) {
        if (before.has(url) || isRemoteImageCached(vaultPath, url) || remoteImageUrlRejection(url)) continue
        // A failure leaves the link; its Load image action says why.
        // best-effort: a remote image that fails to cache stays a link, and its Load image action says why
        void cacheRemoteImage(vaultPath, url, encodeRemoteImage).catch(() => undefined)
      }
    }
  }, [disabled, vaultPath])
  // The note's own image addresses only, each checked once (never a vault scan); a file another
  // device caches for an address already checked shows on the next app start.
  useEffect(() => {
    void findCachedRemoteImages(vaultPath, remoteMarkdownImageUrls(editorMarkdown))
  }, [editorMarkdown, vaultPath])
  const remoteImageCacheRevision = useSyncExternalStore(subscribeRemoteImageCache, remoteImageCacheVersion)
  useEffect(() => {
    const editor = lexicalEditorRef.current
    if (!editor || remoteImageCacheRevision === 0) return
    const awaiting = remoteImagesAwaitingCacheRef.current
    editor.update(() => {
      $showCachedRemoteImages((url) => isRemoteImageCached(vaultPath, url), (url) => awaiting.has(url))
    })
    for (const url of [...awaiting]) if (isRemoteImageCached(vaultPath, url)) awaiting.delete(url)
  }, [remoteImageCacheRevision, vaultPath])
  const cacheRemoteImageForInsert = useCallback(async (url: string) => {
    await cacheRemoteImage(vaultPath, url, encodeRemoteImage)
  }, [vaultPath])

  const imageActionFromPreviewSource = useCallback((previewSrc: string, rect: DOMRect = new DOMRect()): ImageActionState => {
    const markdownSrc = imageMarkdownSourceByUrlRef.current.get(previewSrc) ?? AssetManager.markdownSourceFromPreview(vaultPath, previewSrc)
    const thumbPath = AssetManager.markdownSourceToVaultPath(vaultPath, noteId, markdownSrc)
    const fullPath = AssetManager.markdownSourceToVaultPath(vaultPath, noteId, AssetManager.fullMarkdownSourceFromThumb(markdownSrc)) || AssetManager.fullImagePathFromThumbPath(thumbPath)
    return {
      previewSrc,
      markdownSrc,
      thumbPath,
      fullPath,
      rect,
    }
  }, [noteId, vaultPath])

  const expandImageAction = useCallback(async (action: ImageActionState) => {
    const panelRect = rootRef.current?.getBoundingClientRect()
    setExpandedImageStyle({
      maxWidth: panelRect ? Math.max(240, panelRect.width) : undefined,
      maxHeight: panelRect ? Math.max(240, panelRect.height) : undefined,
    })
    try {
      const src = await imageUrlForMarkdownSource(AssetManager.fullMarkdownSourceFromThumb(action.markdownSrc))
      setExpandedImage({ src, label: pathBaseName(action.markdownSrc) || 'Image' })
    } catch (error) {
      onErrorRef.current?.(errorMessageOr(error, 'Unable to load image.'))
    }
  }, [imageUrlForMarkdownSource])

  const deleteImageAction = useCallback((action: ImageActionState) => {
    const nextMarkdown = normalizeVaultMarkdown(removeMarkdownImageSource(lastMarkdownRef.current, action.markdownSrc))
    recordImageActionDiagnostic('delete_committing', {
      action: imageActionDiagnosticDetails(action),
      nextMarkdown: markdownDiagnosticDetails(nextMarkdown),
      state: markdownStateDiagnostic(),
    })
    const metadata = markLocalMarkdownChange(nextMarkdown, { source: 'popover' })
    clearPendingMarkdownCommit()
    setEditorMarkdown(nextMarkdown)
    editorRef.current?.setMarkdown(nextMarkdown)
    onChangeRef.current(nextMarkdown, metadata)
    setImageAction(null)
    clearImageEditActionRef.current('delete_image_action')
    setPendingImageDelete(null)
    setExpandedImage(null)
    // The files are not deleted here: only after this note's save is written and the
    // read model confirms no other note references them (noteAssetCleanup.ts, READ-2).
    requestNoteAssetCleanup(vaultPath, noteId, [action.thumbPath, action.fullPath].filter(Boolean))
  }, [clearPendingMarkdownCommit, markLocalMarkdownChange, markdownStateDiagnostic, noteId, recordImageActionDiagnostic, vaultPath])

  const editImageAction = useCallback((action: ImageActionState) => {
    recordRuntimeDiagnostic({
      category: 'markdown-image-actions',
      event: 'edit_popover_opened',
      details: {
        noteId,
        action: imageActionDiagnosticDetails(action),
        markdown: markdownDiagnosticSummary(lastMarkdownRef.current),
        activeElement: markdownProbeElementDetails(document.activeElement),
      },
    })
    setImageEditAction({ ...action, draftSrc: action.markdownSrc })
    setImageAction(null)
  }, [noteId])

  function saveImageEditAction(action: ImageEditState) {
    const nextSource = action.draftSrc.trim()
    recordImageActionDiagnostic('save_requested', {
      action: imageActionDiagnosticDetails(action),
      nextSource,
      state: markdownStateDiagnostic(),
    })
    if (!isEditableMarkdownImageSource(nextSource)) {
      recordImageActionDiagnostic('save_rejected_invalid_source', {
        action: imageActionDiagnosticDetails(action),
        nextSource,
        state: markdownStateDiagnostic(),
      })
      setImageEditAction({ ...action, error: 'Enter a valid image URL or relative image path.' })
      return
    }
    const next = replaceMarkdownImageSource(lastMarkdownRef.current, action.markdownSrc, nextSource)
    if (!next.replaced) {
      recordImageActionDiagnostic('save_rejected_not_found', {
        action: imageActionDiagnosticDetails(action),
        nextSource,
        state: markdownStateDiagnostic(),
      })
      setImageEditAction({ ...action, error: 'Unable to update this image.' })
      return
    }
    recordImageActionDiagnostic('save_committing', {
      action: imageActionDiagnosticDetails(action),
      nextSource,
      nextMarkdown: markdownDiagnosticDetails(next.markdown),
      state: markdownStateDiagnostic(),
    })
    commitLinkMarkdown(next.markdown)
    clearImageEditAction('save_committed', {
      action: imageActionDiagnosticDetails(action),
      nextSource,
    })
    setExpandedImage(null)
  }

  const commitLinkMarkdown = useCallback((nextMarkdown: string) => {
    const previous = lastMarkdownRef.current
    const normalized = preserveMarkdownTables(normalizeVaultMarkdown(nextMarkdown), previous)
    recordRuntimeDiagnostic({
      category: 'markdown-editor',
      event: 'programmatic_commit',
      details: {
        noteId,
        normalized: markdownDiagnosticDetails(normalized),
        state: markdownStateDiagnostic(),
      },
    })
    const metadata = markLocalMarkdownChange(normalized, { source: 'programmatic' })
    pendingProgrammaticMarkdownRef.current = { noteId, previous, expected: normalized, revision: metadata.revision, hash: metadata.hash }
    clearPendingMarkdownCommit()
    setEditorMarkdown(normalized)
    editorRef.current?.setMarkdown(normalized)
    onChangeRef.current(normalized, metadata)
  }, [clearPendingMarkdownCommit, markLocalMarkdownChange, markdownStateDiagnostic, noteId])

  // Promote is serialized with the editor's commit debounce: pending typing is
  // flushed before the item is read, and the resulting link is applied to the
  // editor's own latest markdown after the async save (never as an external
  // value that a newer local revision would reject).
  const promoteChecklistItem = useCallback(async (checkboxIndex: number, withSubItems = false) => {
    const promote = onPromoteCheckboxRef.current
    const editor = editorRef.current
    if (!promote || !editor) return
    flushPendingMarkdownChange()
    const markdown = normalizeVaultMarkdown(editor.getMarkdown() ?? '')
    const rewrite = await promote(withSubItems ? { checkboxIndex, markdown, withSubItems: true } : { checkboxIndex, markdown })
    if (typeof rewrite !== 'function' || !editorRef.current) return
    flushPendingMarkdownChange()
    const current = normalizeVaultMarkdown(editorRef.current.getMarkdown() ?? '')
    const next = rewrite(current)
    if (next !== current) {
      const taskId = addedCheckboxTaskId(current, next)
      if (taskId) promotedTaskIdsRef.current.add(taskId)
      commitLinkMarkdown(next)
    }
  }, [commitLinkMarkdown, flushPendingMarkdownChange])

  const promoteChecklistItemAtCaret = useCallback(() => {
    const lexicalEditor = lexicalEditorRef.current
    const root = rootRef.current
    if (!lexicalEditor || !root) return
    const itemKey = lexicalEditor.getEditorState().read(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return null
      let node: LexicalNode | null = selection.anchor.getNode()
      while (node) {
        const parent: LexicalNode | null = node.getParent()
        if ($isListItemNode(node) && $isListNode(parent) && parent.getListType() === 'check') return node.getKey()
        node = parent
      }
      return null
    })
    const element = itemKey ? lexicalEditor.getElementByKey(itemKey) : null
    if (!element) {
      onErrorRef.current?.('Put the cursor in a checklist item to promote it to a task.')
      return
    }
    if (checklistItemLinksLiveTask(element, lastMarkdownRef.current, missingTaskIdsRef.current)) {
      onErrorRef.current?.('This checklist item is already linked to a task.')
      return
    }
    const checkboxIndex = Array.from(root.querySelectorAll('li[role="checkbox"]')).indexOf(element)
    if (checkboxIndex >= 0) void promoteChecklistItem(checkboxIndex)
  }, [promoteChecklistItem])

  function linkActionFromElement(anchor: HTMLAnchorElement): LinkActionState {
    const renderedHref = anchor.getAttribute('href')?.trim() ?? ''
    const root = objectLinkContentRoot(anchor)
    const href = objectHrefForAnchor(anchor, lastMarkdownRef.current, root)
    const span = linkSpanForAnchor(lastMarkdownRef.current, anchor, root)
    const text = span?.text.trim() || anchor.textContent?.trim() || renderedHref
    return {
      href,
      text,
      remoteImageUrl: remoteImageLinkUrlForAnchor(anchor),
      rect: anchor.getBoundingClientRect(),
      editing: false,
      draftHref: href,
      draftText: text,
      spanStart: span?.start ?? -1,
    }
  }

  /** The address of the remote image an anchor's link stands in for, read from its Lexical node. */
  function remoteImageLinkUrlForAnchor(anchor: HTMLAnchorElement): string {
    const editor = lexicalEditorRef.current
    if (!editor) return ''
    // editor.read, not getEditorState().read: the DOM lookup needs this editor active.
    return editor.read(() => {
      const node = $getNearestNodeFromDOMNode(anchor)
      return node ? $remoteImageLinkUrl(node) || (node.getParent() ? $remoteImageLinkUrl(node.getParent()!) : '') : ''
    })
  }

  function maybeLinkAnchorFromTarget(target: EventTarget | null) {
    const element = target instanceof HTMLElement ? target : null
    // A picture inside a link is an inserted photo: its thumbnail links to the full-size file
    // (`[![Image](x_thumb.jpg)](x.jpg)`). It gets the image actions (Expand opens the full file), not
    // the link popover, which showed the editor's rewritten href (`https://x.jpg`).
    if (element?.closest('img, [data-editor-block-type="image"]')) return null
    const anchor = element?.closest<HTMLAnchorElement>('a[href]') ?? null
    const root = rootRef.current
    if (!anchor || !root?.contains(anchor)) return null
    if (anchor.closest('.mdxeditor-toolbar, .markdown-insert-popover, .markdown-link-action-popover')) return null
    if (anchor.closest(':is(h1, h2, h3, h4, h5, h6)') && isDecorativeHeadingAnchor(anchor)) return null
    return anchor
  }

  function maybeShowLinkAction(target: EventTarget | null) {
    const anchor = maybeLinkAnchorFromTarget(target)
    if (!anchor) return false
    clearPendingLinkActionClose()
    const nextAction = linkActionFromElement(anchor)
    recordLinkActionDiagnostic('show_from_target', {
      target: markdownProbeElementDetails(target),
      nextAction: linkActionDiagnosticDetails(nextAction),
    })
    setImageAction(null)
    setImageEditAction(null)
    setLinkAction(nextAction)
    return true
  }

  function openLinkAction(action: LinkActionState, event: OpenClickEvent) {
    const objectId = objectReferenceIdFromUrl(action.href)
    if (objectId) {
      removeMarkdownPopupContainers()
      onOpenObjectReferenceRef.current?.(objectId, openModeForClick(event))
      setLinkAction(null)
      return
    }
    // SEC-2: a note's link target is untrusted; only allowlisted schemes open.
    const href = safeExternalUrl(action.href)
    if (href) window.open(href, '_blank', 'noopener,noreferrer')
  }

  /** Load image: downloads and caches the image this link stands in for (SEC-2); the link then becomes it. */
  async function loadRemoteImageAction(action: LinkActionState) {
    const url = action.remoteImageUrl
    if (!url) return
    setLinkAction((current) => current ? { ...current, loadingImage: true } : current)
    try {
      await cacheRemoteImage(vaultPath, url, encodeRemoteImage)
      setLinkAction(null)
    } catch (error) {
      setLinkAction((current) => current ? { ...current, loadingImage: false } : current)
      onErrorRef.current?.(errorMessageOr(error, 'Unable to download the image.'))
    }
  }

  async function copyLinkAction(action: LinkActionState) {
    await navigator.clipboard?.writeText(action.href)
  }

  function unlinkLinkAction(action: LinkActionState) {
    const next = replaceMarkdownLinkForAction(lastMarkdownRef.current, action, (text) => text || action.text)
    if (!next.replaced) {
      onErrorRef.current?.('Unable to remove this link.')
      return
    }
    commitLinkMarkdown(next.markdown)
    setLinkAction(null)
  }

  function saveLinkAction(action: LinkActionState) {
    const url = action.draftHref.trim()
    const text = action.draftText.trim() || url
    if (!isAllowedMarkdownLinkUri(url)) {
      setLinkAction({ ...action, error: 'Enter a well-formed URL before saving the link.' })
      return
    }
    const next = replaceMarkdownLinkForAction(lastMarkdownRef.current, action, () => AssetManager.linkMarkdown(text, url))
    if (!next.replaced) {
      setLinkAction({ ...action, error: 'Unable to update this link.' })
      return
    }
    commitLinkMarkdown(next.markdown)
    setLinkAction(null)
  }

  const updateMarkdown = useCallback((markdown: string, initialMarkdownNormalize: boolean) => {
    const root = rootRef.current
    const hasEditorFocus = Boolean(root && document.activeElement && root.contains(document.activeElement))
    // The editor's first export after a load (MDXEditor flags it) is its normalized form of the
    // loaded note, at any time after mount (a lazy first open, a late image or plugin update): never
    // a change, unless the user already put input into this editor.
    if (initialMarkdownNormalize && !userInputSinceLoadRef.current) {
      if (markdown !== lastMarkdownRef.current) {
        recordRuntimeDiagnostic({
          category: 'markdown-editor',
          event: 'initial_normalize_ignored',
          details: {
            noteId,
            incoming: markdownDiagnosticDetails(markdown),
            previous: markdownDiagnosticDetails(lastMarkdownRef.current),
            focused: hasEditorFocus,
            state: markdownStateDiagnostic(),
          },
        })
      }
      return
    }
    const exported = normalizeVaultMarkdown(markdown)
    // Each table keeps the style it already had. A blank style is not forced into pipe-align.
    const normalized = preserveMarkdownTables(exported, lastMarkdownRef.current)
    if (isRenderedImageFallbackMutation(lastMarkdownRef.current, normalized)) {
      recordRuntimeDiagnostic({
        category: 'markdown-editor',
        event: 'rendered_image_fallback_ignored',
        details: {
          noteId,
          incoming: markdownDiagnosticDetails(normalized),
          previous: markdownDiagnosticDetails(lastMarkdownRef.current),
          state: markdownStateDiagnostic(),
        },
      })
      return
    }
    const pendingProgrammatic = pendingProgrammaticMarkdownRef.current
    if (pendingProgrammatic?.noteId === noteId) {
      if (normalized === pendingProgrammatic.expected) {
        pendingProgrammaticMarkdownRef.current = null
      } else if (lastMarkdownRef.current === pendingProgrammatic.expected && normalized === pendingProgrammatic.previous) {
        recordRuntimeDiagnostic({
          category: 'markdown-editor',
          event: 'programmatic_rollback_ignored',
          details: {
            noteId,
            incoming: markdownDiagnosticDetails(normalized),
            expected: markdownDiagnosticDetails(pendingProgrammatic.expected),
            previous: markdownDiagnosticDetails(pendingProgrammatic.previous),
            state: markdownStateDiagnostic(),
          },
        })
        return
      } else {
        pendingProgrammaticMarkdownRef.current = null
      }
    }
    // A later editor pass (an auto-link, a decorator) that exports the text already held is no change.
    if (normalized === lastMarkdownRef.current) return
    // A shrink beyond a typing edit (a cut, a cleared body) is a diagnostic; a backspace is not,
    // so it never hashes the whole note per keystroke (PF7).
    if (normalized.length + shrinkDiagnosticChars < lastMarkdownRef.current.length || (normalized.length === 0 && lastMarkdownRef.current.length > 0)) {
      recordRuntimeDiagnostic({
        category: 'markdown-editor',
        event: normalized.length === 0 && lastMarkdownRef.current.length > 0 ? 'editor_change_cleared' : 'editor_change_shrank',
        details: {
          noteId,
          incoming: markdownDiagnosticDetails(normalized),
          previous: markdownDiagnosticDetails(lastMarkdownRef.current),
          initialMarkdownNormalize,
          activeElement: markdownProbeElementDetails(document.activeElement),
          state: markdownStateDiagnostic(),
        },
      })
    }
    const removedLinkedTasks = deletedLinkedCheckboxTasks(lastMarkdownRef.current, normalized)
    const metadata = markLocalMarkdownChange(normalized, { source: initialMarkdownNormalize ? 'source' : 'typing' })
    if (removedLinkedTasks.length > 0) {
      publishLinkedCheckboxLineRemoved(removedLinkedTasks, () => {
        lexicalEditorRef.current?.dispatchCommand(UNDO_COMMAND, undefined)
      })
    }
    scheduleMarkdownChangeCommit(normalized, metadata)
    requestFrame(() => detectObjectLinkTriggerRef.current())
  }, [markLocalMarkdownChange, markdownStateDiagnostic, noteId, scheduleMarkdownChangeCommit])

  const insertMarkdown = useCallback(async (markdown: string) => {
    const editor = editorRef.current
    if (!editor) throw new Error('Markdown editor is not ready.')
    markUserInput()
    const beforeMarkdown = normalizeVaultMarkdown(editor.getMarkdown() ?? '')
    suppressTransientPopupsUntilRef.current = nowMs() + markdownInsertPopupSuppressionMs
    editor.focus()
    editor.insertMarkdown(markdown)
    await new Promise<void>((resolve) => requestFrame(() => { resolve() }))
    editor.focus()
    removeMarkdownPopupContainers()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: escapeKeyName, bubbles: true }))
    const nextMarkdown = preserveMarkdownTables(normalizeVaultMarkdown(editor.getMarkdown() ?? ''), lastMarkdownRef.current)
    if (nextMarkdown === beforeMarkdown) throw new Error('Markdown insert did not change the note.')
    if (nextMarkdown && nextMarkdown !== lastMarkdownRef.current) {
      const metadata = markLocalMarkdownChange(nextMarkdown, { source: 'toolbar' })
      clearPendingMarkdownCommit()
      onChangeRef.current(nextMarkdown, metadata)
    }
  }, [clearPendingMarkdownCommit, markLocalMarkdownChange, markUserInput])

  const canPromoteCheckbox = Boolean(onPromoteCheckbox)
  const plugins = useMemo(() => [
    realmPlugin({
      init(realm) {
        realmRef.current = realm
        realm.sub(viewMode$, (mode) => onViewModeChangeRef.current?.(mode))
        realm.sub(rootEditor$, (editor) => {
          lexicalEditorRef.current = editor
          paintTaskRowsRef.current()
          if (!editor || promoteUndoBound.has(editor)) return
          promoteUndoBound.add(editor)
          // Runs before history applies the undo. The first historic update still has the
          // promoted task URL; a later update drops the link. Do not read the markdown cell here.
          editor.registerCommand(UNDO_COMMAND, () => {
            pendingUndoMarkdownRef.current = lastMarkdownRef.current
            return false
          }, COMMAND_PRIORITY_CRITICAL)
          editor.registerUpdateListener(({ editorState }) => {
            if (pendingUndoMarkdownRef.current === null) return
            const promoted = promotedTaskIdsRef.current
            if (promoted.size === 0) {
              pendingUndoMarkdownRef.current = null
              return
            }
            const stillLinked = taskIdsLinkedInEditorState(editorState)
            const dropped = [...promoted].filter((taskId) => !stillLinked.has(taskId))
            if (dropped.length === 0) return
            for (const taskId of dropped) {
              promoted.delete(taskId)
              onUndoPromotedTaskRef.current?.(taskId)
            }
            pendingUndoMarkdownRef.current = null
          })
        })
        lexicalEditorRef.current = realm.getValue(rootEditor$)
        installNoteUndoHistory(realm)
      },
    })(undefined),
    headingsPlugin(),
    listsPlugin(),
    quotePlugin(),
    codeBlockPlugin({
      defaultCodeBlockLanguage: defaultMarkdownCodeBlockLanguage,
      codeBlockEditorDescriptors: [poutineViewCodeBlockDescriptor, plainTextCodeBlockDescriptor],
    }),
    thematicBreakPlugin(),
    linkPlugin(),
    // First paint only: the plugin never updates this flag (see loadedTableStyleRef).
    tablePlugin({ tablePipeAlign: markdownTableStyle(initialMarkdownRef.current) !== 'compact' }),
    imagePlugin({
      disableImageResize: true,
      disableImageSettingsButton: true,
      ImageDialog: HiddenMdxImageUi,
      EditImageToolbar: HiddenMdxImageUi,
      imagePlaceholder: HiddenMdxImageUi,
      imageUploadHandler: uploadImage,
      imagePreviewHandler: previewImage,
    }),
    // Shadows imagePlugin's innerHTML-based html <img> import (XSS); must stay registered with imagePlugin.
    safeHtmlImagePlugin((url) => isRemoteImageCached(vaultPathRef.current, url)),
    // R4d: math, footnotes and raw HTML import read-only and export byte for byte.
    markdownFidelityPlugin(),
    diffSourcePlugin({ diffMarkdown: initialMarkdownRef.current, viewMode: 'rich-text' }),
    toolbarPlugin({
      toolbarContents: () => (
        <MarkdownToolbar editorRef={editorRef} disabled={disabled} searchObjectReferences={searchObjectReferences} noteId={noteId} insertMarkdown={insertMarkdown} replaceMarkdown={commitLinkMarkdown} promoteChecklistItem={canPromoteCheckbox ? promoteChecklistItemAtCaret : undefined} cacheRemoteImage={cacheRemoteImageForInsert} />
      ),
    }),
    markdownShortcutPlugin(),
    checklistInputRulePlugin(),
  ], [cacheRemoteImageForInsert, commitLinkMarkdown, disabled, insertMarkdown, canPromoteCheckbox, noteId, searchObjectReferences, previewImage, promoteChecklistItemAtCaret, uploadImage])

  // Note-body dictation inserts at the caret in either chrome (R25).
  const insertDictatedText = useCallback((text: string) => {
    insertMarkdown(text).catch((error: unknown) => reportUiPromiseFailure(error))
  }, [insertMarkdown])

  const attachNoteFiles = useCallback(async (files: File[], source: NoteAttachSource) => {
    if (disabled) return
    try {
      const items: string[] = []
      for (const file of files) {
        if (source !== 'file' || AssetManager.isImageFile(file)) {
          const saved = await saveCompressedNoteImage({ file, vaultPath, noteId, profile: 'photo' })
          items.push(AssetManager.imageMarkdown(saved.thumbRelative))
          continue
        }
        if (!onAttachFile) continue
        const attached = await onAttachFile(file)
        if (attached) items.push(objectReferenceMarkdown({ id: attached.id, kind: 'source', title: attached.title }))
      }
      if (items.length > 0) await insertMarkdown(`\n\n${items.join('\n\n')}\n\n`)
    } catch (error) {
      onErrorRef.current?.(errorMessageOr(error, 'Unable to attach.'))
    }
  }, [disabled, insertMarkdown, noteId, onAttachFile, vaultPath])

  const noteChromeContext = useMemo<NoteChromeContextValue>(() => ({
    chrome,
    toolbar: noteToolbar,
    dictation: renderDictation?.(insertDictatedText),
    onAttachFiles: (files, source) => { void attachNoteFiles(files, source) },
    contents: { headings, activeHeadingId: visibleActiveHeadingId, onSelect: (heading) => scrollToHeadingRef.current(heading) },
  }), [attachNoteFiles, chrome, headings, insertDictatedText, noteToolbar, renderDictation, visibleActiveHeadingId])

  useEffect(() => {
    if (!commandsRef) return undefined
    commandsRef.current = {
      setViewMode: (mode) => realmRef.current?.pub(viewMode$, mode),
      rewriteMarkdown: (transform) => {
        flushPendingMarkdownChange()
        const editor = editorRef.current
        if (!editor || disabled) return
        const current = normalizeVaultMarkdown(editor.getMarkdown() ?? '')
        const next = normalizeVaultMarkdown(transform(current))
        if (next === current) return
        editor.setMarkdown(next)
        commitLinkMarkdown(next)
      },
      discardPendingChange: () => clearPendingMarkdownCommit(),
    }
    return () => {
      commandsRef.current = null
    }
  }, [clearPendingMarkdownCommit, commandsRef, commitLinkMarkdown, disabled, flushPendingMarkdownChange])

  // Headings fold in the rendered view in every chrome, as the source view's fold gutter does.
  const noteLayout = useNoteEditorLayout(rootElement, true, editorMarkdown)
  const collapsedStylesheet = collapsedSectionStylesheet(editorInstanceId, collapsedSectionRanges(noteLayout.headings, noteLayout.childCount, collapsedSections))

  function toggleSection(key: string) {
    setCollapsedSections((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  /** Tap below the last line: caret at the end of the note (Notes behaviour). */
  function placeCaretAtEndFromTap(event: MouseEvent<HTMLDivElement>) {
    if (!notesChrome || disabled) return
    const target = event.target instanceof Element ? event.target : null
    if (!target || target.closest('button, a, input, textarea, select, [role="button"], table, .note-title-accessory')) return
    const content = rootRef.current?.querySelector<HTMLElement>('.markdown-body-content')
    const last = content?.lastElementChild
    if (!content || !last || event.clientY <= last.getBoundingClientRect().bottom) return
    const lexical = lexicalEditorRef.current
    if (!lexical) return
    event.preventDefault()
    lexical.update(() => {
      $getRoot().selectEnd()
    })
    content.focus({ preventScroll: true })
  }

  // Keep the caret above the keyboard pill while typing.
  useEffect(() => {
    if (!notesChrome) return undefined
    let frame = 0
    const keepCaretVisible = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        const root = rootRef.current
        const selection = document.getSelection()
        if (!root || !selection || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) return
        const range = selection.getRangeAt(0)
        const rects = range.getClientRects()
        const anchorElement = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement
        const caret = rects[rects.length - 1] ?? anchorElement?.getBoundingClientRect()
        if (!caret) return
        const style = getComputedStyle(document.documentElement)
        const toolbarBottom = Number.parseFloat(style.getPropertyValue('--note-keyboard-toolbar-bottom')) || 0
        const toolbarHeight = Number.parseFloat(style.getPropertyValue('--note-keyboard-toolbar-height')) || 0
        const visibleBottom = window.innerHeight - toolbarBottom - toolbarHeight - 16
        const overflow = caret.bottom - visibleBottom
        if (overflow <= 0) return
        const scroller = root.closest<HTMLElement>('.screen-scroll')
        scroller?.scrollBy({ top: overflow, behavior: 'auto' })
      })
    }
    document.addEventListener('selectionchange', keepCaretVisible)
    window.visualViewport?.addEventListener('resize', keepCaretVisible)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', keepCaretVisible)
      window.visualViewport?.removeEventListener('resize', keepCaretVisible)
    }
  }, [notesChrome])

  function richTextHeadingElements(root: HTMLElement) {
    return Array.from(root.querySelectorAll<HTMLElement>('.markdown-body-content :is(h1, h2, h3, h4, h5, h6)'))
  }

  function markdownScrollRoot(root: HTMLElement | null) {
    if (!root) return null
    return root.closest<HTMLElement>('.screen-scroll, .panel-body-scroll, .panel-body-form, .workspace-tab-panel')
      ?? root.querySelector<HTMLElement>('.mdxeditor-root-contenteditable, .mdxeditor-source-editor, .cm-scroller')
  }

  function updateActiveHeadingFromDom() {
    const root = rootRef.current
    if (!root || headings.length === 0) return
    const renderedHeadings = richTextHeadingElements(root)
    if (renderedHeadings.length === 0) return
    const scrollRoot = markdownScrollRoot(root)
    const top = scrollRoot ? scrollRoot.getBoundingClientRect().top + 12 : 12
    let active = headings[0]
    for (const [index, element] of renderedHeadings.entries()) {
      if (index >= headings.length) break
      if (element.getBoundingClientRect().top <= top) active = headings[index]
      else break
    }
    if (active) setActiveHeadingId(active.id)
  }
  updateActiveHeadingFromDomRef.current = updateActiveHeadingFromDom
  scrollToHeadingRef.current = scrollToHeading

  function scrollToHeading(heading: NoteHeading) {
    const root = rootRef.current
    if (!root) return
    setActiveHeadingId(heading.id)
    const behavior = scrollBehavior()
    const renderedHeadings = richTextHeadingElements(root)
    const richHeading = renderedHeadings.find((element) => element.id === heading.id)
      ?? renderedHeadings[headings.findIndex((item) => item.id === heading.id)]
    if (richHeading) {
      richHeading.scrollIntoView({ block: 'start', behavior })
      return
    }
    const codeLines = Array.from(root.querySelectorAll<HTMLElement>('.cm-content .cm-line'))
    const line = codeLines[heading.lineIndex]
    if (line) line.scrollIntoView({ block: 'start', behavior })
  }

  function imageActionFromElement(element: HTMLImageElement): ImageActionState {
    const currentSrc = element.currentSrc || element.src
    const renderedSrc = element.getAttribute('src')?.trim() ?? ''
    const previewSrc = imageMarkdownSourceByUrlRef.current.has(currentSrc) ? currentSrc : renderedSrc || currentSrc
    const action = imageActionFromPreviewSource(previewSrc, element.getBoundingClientRect())
    if (imageMarkdownSourceByUrlRef.current.has(previewSrc)) return action
    const markdownSrc = recoverMarkdownImageSourceFromRenderedImage(lastMarkdownRef.current, element, previewSrc, vaultPath, rootRef.current)
    if (!markdownSrc || markdownSrc === action.markdownSrc) return action
    return imageActionFromPreviewSource(markdownSrc, element.getBoundingClientRect())
  }

  function maybeShowImageAction(target: EventTarget | null) {
    const element = target instanceof HTMLElement ? target.closest('img') : null
    if (!element || !rootRef.current?.contains(element)) return false
    clearPendingImageActionClose()
    setLinkAction(null)
    setImageAction((current) => {
      const next = imageActionFromElement(element)
      recordImageActionDiagnostic('show_from_target', {
        target: markdownProbeElementDetails(target),
        current: imageActionDiagnosticDetails(current),
        next: imageActionDiagnosticDetails(next),
        sameTarget: sameImageActionTarget(current, next),
      })
      return sameImageActionTarget(current, next) ? current : next
    })
    return true
  }

  function isMarkdownPopoverOrControlTarget(target: EventTarget | null) {
    const element = target instanceof Element ? target : null
    return Boolean(element?.closest([
      '.mdxeditor-toolbar',
      '.markdown-insert-popover',
      '.markdown-link-action-popover',
      '.markdown-image-actions',
      '.markdown-selection-chat-action',
      '.markdown-checkbox-actions',
      '.markdown-object-link-search',
      '.markdown-image-modal',
      'button',
      'input',
      'textarea',
      'select',
      '[role="button"]',
    ].join(', ')))
  }

  function dismissMarkdownPopovers() {
    setImageAction(null)
    if (imageEditAction) clearImageEditAction('dismiss_markdown_popovers')
    setLinkAction(null)
    setSelectionAction(null)
    setCheckboxAction(null)
    setChecklistContextMenu(null)
    clearObjectLinkSearch()
  }

  function updateSelectionAction() {
    if (disabled) {
      setSelectionAction(null)
      return
    }
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionAction(null)
      return
    }
    const text = selection.toString().trim()
    const range = selection.getRangeAt(0)
    const root = rootRef.current
    if (!root || !text || !root.contains(range.commonAncestorContainer)) {
      setSelectionAction(null)
      return
    }
    const rect = range.getBoundingClientRect()
    if (!rect.width && !rect.height) {
      setSelectionAction(null)
      return
    }
    setSelectionAction({ text, rect })
  }

  function chatWithSelection() {
    if (!selectionAction) return
    const { text, rect } = selectionAction
    onChatSelection?.(text, rect)
    setSelectionAction(null)
  }

  function clearObjectLinkSearch() {
    setObjectLinkSearch(null)
  }

  function dismissObjectLinkSearch() {
    dismissedObjectLinkQueryRef.current = objectLinkSearchRef.current?.query ?? null
    clearObjectLinkSearch()
  }

  /** The `[[` query before the caret in the editor now, or null. `objectLinkSearch` follows it a frame later. */
  function typedObjectLinkQuery(): { query: string; selection: Selection } | null {
    const root = rootRef.current
    const selection = window.getSelection()
    if (!root || !selection || !selection.isCollapsed || selection.rangeCount === 0) return null
    const query = objectLinkTriggerQuery(root, selection.anchorNode, selection.anchorOffset)
    return query === null ? null : { query, selection }
  }

  function detectObjectLinkTrigger(typed = typedObjectLinkQuery()) {
    if (disabled || !searchObjectReferences) return
    if (!typed) {
      dismissedObjectLinkQueryRef.current = null
      if (objectLinkSearchRef.current) clearObjectLinkSearch()
      return
    }
    if (typed.query === dismissedObjectLinkQueryRef.current) return
    dismissedObjectLinkQueryRef.current = null
    const rect = caretRectFromSelection(typed.selection)
    setObjectLinkSearch({ query: typed.query, left: rect.left, top: rect.bottom + 4 })
  }
  detectObjectLinkTriggerRef.current = detectObjectLinkTrigger

  function chooseObjectLinkResult(option: ObjectReferenceOption) {
    const search = objectLinkSearchRef.current
    if (!search) return
    // Remove the typed `[[query` from the Lexical selection; if that is not
    // possible (selection moved, text split, code node) insert nothing rather
    // than a link somewhere unexpected next to a stray `[[query`.
    let spliced = false
    lexicalEditorRef.current?.update(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection) || !selection.isCollapsed) return
      const node = selection.anchor.getNode()
      if (!$isTextNode(node) || node.hasFormat('code')) return
      const textBeforeCaret = node.getTextContent().slice(0, selection.anchor.offset)
      const match = objectLinkTriggerPattern.exec(textBeforeCaret)
      if (!match) return
      node.spliceText(match.index, match[0].length, '', true)
      spliced = true
    }, { discrete: true })
    clearObjectLinkSearch()
    if (!spliced) return
    void insertMarkdown(`${objectReferenceMarkdown({ id: option.id, kind: option.kind, title: option.title })} `)
      .catch((error) => onErrorRef.current?.(errorMessageOr(error, 'Unable to insert object link.')))
  }

  /**
   * The caret picker's keys go through the combobox owner (arrows, Home/End, Enter/Tab, Escape,
   * IME, the object picker's stale-result guard), with the query typed now: `objectLinkSearch` follows the text a frame
   * after each keystroke, so it is brought up to date in this event and an Enter right after a
   * keystroke chooses for the whole typed query, not the one it still held (B7).
   */
  function handleObjectLinkSearchKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const shown = objectLinkSearchRef.current
    if (!shown) return
    const typed = typedObjectLinkQuery()
    if (typed && typed.query !== shown.query) detectObjectLinkTrigger(typed)
    objectLinkKeys.onKeyDown(event, typed?.query)
  }

  /** Whether a checklist item is linked to a task that exists: a dead link (its task was deleted) can be promoted again (TIN5). Shared by the hover layer, the context menu, and the toolbar/keyboard command. */
  function checklistItemLinksToTask(element: HTMLElement): boolean {
    return checklistItemLinksLiveTask(element, lastMarkdownRef.current, missingTaskIdsRef.current)
  }

  function checklistHasPromotableSubItems(checkboxIndex: number) {
    return noteCheckboxSubItems(editorMarkdown, checkboxIndex).some((child) => !child.taskId && child.label.trim())
  }

  function caretIsInChecklist() {
    const lexicalEditor = lexicalEditorRef.current
    if (!lexicalEditor) return false
    return lexicalEditor.getEditorState().read(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return false
      let node: LexicalNode | null = selection.anchor.getNode()
      while (node) {
        const parent: LexicalNode | null = node.getParent()
        if ($isListItemNode(node) && $isListNode(parent) && parent.getListType() === 'check') return true
        node = parent
      }
      return false
    })
  }

  function dropLandsOnChecklist(target: EventTarget | null) {
    if (target instanceof Element && target.closest('li[role="checkbox"]')) return true
    return caretIsInChecklist()
  }

  function checklistItemAt(target: EventTarget | null): { element: HTMLElement; checkboxIndex: number; taskId: string } | null {
    if (disabled) return null
    const element = target instanceof HTMLElement ? target.closest<HTMLElement>('li[role="checkbox"]') : null
    const root = rootRef.current
    if (!element || !root?.contains(element)) return null
    const checkboxItems = Array.from(root.querySelectorAll('li[role="checkbox"]'))
    const checkboxIndex = checkboxItems.indexOf(element)
    if (checkboxIndex < 0) return null
    return { element, checkboxIndex, taskId: checklistItemTaskId(element, lastMarkdownRef.current) }
  }

  function promotableChecklistItemAt(target: EventTarget | null): { element: HTMLElement; checkboxIndex: number } | null {
    if (!onPromoteCheckbox) return null
    const found = checklistItemAt(target)
    if (!found || checklistItemLinksToTask(found.element)) return null
    return { element: found.element, checkboxIndex: found.checkboxIndex }
  }

  function cancelCheckboxActionClose() {
    if (checkboxActionCloseTimerRef.current === null) return
    window.clearTimeout(checkboxActionCloseTimerRef.current)
    checkboxActionCloseTimerRef.current = null
  }

  function scheduleCheckboxActionClose() {
    if (checkboxActionCloseTimerRef.current !== null) return
    checkboxActionCloseTimerRef.current = window.setTimeout(() => {
      checkboxActionCloseTimerRef.current = null
      setCheckboxAction(null)
    }, CHECKBOX_ACTION_CLOSE_DELAY_MS)
  }

  function maybeShowCheckboxAction(target: EventTarget | null) {
    // The layer is portaled, but React bubbles its mouseover up here: over the layer it must stay.
    if (target instanceof Element && target.closest('.markdown-checkbox-actions')) {
      cancelCheckboxActionClose()
      return
    }
    const found = promotableChecklistItemAt(target)
    if (!found) {
      scheduleCheckboxActionClose()
      return
    }
    cancelCheckboxActionClose()
    const next = { checkboxIndex: found.checkboxIndex, ...checkboxActionAnchor(found.element) }
    setCheckboxAction((current) => current && current.checkboxIndex === next.checkboxIndex && current.left === next.left && current.lineMiddle === next.lineMiddle ? current : next)
  }

  function unlinkChecklistItem(checkboxIndex: number) {
    const editor = editorRef.current
    if (!editor || disabled) return
    flushPendingMarkdownChange()
    const current = normalizeVaultMarkdown(editor.getMarkdown() ?? '')
    const item = noteCheckboxItemAt(current, checkboxIndex)
    if (!item?.taskId) return
    const next = unlinkNoteCheckboxTask(current, item.taskId, item.lineIndex).body
    if (next !== current) commitLinkMarkdown(next)
  }

  /** Right-click context-menu path for Promote and Unlink (touch: long-press triggers the browser's own contextmenu event). Targets the item under the pointer, not the caret. */
  function maybeOpenChecklistContextMenu(event: { target: EventTarget | null; clientX: number; clientY: number; preventDefault: () => void }) {
    const found = checklistItemAt(event.target)
    if (!found) return
    const promote = Boolean(onPromoteCheckbox) && !checklistItemLinksToTask(found.element)
    const unlink = Boolean(found.taskId)
    if (!promote && !unlink) return
    event.preventDefault()
    setChecklistContextMenu({ checkboxIndex: found.checkboxIndex, x: event.clientX, y: event.clientY, promote, unlink })
  }

  async function openImage() {
    recordImageActionDiagnostic('expand_requested')
    if (!imageAction) {
      recordImageActionDiagnostic('expand_skipped_missing_action')
      return
    }
    if (expandedImage) {
      recordImageActionDiagnostic('unexpand_applied')
      setExpandedImage(null)
      return
    }
    await expandImageAction(imageAction)
    setImageAction(null)
  }

  function editImage() {
    recordImageActionDiagnostic('edit_requested')
    if (!imageAction) {
      recordImageActionDiagnostic('edit_skipped_missing_action')
      return
    }
    editImageAction(imageAction)
  }

  function deleteImage() {
    recordImageActionDiagnostic('delete_requested')
    if (!imageAction) {
      recordImageActionDiagnostic('delete_skipped_missing_action')
      return
    }
    setPendingImageDelete(imageAction)
  }

  function confirmImageDelete(action: ImageActionState) {
    recordImageActionDiagnostic('delete_confirmed')
    deleteImageAction(action)
  }

  function cancelImageDelete() {
    recordImageActionDiagnostic('delete_canceled')
    setPendingImageDelete(null)
  }

  function recordImageActionButtonPointerDown(action: MarkdownImageActionId, event: ReactPointerEvent<HTMLButtonElement>) {
    recordImageActionDiagnostic('button_pointer_down', {
      action,
      pointerType: event.pointerType,
      button: event.button,
      target: markdownProbeElementDetails(event.target),
    })
  }

  function recordImageActionButtonClick(action: MarkdownImageActionId) {
    recordImageActionDiagnostic('button_click', { action })
  }

  function recordImageActionLayerPointerDownCapture(event: ReactPointerEvent<HTMLDivElement>) {
    const target = event.target instanceof Element ? event.target : null
    recordImageActionDiagnostic('layer_pointer_down_capture', {
      button: event.button,
      pointerType: event.pointerType,
      target: markdownProbeElementDetails(event.target),
      actionButton: markdownProbeElementDetails(target?.closest('button')),
    })
  }

  type MarkdownLinkActionId = 'open' | 'edit' | 'copy' | 'remove'

  function editLinkAction(action: LinkActionState, source: 'pointerdown' | 'click') {
    clearPendingLinkActionClose()
    recordLinkActionDiagnostic('edit_requested', {
      source,
      action: linkActionDiagnosticDetails(action),
    })
    setLinkAction({
      ...action,
      editing: true,
      draftHref: action.href,
      draftText: action.text,
      error: undefined,
    })
  }

  function recordLinkActionButtonPointerDown(action: MarkdownLinkActionId, event: ReactPointerEvent<HTMLButtonElement>) {
    recordLinkActionDiagnostic('button_pointer_down', {
      action,
      pointerType: event.pointerType,
      button: event.button,
      target: markdownProbeElementDetails(event.target),
    })
  }

  function recordLinkActionButtonClick(action: MarkdownLinkActionId) {
    recordLinkActionDiagnostic('button_click', { action })
  }

  function linkActionButtonFromTarget(target: EventTarget | null, label: string) {
    const element = target instanceof Element ? target : null
    return element?.closest<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null
  }

  function renderImageEditPopover(action: ImageEditState) {
    function saveFromPointer(event: ReactPointerEvent<HTMLButtonElement>) {
      if (event.button !== 0) return
      recordImageActionDiagnostic('save_pointer_down', {
        target: markdownProbeElementDetails(event.target),
        button: event.button,
        pointerType: event.pointerType,
        action: imageActionDiagnosticDetails(action),
        state: markdownStateDiagnostic(),
      })
      event.preventDefault()
      event.stopPropagation()
      saveImageEditAction(action)
    }

    return (
      <AnchoredPopover
        className="markdown-insert-popover markdown-image-edit-popover"
        role="dialog"
        aria-label="Edit image"
        anchorRect={action.rect}
        placement="bottom-start"
        offset={6}
        onPointerDown={(event) => {
          recordImageActionDiagnostic('edit_popover_pointer_down', {
            target: markdownProbeElementDetails(event.target),
            button: event.button,
            pointerType: event.pointerType,
            action: imageActionDiagnosticDetails(action),
          })
          event.stopPropagation()
        }}
        onMouseDown={(event) => {
          recordImageActionDiagnostic('edit_popover_mouse_down', {
            target: markdownProbeElementDetails(event.target),
            button: event.button,
            action: imageActionDiagnosticDetails(action),
          })
          event.stopPropagation()
        }}
        onClick={(event) => {
          recordImageActionDiagnostic('edit_popover_click', {
            target: markdownProbeElementDetails(event.target),
            action: imageActionDiagnosticDetails(action),
          })
          event.stopPropagation()
        }}
      >
        <TextInput
          label="Image URL"
          value={action.draftSrc}
          placeholder="https://example.com/image.png"
          autoFocus
          blurOnEnter={false}
          controlClassName={markdownPopoverTextInputControlClass}
          invalid={Boolean(action.error)}
          onChange={(draftSrc) => setImageEditAction({ ...action, draftSrc, error: undefined })}
        />
        {action.error ? <div className="markdown-insert-popover-error" role="alert">{action.error}</div> : null}
        <div className="markdown-insert-popover-actions">
          <ActionIconButton label="Cancel" variant="toolbar" onClick={() => clearImageEditAction('cancel_button')}>
            <X size={18} aria-hidden="true" />
          </ActionIconButton>
          <ActionIconButton
            label="Save image"
            variant="toolbar"
            onPointerDown={saveFromPointer}
            onClick={(event) => {
              recordImageActionDiagnostic('save_click', {
                target: markdownProbeElementDetails(event.target),
                detail: event.detail,
                action: imageActionDiagnosticDetails(action),
                state: markdownStateDiagnostic(),
              })
              event.stopPropagation()
              if (event.detail === 0) saveImageEditAction(action)
            }}
          >
            <Check size={18} aria-hidden="true" />
          </ActionIconButton>
        </div>
      </AnchoredPopover>
    )
  }

  function renderImageDeleteConfirmPopover(action: ImageActionState) {
    return (
      <AnchoredPopover
        className="markdown-insert-popover markdown-image-delete-popover"
        role="alertdialog"
        aria-label="Delete image"
        anchorRect={anchoredPointRect(action.rect.right - 10, action.rect.top + 8)}
        placement="bottom-end"
        offset={0}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="markdown-insert-popover-title">Delete this image?</div>
        <div className="markdown-insert-popover-message">This cannot be undone.</div>
        <div className="markdown-insert-popover-actions">
          <ActionIconButton label="Cancel" variant="toolbar" onClick={cancelImageDelete}>
            <X size={18} aria-hidden="true" />
          </ActionIconButton>
          <ActionIconButton label="Confirm delete image" variant="toolbar" className="button-danger" onClick={() => confirmImageDelete(action)}>
            <Check size={18} aria-hidden="true" />
          </ActionIconButton>
        </div>
      </AnchoredPopover>
    )
  }

  function renderLinkActionPopover(action: LinkActionState) {
    if (action.editing) {
      return (
        <AnchoredPopover
          className="markdown-insert-popover markdown-link-action-popover"
          role="dialog"
          aria-label="Edit link"
          anchorRect={action.rect}
          placement="bottom-start"
          offset={6}
          onMouseEnter={() => {
            linkActionPopoverHoveredRef.current = true
            clearPendingLinkActionClose()
            recordLinkActionDiagnostic('edit_popover_mouse_enter')
          }}
          onMouseLeave={() => {
            linkActionPopoverHoveredRef.current = false
          }}
          onPointerDown={(event) => {
            linkActionPopoverHoveredRef.current = true
            clearPendingLinkActionClose()
            recordLinkActionDiagnostic('edit_popover_pointer_down', {
              target: markdownProbeElementDetails(event.target),
            })
            event.stopPropagation()
          }}
          onMouseDown={(event) => {
            clearPendingLinkActionClose()
            recordLinkActionDiagnostic('edit_popover_mouse_down', {
              target: markdownProbeElementDetails(event.target),
            })
            event.stopPropagation()
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <TextInput
            label="URL"
            value={action.draftHref}
            placeholder="https://example.com"
            autoFocus
            blurOnEnter={false}
            controlClassName={markdownPopoverTextInputControlClass}
            invalid={Boolean(action.error)}
            onChange={(draftHref) => setLinkAction((current) => current?.editing ? { ...current, draftHref, error: undefined } : current)}
          />
          <TextInput
            label="Text"
            value={action.draftText}
            placeholder="Link"
            blurOnEnter={false}
            controlClassName={markdownPopoverTextInputControlClass}
            onChange={(draftText) => setLinkAction((current) => current?.editing ? { ...current, draftText, error: undefined } : current)}
          />
          {action.error ? <div className="markdown-insert-popover-error" role="alert">{action.error}</div> : null}
          <div className="markdown-insert-popover-actions">
            <ActionIconButton label="Cancel" variant="toolbar" onClick={() => setLinkAction({ ...action, editing: false, draftHref: action.href, draftText: action.text, error: undefined })}>
              <X size={18} aria-hidden="true" />
            </ActionIconButton>
            <ActionIconButton label="Save link" variant="toolbar" onClick={() => saveLinkAction(action)}>
              <Check size={18} aria-hidden="true" />
            </ActionIconButton>
          </div>
        </AnchoredPopover>
      )
    }
    return (
      <AnchoredPopover
        className="hover-action-layer hover-action-layer-static markdown-link-action-popover"
        anchorRect={action.rect}
        placement="bottom-start"
        offset={6}
        maxWidth={640}
        onMouseEnter={() => {
          linkActionPopoverHoveredRef.current = true
          clearPendingLinkActionClose()
          recordLinkActionDiagnostic('popover_mouse_enter')
        }}
        onMouseLeave={(event) => {
          linkActionPopoverHoveredRef.current = false
          const relatedTarget = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
          if (relatedTarget?.closest('.markdown-body-editor, .markdown-link-action-popover')) return
          scheduleLinkActionClose()
        }}
        onPointerDownCapture={(event) => {
          const editButton = linkActionButtonFromTarget(event.target, 'Edit link')
          if (!editButton || event.button !== 0) return
          linkActionPopoverHoveredRef.current = true
          clearPendingLinkActionClose()
          recordLinkActionDiagnostic('popover_capture_edit_pointer_down', {
            target: markdownProbeElementDetails(event.target),
            button: event.button,
            pointerType: event.pointerType,
          })
          event.preventDefault()
          event.stopPropagation()
          editLinkAction(action, 'pointerdown')
        }}
        onPointerDown={(event) => {
          linkActionPopoverHoveredRef.current = true
          clearPendingLinkActionClose()
          recordLinkActionDiagnostic('popover_pointer_down', {
            target: markdownProbeElementDetails(event.target),
          })
          event.stopPropagation()
        }}
        onMouseDown={(event) => {
          clearPendingLinkActionClose()
          recordLinkActionDiagnostic('popover_mouse_down', {
            target: markdownProbeElementDetails(event.target),
          })
          event.stopPropagation()
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="button-base markdown-link-action-url"
          aria-label="Open link"
          onPointerDown={(event) => recordLinkActionButtonPointerDown('open', event)}
          onClick={(event) => {
            recordLinkActionButtonClick('open')
            openLinkAction(action, event)
          }}
        >
          {objectLinkPreviewLabel(action.href, action.text, objectReferenceLabel)}
        </button>
        <button
          type="button"
          className="button-base button-icon-action button-subtle"
          aria-label="Edit link"
          onPointerDown={(event) => {
            recordLinkActionButtonPointerDown('edit', event)
            if (event.button !== 0) return
            event.preventDefault()
            event.stopPropagation()
            editLinkAction(action, 'pointerdown')
          }}
          onClick={() => {
            recordLinkActionButtonClick('edit')
            editLinkAction(action, 'click')
          }}
        >
          <EditActionIcon aria-hidden="true" />
        </button>
        {action.remoteImageUrl ? (
          <ActionIconButton
            label="Load image"
            variant="plain"
            className="button-icon-action button-subtle"
            disabled={action.loadingImage}
            onClick={() => { void loadRemoteImageAction(action) }}
          >
            <ImageDown aria-hidden="true" />
          </ActionIconButton>
        ) : null}
        <button
          type="button"
          className="button-base button-icon-action button-subtle"
          aria-label="Copy link"
          onPointerDown={(event) => recordLinkActionButtonPointerDown('copy', event)}
          onClick={() => {
            recordLinkActionButtonClick('copy')
            void copyLinkAction(action)
          }}
        >
          <Copy aria-hidden="true" />
        </button>
        <button
          type="button"
          className="button-base button-icon-action button-subtle"
          aria-label="Remove link"
          onPointerDown={(event) => recordLinkActionButtonPointerDown('remove', event)}
          onClick={() => {
            recordLinkActionButtonClick('remove')
            unlinkLinkAction(action)
          }}
        >
          <Link2Off aria-hidden="true" />
        </button>
      </AnchoredPopover>
    )
  }

  /** Puts the caret where a drop landed, so what was dropped goes in there (not at the old caret). */
  function placeCaretAtPoint(x: number, y: number) {
    const editor = lexicalEditorRef.current
    const range = document.caretRangeFromPoint?.(x, y)
    if (!editor || !range || !rootRef.current?.contains(range.startContainer)) return
    editor.update(() => {
      const selection = $createRangeSelection()
      selection.applyDOMRange(range)
      $setSelection(selection)
    }, { discrete: true })
  }

  /**
   * A web image goes in as Insert image does (SEC-2): cached first, from the browser's own copy
   * when it gave one, else downloaded natively; the note keeps the address and shows the cache.
   */
  async function insertRemoteImage(url: string, alt: string, file?: File) {
    if (file) {
      // The browser's copy goes through the intake owner: its size cap and sniffed type.
      const read = await readIntakeBytes(file, 'note')
      if (!read.ok) throw new Error(read.message)
      await cacheRemoteImageBytes(vaultPath, url, read.bytes, encodeRemoteImage)
    } else await cacheRemoteImage(vaultPath, url, encodeRemoteImage)
    await insertMarkdown(`\n\n![${AssetManager.escapeMarkdownLinkText(alt)}](${AssetManager.escapeMarkdownLinkUrl(url)})\n\n`)
  }

  async function dropMarkdownContent(event: DragEvent<HTMLDivElement>) {
    if (disabled) return
    // NF10: a dropped image is its own paragraph, with the file stem as alt. Other inserts keep alt Image.
    const insertDroppedImages = async (files: readonly File[]) => {
      const items = await Promise.all(files.map(async (file) => AssetManager.imageMarkdown(await uploadImage(file), AssetManager.imageAltFromFileName(file.name))))
      await insertMarkdown(`\n\n${items.join('\n\n')}\n\n`)
    }
    const payload = objectReferencePayloadFromDrag(event.dataTransfer)
    if (payload) {
      event.preventDefault()
      event.stopPropagation()
      try {
        const onChecklist = dropLandsOnChecklist(event.target)
        await insertMarkdown(markdownForDroppedObject(payload, onChecklist))
      } catch (error) {
        onError?.(errorMessageOr(error, 'Unable to insert object link.'))
      }
      return
    }
    const imageFiles = Array.from(event.dataTransfer.files ?? []).filter((file) => AssetManager.isImageFile(file))
    // An image dragged from a web page keeps its address and shows from the vault's cache, like
    // Insert image (SEC-2): the browser's own copy of it when it sends one (Safari), else a download.
    const webImage = AssetManager.droppedImageSource(event.dataTransfer)
    // With one image file, the drag's address is that image's, extension or not (Safari).
    const fileAddress = imageFiles.length === 1 ? AssetManager.droppedUrl(event.dataTransfer) : ''
    const remoteImage = [webImage, fileAddress].find((url) => isRemoteMarkdownImageUrl(url) && imageFiles.length <= 1) ?? ''
    if (remoteImage || imageFiles.length > 0) {
      event.preventDefault()
      event.stopPropagation()
      placeCaretAtPoint(event.clientX, event.clientY)
      try {
        if (remoteImage) await insertRemoteImage(remoteImage, AssetManager.droppedImageAlt(event.dataTransfer), imageFiles[0])
        else await insertDroppedImages(imageFiles)
      } catch (error) {
        onError?.(errorMessageOr(error, 'Unable to insert image.'))
      }
      return
    }
    const attachmentFiles = Array.from(event.dataTransfer.files ?? []).filter((file) => !AssetManager.isImageFile(file))
    if (attachmentFiles.length > 0 && onAttachFile) {
      event.preventDefault()
      event.stopPropagation()
      try {
        const links: string[] = []
        for (const file of attachmentFiles) {
          const attached = await onAttachFile(file)
          if (attached) links.push(objectReferenceMarkdown({ id: attached.id, kind: 'source', title: attached.title }))
        }
        if (links.length > 0) await insertMarkdown(` ${links.join('\n\n')} `)
      } catch (error) {
        onError?.(errorMessageOr(error, 'Unable to attach file.'))
      }
      return
    }
    const imageSource = webImage
    if (imageSource) {
      event.preventDefault()
      event.stopPropagation()
      placeCaretAtPoint(event.clientX, event.clientY)
      try {
        await insertDroppedImages([await AssetManager.fileFromImageSource(imageSource)])
      } catch (error) {
        onError?.(errorMessageOr(error, 'Unable to save dropped image.'))
      }
      return
    }
    const url = AssetManager.droppedUrl(event.dataTransfer)
    if (!url) return
    event.preventDefault()
    event.stopPropagation()
    placeCaretAtPoint(event.clientX, event.clientY)
    try {
      await insertMarkdown(` ${AssetManager.linkMarkdown(AssetManager.droppedLinkTitle(event.dataTransfer, url), url)} `)
    } catch (error) {
      onError?.(errorMessageOr(error, 'Unable to insert link.'))
    }
  }

  function pasteObjectLink(event: ClipboardEvent<HTMLDivElement>) {
    if (disabled) return
    const payload = objectLinkFromPastedText(event.clipboardData?.getData('text/plain') ?? '', objectReferenceLabel)
    if (!payload) return
    event.preventDefault()
    event.stopPropagation()
    void insertMarkdown(`${objectReferenceMarkdown(payload)} `).catch((error) => {
      onError?.(errorMessageOr(error, 'Unable to insert object link.'))
    })
  }

  /**
   * Pastes from a web page go in as Insert image / Insert link do: a copied image (Copy Image:
   * the image and its address) is cached and keeps its address; image data alone is saved like
   * a dropped image; a bare address becomes a link, or the image when it names one. Anything
   * else, and every paste into the markdown source, is the editor's own paste.
   */
  function pasteWebContent(event: ClipboardEvent<HTMLDivElement>) {
    const data = event.clipboardData
    if (disabled || !data || event.defaultPrevented) return
    if (event.target instanceof Element && event.target.closest('.cm-editor')) return
    const files = Array.from(data.files ?? []).filter((file) => AssetManager.isImageFile(file))
    const listedUrl = files.length === 1 ? AssetManager.firstUriListUrl(data.getData('text/uri-list')) : ''
    const webImage = AssetManager.pastedWebImage(data) ?? (isRemoteMarkdownImageUrl(listedUrl) ? { url: listedUrl, alt: '' } : null)
    const bareUrl = webImage || files.length > 0 ? '' : AssetManager.pastedBareUrl(data)
    const run = (job: () => Promise<void>, fallback: string) => {
      event.preventDefault()
      event.stopPropagation()
      void job().catch((error) => onError?.(errorMessageOr(error, fallback)))
    }
    if (webImage) {
      run(() => insertRemoteImage(webImage.url, webImage.alt, files[0]), 'Unable to insert image.')
      return
    }
    if (files.length > 0 && AssetManager.isImageOnlyClipboard(data)) {
      run(async () => {
        const items = await Promise.all(files.map(async (file) => AssetManager.imageMarkdown(await uploadImage(file), AssetManager.imageAltFromFileName(file.name))))
        await insertMarkdown(`\n\n${items.join('\n\n')}\n\n`)
      }, 'Unable to insert image.')
      return
    }
    if (!bareUrl) return
    if (AssetManager.isImageSource(bareUrl) && isRemoteMarkdownImageUrl(bareUrl)) {
      run(() => insertRemoteImage(bareUrl, ''), 'Unable to insert image.')
      return
    }
    run(async () => {
      await insertMarkdown(AssetManager.linkMarkdown(bareUrl, bareUrl))
    }, 'Unable to insert link.')
  }

  function focusMarkdownEditableFromPointer(event: ReactPointerEvent<HTMLDivElement>) {
    if (disabled || event.pointerType !== 'pen') return
    const target = event.target instanceof HTMLElement ? event.target : null
    if (target?.closest('button, a, input, textarea, select, [role="button"], .mdxeditor-toolbar')) return
    const root = rootRef.current
    const editable = root?.querySelector<HTMLElement>('.markdown-body-content, .cm-content[contenteditable="true"], [contenteditable="true"]') ?? null
    if (!editable || editable.contains(target)) return
    editable.focus({ preventScroll: true })
  }

  return (
    <div
      role="presentation"
      ref={(element) => {
        rootRef.current = element
        setRootElement(element)
      }}
      className="markdown-body-editor"
      data-input-kind="markdownBody"
      data-chrome={chrome}
      data-note-toolbar={noteToolbar}
      {...renameTargetProps(renameTarget)}
      data-note-editor-id={editorInstanceId}
      style={notesChrome ? ({ '--note-title-accessory-space': `${titleAccessoryHeight}px` } as CSSProperties) : undefined}
      onClick={placeCaretAtEndFromTap}
      onPointerDownCapture={(event) => {
        markUserInput()
        if (isMarkdownPopoverOrControlTarget(event.target)) {
          recordImageActionDiagnostic('root_pointer_down_ignored_control', {
            target: markdownProbeElementDetails(event.target),
            button: event.button,
            pointerType: event.pointerType,
          })
          return
        }
        if (maybeShowLinkAction(event.target)) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (maybeShowImageAction(event.target)) return
        recordImageActionDiagnostic('root_pointer_down_dismiss', {
          target: markdownProbeElementDetails(event.target),
          button: event.button,
          pointerType: event.pointerType,
        })
        dismissMarkdownPopovers()
        focusMarkdownEditableFromPointer(event)
      }}
      onClickCapture={(event) => {
        if (!maybeShowLinkAction(event.target)) return
        event.preventDefault()
        event.stopPropagation()
      }}
      onDragOverCapture={(event) => {
        if (!disabled && (hasObjectReferenceDragData(event.dataTransfer) || AssetManager.hasImageFiles(event.dataTransfer) || AssetManager.hasDroppedImage(event.dataTransfer) || AssetManager.hasDroppedUrl(event.dataTransfer) || (Boolean(onAttachFile) && Array.from(event.dataTransfer.types ?? []).includes('Files')))) {
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDropCapture={(event) => {
        markUserInput()
        void dropMarkdownContent(event)
      }}
      onMouseOver={(event) => {
        maybeShowCheckboxAction(event.target)
        if (maybeShowLinkAction(event.target)) return
        if (!maybeShowImageAction(event.target)) scheduleImageActionClose()
      }}
      onContextMenu={maybeOpenChecklistContextMenu}
      onFocusCapture={(event) => {
        maybeShowLinkAction(event.target)
      }}
      onMouseLeave={(event) => {
        const relatedTarget = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
        if (!relatedTarget?.closest('.markdown-checkbox-actions')) scheduleCheckboxActionClose()
        if (relatedTarget?.closest('.markdown-image-actions, .markdown-link-action-popover, .markdown-insert-popover, .markdown-selection-chat-action')) return
        scheduleImageActionClose()
        scheduleLinkActionClose()
      }}
      onMouseUpCapture={() => requestFrame(() => {
        updateSelectionAction()
        detectObjectLinkTriggerRef.current()
      })}
      onKeyUpCapture={() => requestFrame(() => {
        updateSelectionAction()
        detectObjectLinkTriggerRef.current()
      })}
      onKeyDownCapture={(event) => {
        markUserInput()
        handleObjectLinkSearchKeyDown(event)
      }}
      // Tab stays indent (Notes, Pages), so Esc is the way out of the text: it goes to the panel
      // header (KF17), after the pickers and any open layer have had it.
      onKeyDown={(event) => {
        if (!isEscapeKey(event) || event.defaultPrevented || escapeHasCloser()) return
        if (!(event.target instanceof Element) || !event.target.closest('.markdown-body-content')) return
        if (focusPanelHeader(event.currentTarget)) event.preventDefault()
      }}
      onBeforeInputCapture={markUserInput}
      onPasteCapture={(event) => {
        markUserInput()
        pasteObjectLink(event)
        pasteWebContent(event)
      }}
      onCutCapture={markUserInput}
      onBlurCapture={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return
        if (objectLinkSearchRef.current) clearObjectLinkSearch()
        flushPendingMarkdownChange()
        onBlur?.()
      }}
    >
      <EditorTextBridge
        label={ariaLabel}
        className="markdown-body-raw-bridge sr-only"
        value={value}
        disabled
        readOnly
        hidden
      />
      <NoteChromeContext.Provider value={noteChromeContext}>
      <MDXEditor
        ref={editorRef}
        className="markdown-body-mdxeditor"
        contentEditableClassName="markdown-body-content"
        markdown={editorMarkdown}
        onChange={updateMarkdown}
        onError={(payload) => onErrorRef.current?.(payload.error)}
        iconComponentFor={markdownToolbarIcon}
        translation={noteEditorTranslation}
        plugins={plugins}
        readOnly={disabled}
        placeholder={disabled ? undefined : placeholder}
        suppressHtmlProcessing
        toMarkdownOptions={toMarkdownOptions}
      />
      </NoteChromeContext.Provider>
      {notesChrome && titleAccessory && noteLayout.titleBottom !== null ? (
        <NoteTitleAccessory top={noteLayout.titleBottom} onHeight={setTitleAccessoryHeight}>{titleAccessory}</NoteTitleAccessory>
      ) : null}
      {noteLayout.headings.map((heading) => {
        const collapsed = collapsedSections.has(heading.key)
        return (
          <button
            key={heading.key}
            type="button"
            className="button-base button-icon-inline note-section-toggle"
            data-collapsed={collapsed || undefined}
            style={{ top: heading.top + Math.round(heading.height / 2) - (notesChrome ? 22 : 0) }}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} section ${heading.label}`}
            aria-expanded={!collapsed}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              toggleSection(heading.key)
            }}
          >
            <ChevronDown aria-hidden="true" />
          </button>
        )
      })}
      {collapsedStylesheet ? <style>{collapsedStylesheet}</style> : null}
      {imageAction && !expandedImage ? (
        <MarkdownImageActionLayer
          x={imageAction.rect.right - 10}
          y={imageAction.rect.top + 8}
          expanded={Boolean(expandedImage)}
          onMouseEnter={() => {
            clearPendingImageActionClose()
            recordImageActionDiagnostic('tray_mouse_enter')
          }}
          onExpand={openImage}
          onEdit={editImage}
          onDelete={() => void deleteImage()}
          onActionPointerDown={recordImageActionButtonPointerDown}
          onActionClick={recordImageActionButtonClick}
          onLayerPointerDownCapture={recordImageActionLayerPointerDownCapture}
        />
      ) : null}
      {pendingImageDelete ? renderImageDeleteConfirmPopover(pendingImageDelete) : null}
      {imageEditAction ? renderImageEditPopover(imageEditAction) : null}
      {linkAction ? renderLinkActionPopover(linkAction) : null}
      {selectionAction ? (
        <MarkdownSelectionActionLayer
          x={selectionAction.rect.left}
          y={selectionAction.rect.bottom + 6}
          onChat={onChatSelection ? chatWithSelection : undefined}
          onMakeCard={() => {
            if (!selectionAction) return
            openCardDraft({
              front: selectionAction.text,
              sourceId: noteId,
              sourceAnchor: selectionAction.text,
            }, 'new-group')
            setSelectionAction(null)
          }}
        />
      ) : null}
      {checkboxAction && onPromoteCheckbox && !disabled ? (
        <MarkdownCheckboxActionLayer
          x={checkboxAction.left - 4}
          y={checkboxAction.lineMiddle}
          onMouseEnter={cancelCheckboxActionClose}
          onMouseLeave={(event) => {
            const relatedTarget = event.relatedTarget instanceof Element ? event.relatedTarget : null
            if (!promotableChecklistItemAt(relatedTarget)) scheduleCheckboxActionClose()
          }}
          onPromote={() => {
            cancelCheckboxActionClose()
            void promoteChecklistItem(checkboxAction.checkboxIndex)
            setCheckboxAction(null)
          }}
          onPromoteWithSubItems={checklistHasPromotableSubItems(checkboxAction.checkboxIndex) ? () => {
            cancelCheckboxActionClose()
            void promoteChecklistItem(checkboxAction.checkboxIndex, true)
            setCheckboxAction(null)
          } : undefined}
        />
      ) : null}
      {checklistContextMenu ? (
        <ActionMenu
          className="chat-context-menu"
          aria-label="Checklist item actions"
          anchorRect={anchoredPointRect(checklistContextMenu.x, checklistContextMenu.y)}
          placement="bottom-start"
          offset={0}
          onDismiss={() => setChecklistContextMenu(null)}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {checklistContextMenu.unlink ? (
            <MenuItem
              onClick={() => {
                unlinkChecklistItem(checklistContextMenu.checkboxIndex)
                setChecklistContextMenu(null)
              }}
            >
              Unlink
            </MenuItem>
          ) : null}
          {checklistContextMenu.promote ? (
            <MenuItem
              onClick={() => {
                void promoteChecklistItem(checklistContextMenu.checkboxIndex)
                setChecklistContextMenu(null)
              }}
            >
              Promote to task
            </MenuItem>
          ) : null}
          {checklistContextMenu.promote && checklistHasPromotableSubItems(checklistContextMenu.checkboxIndex) ? (
            <MenuItem
              onClick={() => {
                void promoteChecklistItem(checklistContextMenu.checkboxIndex, true)
                setChecklistContextMenu(null)
              }}
            >
              {promoteWithSubItemsLabel}
            </MenuItem>
          ) : null}
        </ActionMenu>
      ) : null}
      {objectLinkSearch ? (
        <AnchoredPopover
          className="markdown-insert-popover markdown-object-link-popover markdown-object-link-search"
          role="dialog"
          aria-label="Insert object link"
          anchorRect={anchoredPointRect(objectLinkSearch.left, objectLinkSearch.top)}
          placement="bottom-start"
          offset={0}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <ReferenceResultList
            options={objectLinkResults}
            combobox={objectLinkKeys.listbox}
            emptyLabel={objectReferenceSearchEmptyLabel(searchObjectReferences, 'No matches')}
            onSelect={chooseObjectLinkResult}
          />
        </AnchoredPopover>
      ) : null}
      {expandedImage ? (
        <AssetPreviewOverlay src={expandedImage.src} label={expandedImage.label} style={expandedImageStyle} onClose={() => setExpandedImage(null)} />
      ) : null}
    </div>
  )
}
