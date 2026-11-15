import { $getRoot, $isElementNode, setDOMUnmanaged, type LexicalEditor, type LexicalNode } from 'lexical'
import { $isLinkNode } from '@lexical/link'
import { isEnterKey } from '../app/keyboardMatch'
import { isPoutineId } from '../domain/ids'
import type { LinkedTaskLineView } from '../domain/noteTaskRow'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import {
  isObjectReferenceId,
  objectReferenceIdFromUrl,
  objectReferenceIdsInMarkdown,
  objectReferenceLinkLines,
  objectReferenceUrl,
} from '../domain/objectReferenceLinks'

const checklistTaskMissingTitle = 'This task was deleted. Promote the item to a new task, or make it a plain checkbox from the notice.'

const renameHandlers = new WeakMap<HTMLInputElement, (taskId: string, name: string) => void>()

/** An anchor Lexical may have sanitized to about:blank, or a real object URL. Ordinary web links are not object links. */
export function isObjectLinkAnchorHref(href: string): boolean {
  const value = href.trim()
  if (objectReferenceIdFromUrl(value)) return true
  return value === 'about:blank'
}

/**
 * The object URL for a rendered anchor. The id stamped on the element wins.
 * Otherwise the anchor's own href, when it is still an object URL. Otherwise
 * the object link at the same position in the markdown. Never the link text:
 * two links can share a label, and a live task name does not match the cache.
 */
export function objectHrefForAnchor(anchor: HTMLAnchorElement, markdown: string, root: ParentNode): string {
  const stamped = anchor.dataset.objectId?.trim() ?? ''
  if (stamped && isObjectReferenceId(stamped)) return objectReferenceUrl(stamped)
  const rendered = anchor.getAttribute('href')?.trim() ?? ''
  if (objectReferenceIdFromUrl(rendered)) return rendered
  if (!isObjectLinkAnchorHref(rendered)) return rendered
  const anchors = Array.from(root.querySelectorAll('a')).filter((candidate) => isObjectLinkAnchorHref(candidate.getAttribute('href') ?? ''))
  const index = anchors.indexOf(anchor)
  const id = index >= 0 ? objectReferenceIdsInMarkdown(markdown)[index] ?? '' : ''
  return id && isObjectReferenceId(id) ? objectReferenceUrl(id) : rendered
}

export function objectLinkContentRoot(anchor: HTMLElement): ParentNode {
  return anchor.closest('.markdown-body-content, .mdxeditor-root-contenteditable') ?? anchor.ownerDocument
}

/** Writes each lexical link's object id onto its DOM anchor. No lexical editor: nothing to stamp. */
export function stampMarkdownObjectIdentities(editor: LexicalEditor | null): void {
  if (!editor || typeof editor.getEditorState !== 'function') return
  editor.getEditorState().read(() => {
    const visit = (node: LexicalNode) => {
      if ($isLinkNode(node)) {
        const id = objectReferenceIdFromUrl(node.getURL())
        const element = editor.getElementByKey(node.getKey())
        if (element instanceof HTMLAnchorElement) {
          if (id) {
            if (element.dataset.objectId !== id) element.dataset.objectId = id
          } else if (element.dataset.objectId) delete element.dataset.objectId
        }
      }
      if ($isElementNode(node)) {
        for (const child of node.getChildren()) visit(child)
      }
    }
    visit($getRoot())
  })
}

export function checklistItemTaskId(element: HTMLElement, markdown: string): string {
  const root = element.closest('.markdown-body-content, .mdxeditor-root-contenteditable') ?? element
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a'))) {
    const id = objectReferenceIdFromUrl(objectHrefForAnchor(anchor, markdown, root))
    if (isPoutineId(id, 'task')) return id
  }
  return ''
}

function anchorText(anchor: HTMLAnchorElement | null) {
  return anchor?.textContent?.replace(/\s+/gu, ' ').trim() ?? ''
}

function syncChip(live: HTMLElement, kind: 'due' | 'assignee', label: string) {
  const existing = live.querySelector<HTMLElement>(`[data-chip="${kind}"]`)
  if (!label) {
    existing?.remove()
    return
  }
  const chip = existing ?? document.createElement('span')
  chip.dataset.chip = kind
  chip.className = 'note-task-chip'
  if (chip.textContent !== label) chip.textContent = label
  if (!existing) live.appendChild(chip)
}

function clearTaskRow(item: HTMLElement) {
  delete item.dataset.taskRow
  delete item.dataset.taskId
  delete item.dataset.taskStatus
  item.querySelector(':scope > .note-task-row-live')?.remove()
  for (const anchor of Array.from(item.querySelectorAll<HTMLAnchorElement>('a'))) {
    if (anchor.getAttribute('tabindex') === '-1') anchor.removeAttribute('tabindex')
    anchor.removeAttribute('aria-hidden')
  }
}

/**
 * Paints linked task lines onto the editor DOM (Lexical owns the markdown, so the
 * row's due date, assignee and a stale-cache name are not part of the file).
 * Idempotent: a second call with the same inputs does not rewrite the DOM.
 */
