import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SelectInput, MenuItem, CheckboxInput, EmptyState } from './FormAtoms'
import { SearchInputChrome } from './SearchInput'
import { TextButton } from './TextButton'
import { ActionMenu } from './ActionMenu'
import { modelOptionLabel } from '../domain/modelAvailability'
import { modelPickerGroupedRows, modelPickerRow, type ModelPickerRow, type ModelSetupAction } from '../domain/modelPickerRows'
import { subscribeModelPickerRequests } from '../app/modelPickerRequests'
import { modelSelectKey } from '../services/aiCore'
import { isEnterKey } from '../app/keyboardMatch'
import { filterModelPickerGroups } from '../app/modelPickerFilter'
import type { ModelConfig } from '../domain/types'

/** The model list is long: capped, it opens above the pill clear of the panel header and scrolls. */
const modelMenuStyle = { maxHeight: '24rem' } as const

export type ModelPickerProps = {
  label: string
  /** The chosen model; null chooses the default. */
  value: ModelConfig | null
  /** The models offered; a chosen model outside the list is still listed. */
  options: readonly ModelConfig[]
  /** Label of the empty-value row. The chat pill passes the model name. Omitted: the field has no default row. */
  defaultLabel?: string
  icon?: ReactNode
  disabled?: boolean
  /** The model's name; omitted shows the settled one. The shell passes the live one (Ollama status). */
  optionLabel?: (model: ModelConfig) => string
  /** Why a model cannot run ('' when it can). A not-ready row is greyed with its setup step and cannot be chosen. */
  readinessReason?: (model: ModelConfig) => string
  /** The setup step of the chosen model when it is not ready. */
  onSetup?: (action: ModelSetupAction) => void
  /** `pill`: the composer's pill with a readiness dot; it takes the "Choose Model…" request. */
  variant?: 'field' | 'pill'
  /** The chat this pill belongs to: "Choose Model…" reaches only the pill registered under that chat. */
  chatId?: string
  /** The model the default row stands for, so the pill can show its readiness. */
  defaultModel?: ModelConfig
  /** Class overrides for the select and its wrapper, where the host surface styles the field itself (Settings). */
  controlClassName?: string
  inputClassName?: string
  /** Full label when the closed select clips (A11-11). */
  tooltip?: string
  onChange: (model: ModelConfig | null) => void
}

const noReason = () => ''
const settledLabel = (model: ModelConfig) => modelOptionLabel(model, [])
const menuFallbackPlacements = ['bottom-start'] as const

/**
 * The one model chooser. The field is a select. The chat pill opens a menu with a filter field
 * and a "Show models not installed" box (off: only installed models and coding agents, plus the
 * chosen one); "On this device" heads only models that can run, and a model that cannot run keeps its setup step on its own
 * line. When the chosen model cannot run, its reason and setup button show under the field.
 */
