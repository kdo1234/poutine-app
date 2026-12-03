/** Windows file drag. `startDrag` runs only with a normal non-empty icon. */

export type WindowsDragOutIcon = { isEmpty(): boolean }

export function windowsObjectDragOut(item: {
  file: string | null
  icon: WindowsDragOutIcon
  startDrag: (drag: { file: string; icon: WindowsDragOutIcon }) => void
}): boolean {
  if (!item.file || item.icon.isEmpty()) return false
  item.startDrag({ file: item.file, icon: item.icon })
  return true
}
