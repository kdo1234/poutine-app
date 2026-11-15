import { isObjectKind } from '../domain/objectKindConfig'

/**
 * The one Rename command (#17, M1; registry id `rename`): it focuses and selects the panel's title
 * field. A panel marks its title control with `data-rename-target` (renameTargetProps): a text field
 * is selected whole; a rich-text body whose first line is the title (a note) gets that line selected.
 * docs/ui-component-strategy.md "Rename flow".
 */

const renameTargetAttribute = 'data-rename-target'

/** The attribute a panel puts on its title control. */
export function renameTargetProps(enabled = true): { 'data-rename-target'?: 'true' } {
  return enabled ? { [renameTargetAttribute]: 'true' } : {}
}

function panelRenameTarget(panelId: string, root: ParentNode): HTMLElement | null {
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(panelId) : panelId.replace(/["\\]/g, '\\$&')
  const panel = root.querySelector(`[data-panel-id="${escaped}"]`)
  return panel?.querySelector<HTMLElement>(`[${renameTargetAttribute}]`) ?? null
}

function selectTitle(marked: HTMLElement) {
  const isField = marked instanceof HTMLInputElement || marked instanceof HTMLTextAreaElement
  // A rich-text editor marks its wrapper; the title is the first line of the editable inside it.
  const target = isField ? marked : marked.querySelector<HTMLElement>('[contenteditable="true"]') ?? marked
  target.focus()
  if (isField) {
    marked.select()
    return
  }
  const firstLine = target.firstElementChild ?? target
  const selection = target.ownerDocument.getSelection()
  if (!selection) return
  const range = target.ownerDocument.createRange()
  range.selectNodeContents(firstLine)
  selection.removeAllRanges()
  selection.addRange(range)
}

/** Focuses and selects the panel's title field; true when the panel has one. */
export function focusPanelRenameTarget(panelId: string, root: ParentNode = document): boolean {
  const target = panelRenameTarget(panelId, root)
  if (!target) return false
  selectTitle(target)
  return true
}

/**
 * Rename after the panel is shown: `show` brings the panel's tab forward, then the title is
 * focused once it renders (a few frames at most; a panel with no title field does nothing).
 */
export function renamePanel(panelId: string, show: (panelId: string) => void, frames = 10): void {
  show(panelId)
  const attempt = (left: number) => {
    if (focusPanelRenameTarget(panelId) || left <= 0) return
    requestAnimationFrame(() => attempt(left - 1))
  }
  requestAnimationFrame(() => attempt(frames))
}

/** Panels that have a title field: every object panel and a chat; list, utility and tool panels do not. */
export function panelHasTitleField(panel: { type: string }): boolean {
  return panel.type === 'chat' || isObjectKind(panel.type)
}
