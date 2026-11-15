import { createRootEditorSubscription$, realmPlugin } from '@mdxeditor/editor'
import { $createListNode, $isListItemNode, $isListNode, type ListItemNode, type ListNode } from '@lexical/list'
import { $getNodeByKey, $getSelection, $isRangeSelection, $isTextNode, type LexicalEditor } from 'lexical'

/**
 * Checklist input rule for the rich markdown editor.
 *
 * Lexical's CHECK_LIST shortcut only fires in a top-level paragraph, but typing
 * `- [ ] ` first turns `- ` into a bullet, so the `[ ] ` then lands inside the
 * bullet item as literal text (saved as `* \[ ] item`). This rule finishes the
 * job: when the caret sits right after a `[ ] ` / `[x] ` / `[] ` marker at the
 * start of a bullet item, the marker is removed and that item becomes a real
 * checklist item (earlier/later bullets in the same list stay bullets).
 */
const checklistMarkerPattern = /^\[([ xX]?)\] $/u

type ChecklistMarkerMatch = { key: string; offset: number; checked: boolean }

function $checklistMarkerAtCaret(dirtyLeaves: ReadonlySet<string>): ChecklistMarkerMatch | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed() || selection.anchor.type !== 'text') return null
  const { key, offset } = selection.anchor
  if (!dirtyLeaves.has(key)) return null
  const node = $getNodeByKey(key)
  if (!$isTextNode(node)) return null
  const marker = checklistMarkerPattern.exec(node.getTextContent().slice(0, offset))
  if (!marker) return null
  const item = node.getParent()
  if (!$isListItemNode(item) || item.getFirstChild() !== node) return null
  const list = item.getParent()
  if (!$isListNode(list) || list.getListType() !== 'bullet') return null
  return { key, offset, checked: (marker[1] ?? '').toLowerCase() === 'x' }
}

/** Items that hold only a nested list belong to the item before them. */
function trailingNestedListItems(item: ListItemNode) {
  const nested: ListItemNode[] = []
  let next = item.getNextSibling()
  while ($isListItemNode(next) && $isListNode(next.getFirstChild())) {
    nested.push(next)
    next = next.getNextSibling()
  }
  return nested
}

function $moveItemToChecklist(item: ListItemNode, list: ListNode, checked: boolean) {
  const nested = trailingNestedListItems(item)
  const moved = [item, ...nested]
  const after = (nested[nested.length - 1] ?? item).getNextSiblings()
  const hadItemsBefore = item.getPreviousSibling() !== null
  const previousList = list.getPreviousSibling()
  const target = !hadItemsBefore && $isListNode(previousList) && previousList.getListType() === 'check'
    ? previousList
    : $createListNode('check')
  if (target !== previousList) list.insertAfter(target)
  target.append(...moved)
  if (after.length > 0) {
    const tail = $createListNode('bullet')
    target.insertAfter(tail)
    tail.append(...after)
  }
  if (!hadItemsBefore) list.remove()
  item.setChecked(checked)
}

function $applyChecklistMarker(match: ChecklistMarkerMatch) {
  const node = $getNodeByKey(match.key)
  if (!$isTextNode(node)) return
  const item = node.getParent()
  const list = item?.getParent()
  if (!$isListItemNode(item) || !$isListNode(list)) return
  if (node.getTextContentSize() > match.offset) {
    node.spliceText(0, match.offset, '', true)
  } else {
    node.remove()
    item.selectStart()
  }
  $moveItemToChecklist(item, list, match.checked)
}

function registerChecklistInputRule(editor: LexicalEditor): () => void {
  return editor.registerUpdateListener(({ tags, dirtyLeaves, editorState, prevEditorState }) => {
    if (tags.has('historic') || tags.has('collaboration') || editor.isComposing()) return
    const match = editorState.read(() => $checklistMarkerAtCaret(dirtyLeaves))
    if (!match) return
    // Only the keystroke that completes the marker converts the item.
    const previousPrefix = prevEditorState.read(() => {
      const node = $getNodeByKey(match.key)
      return $isTextNode(node) ? node.getTextContent().slice(0, match.offset) : ''
    })
    if (checklistMarkerPattern.test(previousPrefix)) return
    editor.update(() => $applyChecklistMarker(match))
  })
}

/** MDXEditor plugin that installs the rule on the root editor. */
export function checklistInputRulePlugin() {
  return realmPlugin({
    init(realm) {
      realm.pub(createRootEditorSubscription$, (editor: LexicalEditor) => registerChecklistInputRule(editor))
    },
  })()
}
