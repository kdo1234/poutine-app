/**
 * The edit-undo-menu row of the IPC channel table. ipcComposition.ts spreads it into the
 * table main and the preload import at runtime.
 */
import { message, v } from './ipcContract'

export const editUndoMenuIpcChannels = {
  // edit
  'edit-undo-menu': message<void>()(v.shape<{ editableFocused: boolean; undoLabel: string; redoLabel: string; canUndo: boolean; canRedo: boolean }>()({
    editableFocused: v.boolean,
    undoLabel: v.string,
    redoLabel: v.string,
    canUndo: v.boolean,
    canRedo: v.boolean,
  })),
} as const