export function paintLinkedTaskRows(root: HTMLElement, options: {
  markdown: string
  lines?: ReadonlyMap<string, LinkedTaskLineView>
  missingTaskIds?: ReadonlySet<string>
  onRename?: (taskId: string, name: string) => void
}): void {
  for (const item of Array.from(root.querySelectorAll<HTMLElement>('li[role="checkbox"]'))) {
    const taskId = checklistItemTaskId(item, options.markdown)
    const line = taskId ? options.lines?.get(taskId) : undefined
    const missing = Boolean(taskId) && (line?.missing === true || Boolean(options.missingTaskIds?.has(taskId)))
    if (missing) {
      clearTaskRow(item)
      if (item.dataset.taskMissing !== missingObjectLabel) {
        item.dataset.taskMissing = missingObjectLabel
        item.title = checklistTaskMissingTitle
      }
      continue
    }
    if (item.dataset.taskMissing) {
      delete item.dataset.taskMissing
      item.removeAttribute('title')
    }
    if (!line) {
      clearTaskRow(item)
      continue
    }
    item.dataset.taskRow = 'live'
    item.dataset.taskId = line.taskId
    item.dataset.taskStatus = line.status
    const anchor = item.querySelector<HTMLAnchorElement>('a[data-object-id], a[href]')
    const stale = anchorText(anchor) !== line.name
    let live = item.querySelector<HTMLElement>(':scope > .note-task-row-live')
    if (!stale && !line.dueLabel && !line.assigneeLabel) {
      live?.remove()
      if (anchor) {
        anchor.removeAttribute('tabindex')
        anchor.removeAttribute('aria-hidden')
      }
      continue
    }
    if (!live) {
      live = document.createElement('span')
      live.className = 'note-task-row-live'
      live.contentEditable = 'false'
      // Lexical evicts DOM it does not own from its tree; the row would come back on the next paint, and
      // the paint and Lexical's mutation flush would trade it forever and freeze the window.
      setDOMUnmanaged(live)
      item.appendChild(live)
    }
    const nameInput = live.querySelector<HTMLInputElement>('input.note-task-row-name')
    if (!stale) {
      nameInput?.remove()
      if (anchor) {
        anchor.removeAttribute('tabindex')
        anchor.removeAttribute('aria-hidden')
      }
    } else if (anchor) {
      anchor.tabIndex = -1
      anchor.setAttribute('aria-hidden', 'true')
      const input = nameInput ?? document.createElement('input')
      input.className = 'note-task-row-name'
      input.setAttribute('aria-label', 'Task name')
      input.spellcheck = false
      input.dataset.taskId = line.taskId
      if (document.activeElement !== input && input.value !== line.name) input.value = line.name
      input.size = Math.max(line.name.length, 8)
      renameHandlers.set(input, options.onRename ?? (() => undefined))
      if (!nameInput) {
        input.addEventListener('keydown', (event) => {
          event.stopPropagation()
          if (isEnterKey(event)) {
            event.preventDefault()
            input.blur()
          }
        })
        input.addEventListener('pointerdown', (event) => event.stopPropagation())
        input.addEventListener('blur', () => {
          const id = input.dataset.taskId ?? ''
          if (id) renameHandlers.get(input)?.(id, input.value)
        })
        live.prepend(input)
      }
    }
    syncChip(live, 'due', line.dueLabel)
    syncChip(live, 'assignee', line.assigneeLabel)
  }
}

/** Checkbox gutter of a live task row (the status box), not the name, chips or link. */
export function taskRowToggleTarget(event: PointerEvent): string {
  if (event.button !== 0) return ''
  const target = event.target
  if (!(target instanceof Element)) return ''
  if (target.closest('a, input, button, .note-task-row-live')) return ''
  const item = target.closest<HTMLElement>('li[data-task-row="live"]')
  if (!item) return ''
  const rect = item.getBoundingClientRect()
  if (rect.width <= 44) return ''
  if (event.clientX - rect.left > 44) return ''
  return item.dataset.taskId ?? ''
}

const backlinkLineAttribute = 'data-backlink-line'

/**
 * Marks the block that holds the object link on `lineIndex` (zero-based markdown line).
 * No line, or no link on that line, clears the mark. Source view has no rich-text anchors.
 */
export function paintNoteBacklinkLine(root: ParentNode, markdown: string, lineIndex: number | undefined): HTMLElement | null {
  const existing = Array.from(root.querySelectorAll<HTMLElement>(`[${backlinkLineAttribute}]`))
  let target: HTMLElement | null = null
  if (lineIndex !== undefined && Number.isInteger(lineIndex) && lineIndex >= 0) {
    const index = objectReferenceLinkLines(markdown).findIndex((link) => link.line === lineIndex)
    const anchors = index < 0 ? [] : Array.from(root.querySelectorAll('a')).filter((anchor) => {
      return Boolean(anchor.dataset.objectId) || isObjectLinkAnchorHref(anchor.getAttribute('href') ?? '')
    })
    const anchor = anchors[index]
    const block = anchor?.closest('li, p, h1, h2, h3, h4, h5, h6, pre, blockquote')
    if (block instanceof HTMLElement) target = block
    else if (anchor instanceof HTMLElement) target = anchor
  }
  if (target && existing.length === 1 && existing[0] === target) return target
  for (const marked of existing) {
    if (marked !== target) marked.removeAttribute(backlinkLineAttribute)
  }
  if (!target) return null
  target.setAttribute(backlinkLineAttribute, 'true')
  return target
}
