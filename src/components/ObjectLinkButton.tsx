import type { ComponentProps, MouseEvent } from 'react'
import type { WorkspaceOpenMode } from '../app/types'
import { TextButton } from './TextButton'
import { useObjectLink, type ObjectLinkSubject } from './useObjectLink'

type ObjectLinkButtonProps = Omit<ComponentProps<typeof TextButton>, 'onClick' | 'onAuxClick' | 'onContextMenu'> & {
  /** The object the button opens: what its context menu acts on. */
  target: ObjectLinkSubject
  /** Opens the object where the click mapping, or the picked menu row, places it. */
  onOpen: (mode: WorkspaceOpenMode) => void
  /** A menu of the surface's own (a chat's linked object); otherwise the object's context menu. */
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void
}

/**
 * A text button that opens an object (a card, a study page, a note named in a sentence): a
 * `TextButton` with the object link's behaviour (`useObjectLink`: the click mapping, middle-click,
 * the object menu on right-click or long-press).
 */
export function ObjectLinkButton({ target, onOpen, onContextMenu, ...props }: ObjectLinkButtonProps) {
  const link = useObjectLink(target, onOpen, { onContextMenu })
  return <TextButton {...props} {...link} />
}