export function ModelPicker({ label, value, options, defaultLabel, icon, disabled, optionLabel, readinessReason = noReason, onSetup, variant = 'field', chatId, defaultModel, controlClassName, inputClassName, tooltip, onChange }: ModelPickerProps) {
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuQuery, setMenuQuery] = useState('')
  const [showUninstalled, setShowUninstalled] = useState(false)
  const closeMenu = () => {
    setMenuOpen(false)
    setMenuQuery('')
  }
  useEffect(() => {
    if (variant !== 'pill' || !chatId) return undefined
    return subscribeModelPickerRequests({
      chatId,
      open: () => {
        setMenuOpen(true)
        triggerRef.current?.focus()
      },
    })
  }, [variant, chatId])
  const labelOf = optionLabel ?? settledLabel
  const listed = useMemo(() => (value && !options.some((model) => modelSelectKey(model) === modelSelectKey(value)) ? [value, ...options] : options), [value, options])
  const currentKey = value ? modelSelectKey(value) : ''
  // Built once per change of their inputs, not per render: the shell re-renders this pill often, and every row
  // asks for its label and readiness. Ready before the menu opens, so opening only draws them.
  const groups = useMemo(() => modelPickerGroupedRows(listed, readinessReason, labelOf), [listed, readinessReason, labelOf])
  const effective = value ?? defaultModel
  const effectiveKey = effective ? modelSelectKey(effective) : ''
  const current = useMemo(() => (effective ? modelPickerRow(effective, readinessReason, labelOf) : null), [effective, readinessReason, labelOf])
  const menuGroups = useMemo(() => (variant === 'pill' && menuOpen
    ? filterModelPickerGroups(groups, { query: menuQuery, showUninstalled, keepKey: effectiveKey || undefined, keyOf: modelSelectKey })
    : []), [variant, menuOpen, groups, menuQuery, showUninstalled, effectiveKey])
  const closedLabel = current?.label || defaultLabel || ''
  const choose = (row: ModelPickerRow) => {
    closeMenu()
    if (!row.ready) {
      if (row.setup) onSetup?.(row.setup)
      return
    }
    const key = modelSelectKey(row.model)
    const defaultKey = defaultModel ? modelSelectKey(defaultModel) : ''
    onChange(defaultKey !== '' && key === defaultKey ? null : row.model)
  }
  // The menu's rows read the latest `choose` through a ref, so their element tree stays the same object while
  // nothing they show changes; the popover then does not re-measure on every render of this pill's owner.
  const chooseRef = useRef(choose)
  useEffect(() => {
    chooseRef.current = choose
  })
  const menuBody = useMemo(() => (!menuOpen ? null : (
    <>
      <div className="model-menu-filter" role="presentation">
        <SearchInputChrome
          label="Filter models and agents"
          placeholder="Filter models and agents"
          value={menuQuery}
          onChange={setMenuQuery}
          onKeyDown={(event) => {
            if (!isEnterKey(event)) return
            event.preventDefault()
            const first = menuGroups.flatMap((entry) => entry.rows).find((row) => row.ready)
            if (first) chooseRef.current(first)
          }}
        />
        <CheckboxInput label="Show models not installed" checked={showUninstalled} onChange={setShowUninstalled}>Show models not installed</CheckboxInput>
      </div>
      {menuGroups.length === 0 ? <EmptyState className="model-menu-no-match">No model matches</EmptyState> : null}
      {menuGroups.map(({ group, rows }) => (
        <div key={group} className="model-menu-group" role="presentation">
          <div className="model-menu-heading">{group}</div>
          {rows.map((row) => {
            const selected = modelSelectKey(row.model) === effectiveKey
            return (
              <MenuItem key={modelSelectKey(row.model)} bare role={row.ready ? 'menuitemradio' : 'menuitem'} aria-checked={row.ready ? selected : undefined} className={row.ready ? undefined : 'model-menu-unavailable'} onClick={() => chooseRef.current(row)}>
                <span className="model-menu-line">
                  <span className="model-menu-check" aria-hidden="true">{selected ? '✓' : ''}</span>
                  <span className="model-menu-text">
                    <span className="model-menu-name">{row.label}</span>
                    {row.setup ? <span className="model-menu-action">{row.setup.label}</span> : null}
                  </span>
                </span>
              </MenuItem>
            )
          })}
        </div>
      ))}
    </>
  )), [menuOpen, menuGroups, menuQuery, showUninstalled, effectiveKey])
  return (
    <span ref={rootRef} className={variant === 'pill' ? 'model-pill' : 'model-picker'} data-chat-id={chatId || undefined} data-ready={current ? String(current.ready) : undefined}>
      {variant === 'pill' && current ? <span className="model-pill-dot" aria-hidden="true" /> : null}
      {variant === 'pill' ? (
        <TextButton ref={triggerRef} className="model-pill-trigger" aria-label={label} aria-haspopup="menu" aria-expanded={menuOpen} disabled={disabled} data-tooltip={tooltip || undefined} value={currentKey} onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}>
          {closedLabel}
        </TextButton>
      ) : (
        <SelectInput
          label={label}
          value={currentKey}
          icon={icon}
          disabled={disabled}
          controlClassName={controlClassName}
          inputClassName={inputClassName}
          data-tooltip={tooltip || undefined}
          onChange={(key) => onChange(listed.find((model) => modelSelectKey(model) === key) ?? null)}
        >
          {defaultLabel === undefined ? null : <option value="">{defaultLabel}</option>}
          {groups.map(({ group, rows }) => (
            <optgroup key={group} label={group}>
              {rows.map((row) => (
                <option key={modelSelectKey(row.model)} value={modelSelectKey(row.model)} disabled={!row.ready && modelSelectKey(row.model) !== currentKey} data-ready={String(row.ready)}>
                  {row.ready ? row.label : `${row.label} — ${row.setup?.label ?? 'not ready'}`}
                </option>
              ))}
            </optgroup>
          ))}
        </SelectInput>
      )}
      {variant === 'pill' && menuOpen ? (
        <ActionMenu className="model-picker-menu" style={modelMenuStyle} data-chat-id={chatId} anchorRef={rootRef} placement="top-start" fallbackPlacements={menuFallbackPlacements} aria-label={label} onDismiss={closeMenu}>
          {menuBody}
        </ActionMenu>
      ) : null}
      {current && !current.ready ? (
        <small className="model-picker-setup" role="status" title={current.reason}>
          <span className={variant === 'pill' ? 'sr-only' : undefined}>{current.reason}</span>
          {current.setup && onSetup ? <> <TextButton variant="subtle" onClick={() => onSetup(current.setup!)}>{current.setup.label}</TextButton></> : null}
        </small>
      ) : null}
    </span>
  )
}
