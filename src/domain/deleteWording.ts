import { objectKindDisplayName } from './objectKindConfig'
import type { ObjectKind } from './types'

/** What every delete says when the vault can't answer yet (READ-2: an unknown answer never deletes). */
export const deleteUnknownMessage = 'Unable to delete: try again once the vault finishes indexing.'

/** One wording: `task "Pay rent"`, shown as `Delete task "Pay rent"`. */
export function singleDeleteLabel(kind: ObjectKind, title: string): string {
  return deleteDialogLabel(objectKindDisplayName(kind).toLowerCase(), title)
}

/** The same wording for a thing that is not an object kind (a chat). */
export function deleteDialogLabel(kindName: string, title: string): string {
  return `${kindName} "${title}"`
}
