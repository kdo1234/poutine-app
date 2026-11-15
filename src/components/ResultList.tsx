import type { MouseEvent, ReactNode } from 'react'
import { cx } from '../app/uiText'
import type { ComboboxListbox } from './comboboxKeys'
import { MenuItem } from './FormAtoms'

export type ResultListProps<Item> = {
  items: readonly Item[]
  itemKey: (item: Item) => string
  /** A row's content inside its `MenuItem` (`button-menu-row`) option. */
  renderItem: (item: Item) => ReactNode
  onSelect: (item: Item, event?: MouseEvent<HTMLButtonElement>) => void
  /** The row shown when there are no items (a disabled option, unless `emptyOption` is false). */
  empty: ReactNode
  /** Accessible name of the listbox. */
  label?: string
  className?: string
  optionClassName?: string | ((item: Item, index: number) => string | false | undefined)
  emptyClassName?: string
  /** The combobox owner's list (`useComboboxKeys(...).listbox`): ids, the highlighted option and hover. */
  combobox?: ComboboxListbox
  /** A scrolling block list (the command palette) uses `div`. The default is `span`. */
  listTag?: 'div' | 'span'
  /** Wraps each option. A section label rendered by `renderRowStart` sits in that wrapper, not in the option. */
  rowClassName?: string
  renderRowStart?: (item: Item, index: number) => ReactNode
  /** False when the empty state is not itself an option (the command palette's "No results"). */
  emptyOption?: boolean
}

/**
 * A listbox of selectable result rows with a no-match row (docs/ui-component-strategy.md
 * "Reference Controls"). Choosing a row keeps focus in the field that drives the list.
 * `ReferenceResultList` renders object references with it; the chat composer's slash-command
 * and `/model` menus render command rows. The keys and `aria-activedescendant` are the combobox
 * owner's (`useComboboxKeys`, passed as `combobox`).
 */
export function ResultList<Item>({
  items,
  itemKey,
  renderItem,
  onSelect,
  empty,
  label,
  className,
  optionClassName,
  emptyClassName,
  combobox,
  listTag = 'span',
  rowClassName,
  renderRowStart,
  emptyOption = true,
}: ResultListProps<Item>) {
  const ListTag = listTag
  const optionClass = (item: Item, index: number) => cx(
    typeof optionClassName === 'function' ? optionClassName(item, index) : optionClassName,
    index === combobox?.highlightedIndex && 'is-selected',
  )
  return (
    <ListTag className={className} role="listbox" aria-label={label} id={combobox?.id}>
      {items.length > 0 ? items.map((item, index) => {
        const option = (
          <MenuItem
            bare
            {...combobox?.optionProps(index)}
            className={optionClass(item, index)}
            role="option"
            key={rowClassName ? undefined : itemKey(item)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => onSelect(item, event)}
          >
            {renderItem(item)}
          </MenuItem>
        )
        if (!rowClassName) return option
        return (
          <div key={itemKey(item)} className={rowClassName}>
            {renderRowStart?.(item, index)}
            {option}
          </div>
        )
      }) : emptyOption ? (
        <span className={emptyClassName} role="option" aria-disabled="true">{empty}</span>
      ) : (
        <span className={emptyClassName}>{empty}</span>
      )}
    </ListTag>
  )
}
