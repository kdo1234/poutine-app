/** Linux file drag. `startDrag` runs only with a normal non-empty icon. */

export type LinuxDragOutIcon = { isEmpty(): boolean }

export function linuxObjectDragOut(item: {
  file: string | null
  icon: LinuxDragOutIcon
  startDrag: (drag: { file: string; icon: LinuxDragOutIcon }) => void
}): boolean {
  if (!item.file || item.icon.isEmpty()) return false
  item.startDrag({ file: item.file, icon: item.icon })
  return true
}
