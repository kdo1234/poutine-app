import { Fragment, forwardRef, useRef, type ComponentPropsWithoutRef, type HTMLAttributes, type ReactNode } from 'react'
import { AnchoredPopover } from './AnchoredPopover'
import { MenuItem } from './FormAtoms'
import { useOverlayLayer } from './modalLayer'
import { cx } from '../app/uiText'

/**
 * The one app menu owner (item 77 M1, docs/ui-component-strategy.md "Navigation And Actions").
 * Every in-app menu is an `ActionMenu` (an `AnchoredPopover role="menu"`) or, for a dropdown
 * placed by CSS under its button, an `ActionMenuSheet`. Both open the modal owner's menu layer,
 * so focus, arrow keys, Escape and focus return to the invoker are the layer's (KF9, Z3); the
 * menu handles no keys of its own. `poutine/no-raw-menu` fails a literal `role="menu"` anywhere
 * else.
 */
export type ActionMenuEntry = {
  id: string
  label: string
  icon?: ReactNode
  /** The shortcut hint shown at the row end, as the menu bar writes it (e.g. "⌘W"). */
  shortcut?: string
  /** The same chord in the ARIA form ("Meta+W", `ariaKeyShortcut`): the row's `aria-keyshortcuts`. */
  keyShortcuts?: string
  /** A click hint shown at the row end ("⌘-click"), never announced as a key shortcut. */
  hint?: string
  /** Rows of one group sit together; a separator goes between groups. */
  group?: string
  /** Set when the action can't run here: the row is disabled and this is its tooltip. */
  disabledReason?: string
  danger?: boolean
  onSelect: () => void
}

type ActionMenuProps = Omit<ComponentPropsWithoutRef<typeof AnchoredPopover>, 'role' | 'children'> & {
  /** The menu's rows: `MenuItem`s, or `entries` the menu renders. */
  children?: ReactNode
  entries?: readonly ActionMenuEntry[]
}

/** The rows of `entries`, a separator between groups; a pick closes the menu first, then runs. */
function ActionMenuEntries({ entries, onClose }: { entries: readonly ActionMenuEntry[]; onClose?: () => void }) {
  return (
    <>
      {entries.map((entry, index) => (
        <Fragment key={entry.id}>
          {index > 0 && (entry.group ?? '') !== (entries[index - 1]?.group ?? '') ? <div className="action-menu-separator" role="separator" /> : null}
          <MenuItem
            icon={entry.icon}
            shortcut={entry.shortcut}
            keyShortcuts={entry.keyShortcuts}
            hint={entry.hint}
            disabled={Boolean(entry.disabledReason)}
            tooltip={entry.disabledReason}
            className={entry.danger ? 'menu-item-danger' : undefined}
            data-action-id={entry.id}
            onClick={() => {
              onClose?.()
              entry.onSelect()
            }}
          >
            {entry.label}
          </MenuItem>
        </Fragment>
      ))}
    </>
  )
}

export const ActionMenu = forwardRef<HTMLDivElement, ActionMenuProps>(function ActionMenu({ children, entries, ...popoverProps }, ref) {
  return (
    <AnchoredPopover ref={ref} {...popoverProps} role="menu">
      {entries ? <ActionMenuEntries entries={entries} onClose={popoverProps.onDismiss} /> : null}
      {children}
    </AnchoredPopover>
  )
})

type ActionMenuSheetProps = Omit<HTMLAttributes<HTMLDivElement>, 'role'> & {
  /** The menu is open and rendered: its menu layer is open while this is true. */
  active: boolean
  /** Escape closes it through the one Escape stack; without it Escape leaves the sheet alone. */
  onEscape?: () => void
  children: ReactNode
}

/** The panel "..." dropdown: the same menu layer as `ActionMenu`, placed by its CSS class. */
export function ActionMenuSheet({ active, onEscape, className, children, ...divProps }: ActionMenuSheetProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  useOverlayLayer(menuRef, active, { menu: true, onEscape })
  return (
    <div {...divProps} ref={menuRef} className={cx(className)} role="menu">
      {children}
    </div>
  )
}
