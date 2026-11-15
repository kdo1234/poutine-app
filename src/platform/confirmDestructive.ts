import { platformApi } from './platformApi'
import type { ConfirmDestructiveOptions } from './platformApiTypes'

/**
 * CW1: every destructive confirm goes through the platform's own dialog (Electron: a warning
 * message box from main; iOS: PoutineDialog). No platform means no confirm, so nothing is
 * destroyed: there is no window.confirm or in-page fallback.
 */
export async function confirmDestructiveAction(options: ConfirmDestructiveOptions) {
  const api = platformApi()
  if (!api) return false
  const result = await api.confirmDestructive(options)
  return result.confirmed
}

/** The button index of a titled choice, or null when there is no platform or the user cancels. */
export async function confirmDestructiveChoice(options: ConfirmDestructiveOptions & { choices: readonly string[] }): Promise<number | null> {
  const api = platformApi()
  if (!api || options.choices.length === 0) return null
  const result = await api.confirmDestructive({ ...options, choices: [...options.choices] })
  if (!result.confirmed || typeof result.choice !== 'number') return null
  if (!Number.isInteger(result.choice) || result.choice < 0 || result.choice >= options.choices.length) return null
  return result.choice
}

export const deleteUndoableNotice = 'You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.'

/** `notice`: a sentence the delete must also say (e.g. the remote keeps its history, PV6). */
export function deleteConfirmationText(label: string, undoable = false, notice?: string) {
  // CW10: Object ▸ Undo Deleted Object. The trash manifest keeps recent deletes after quit (DU1).
  const base = undoable ? deleteUndoableNotice : 'This cannot be undone.'
  return {
    title: `Delete ${label}`,
    message: notice ? `${base} ${notice}` : base,
    confirmTitle: 'Delete',
    cancelTitle: 'Cancel',
  }
}
