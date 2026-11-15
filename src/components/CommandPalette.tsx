import { useEffect, useMemo, useRef, useState } from 'react'
import { mergeSemanticPaletteItems, type CommandPaletteItem } from '../app/commandPaletteModel'
import { cx } from '../app/uiText'
import { CenteredPopup } from './CenteredPopup'
import { TextInput } from './TextInput'
import { ResultList } from './ResultList'
import { requestFrame } from '../platform/animationFrame'
import { EmptyState } from './FormAtoms'
import { SemanticIndexNotice } from './SemanticIndexNotice'
import { useComboboxKeys } from './comboboxKeys'
import { shortcutHint } from '../app/keyboardMatch'
import { useDeviceClass } from '../app/deviceClassContext'
import { paletteRunMode, type OpenClickEvent } from '../app/openModeForClick'
import type { WorkspaceOpenMode } from '../app/types'

export type CommandPaletteRunMode = Extract<WorkspaceOpenMode, 'same-group' | 'new-group' | 'replace-current'>

type CommandPaletteProps = {
  open: boolean
  itemsForQuery: (query: string) => readonly CommandPaletteItem[]
  /** Optional async semantic augmentation; results merge into the object section. */
  semanticItemsForQuery?: (query: string, signal: AbortSignal) => Promise<CommandPaletteItem[]>
  onClose: () => void
  onRun: (item: CommandPaletteItem, mode: CommandPaletteRunMode) => void
}

const semanticSearchWaitMs = 250

export function CommandPalette({ open, itemsForQuery, semanticItemsForQuery, onClose, onRun }: CommandPaletteProps) {
  return (
    <CenteredPopup open={open} title="Command palette" ariaLabel="Command palette" size="lg" hideTitle onClose={onClose} className="command-palette" bodyClassName="command-palette-body">
      {open ? <CommandPaletteContents itemsForQuery={itemsForQuery} semanticItemsForQuery={semanticItemsForQuery} onClose={onClose} onRun={onRun} /> : null}
    </CenteredPopup>
  )
}

function CommandPaletteContents({ itemsForQuery, semanticItemsForQuery, onClose, onRun }: Omit<CommandPaletteProps, 'open'>) {
  const deviceClass = useDeviceClass()
  const [query, setQuery] = useState('')
  const [semanticItems, setSemanticItems] = useState<readonly CommandPaletteItem[]>([])
  const inputRef = useRef<HTMLInputElement | null>(null)
  // Enter and a click open where a plain click opens (a new group), Cmd-Enter and Cmd-click in this
  // group, brought forward (the palette closes, so a background open would show nothing): the one
  // click mapping (openModeForClick), the same from ⌘K and from New Tab (⌘T).
  const modeFor = (event: OpenClickEvent): CommandPaletteRunMode => paletteRunMode(event)
  const baseItems = useMemo(() => itemsForQuery(query), [itemsForQuery, query])
  const visibleItems = useMemo(() => mergeSemanticPaletteItems(baseItems, semanticItems), [baseItems, semanticItems])

  useEffect(() => {
    requestFrame(() => inputRef.current?.focus())
  }, [])

  useEffect(() => {
    setSemanticItems([])
    if (!semanticItemsForQuery || !query.trim()) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const items = await semanticItemsForQuery(query, controller.signal)
          if (!controller.signal.aborted) setSemanticItems(items)
        } catch {
          // best-effort: semantic matches are extra beside the keyword list, and a cancelled search is ignored
        }
      })()
    }, semanticSearchWaitMs)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [query, semanticItemsForQuery])

  const runItem = (item: CommandPaletteItem | undefined, mode: CommandPaletteRunMode) => {
    if (!item || item.action.type === 'none') return
    onRun(item, mode)
    onClose()
  }
  // The search field is a combobox: its keys and aria-activedescendant are the combobox owner's.
  // Enter runs the highlighted row in a new group, Cmd-Enter in this one; Tab moves focus on.
  const keys = useComboboxKeys({
    items: visibleItems,
    open: true,
    resetKey: query,
    tabChooses: false,
    altChooses: true,
    onChoose: (item, event) => runItem(item, modeFor(event ?? {})),
    onClose,
  })

  return (
    <>
        <TextInput
          ref={inputRef}
          controlClassName="field-bare"
          label="Search commands"
          blurOnEnter={false}
          value={query}
          placeholder="Search objects and commands"
          {...keys.fieldProps}
          onChange={setQuery}
          onKeyDown={(event) => { keys.onKeyDown(event) }}
        />
        <ResultList
          listTag="div"
          className="command-palette-list"
          rowClassName="command-palette-row"
          label="Command palette results"
          items={visibleItems}
          itemKey={(item) => item.id}
          combobox={keys.listbox}
          optionClassName={(item) => cx('command-palette-item', `command-palette-item-${item.source}`)}
          emptyOption={false}
          emptyClassName="command-palette-empty"
          empty={<EmptyState className="command-palette-empty">No results</EmptyState>}
          renderRowStart={(item, index) => (
            index === 0 || visibleItems[index - 1]?.category !== item.category
              ? <div className="command-palette-section" aria-hidden="true">{item.category}</div>
              : null
          )}
          onSelect={(item, event) => runItem(item, modeFor(event ?? {}))}
          renderItem={(item) => (
            <>
              <span>
                <strong>{item.title}</strong>
                {item.subtitle ? <small className="command-palette-item-subtitle" data-tooltip={item.subtitle}>{item.subtitle}</small> : null}
              </span>
              {item.accelerator ? <kbd>{shortcutHint(item.accelerator, deviceClass)}</kbd> : null}
            </>
          )}
        />
        <SemanticIndexNotice className="command-palette-notice" />
    </>
  )
}
