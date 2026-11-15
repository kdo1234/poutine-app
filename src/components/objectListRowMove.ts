import type { DockRowMove, DockRowMoves } from '../app/types'

/** A row's keyboard move (X8, J12-1): ⌥↑/⌥↓ reorder, ⌥→/⌥← indent and outdent where it applies. */
export type ObjectPreviewRowMove = DockRowMoves

const rowMoveLabels: Record<DockRowMove, string> = { up: 'Moved up', down: 'Moved down', indent: 'Made a subtask', outdent: 'Moved out a level' }

/** Runs a row move and speaks what it did; the key handler and the menu entries share it. */
export function runRowMove(move: ObjectPreviewRowMove, wanted: DockRowMove, title: string, announce?: (message: string) => void): boolean {
  const moved = move.onMove(wanted)
  if (moved) announce?.(`${rowMoveLabels[wanted]}: ${title}`)
  return moved
}
