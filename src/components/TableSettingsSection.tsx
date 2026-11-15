import { useState } from 'react'
import { useAppSetting } from '../app/useAppSetting'
import { useOllamaShareState } from '../app/useOllamaShareState'
import { ollamaShareSettingsLine } from '../domain/ollamaShare'
import { labelFunctions } from '../domain/settings/settingLabels'
import { asSettingKey, settingEntry, settingsSections, type SettingEntry } from '../domain/settings/settingsTable'
import type { SettingKey, SettingValues } from '../domain/settings/settingTypes'
import { settingStore } from '../services/settingStore'
import { RadioGroup, RangeInput, SelectInput, SettingsToggleRow, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'

/** What the app shell holds for a `shellState` setting: it applies the value and echoes the change. */
type ShellSettingBinding = { value: unknown; onSelect: (next: never) => void }
export type ShellSettingBindings = Partial<Record<SettingKey, ShellSettingBinding>>

type Props = { id: string; bindings?: ShellSettingBindings }

function optionText(entry: SettingEntry, option: string | number): string {
  const computed = entry.ui.labelFrom ? labelFunctions[entry.ui.labelFrom]?.(option) : undefined
  return entry.optionLabels?.[String(option)] ?? computed ?? String(option)
}

function choices(entry: SettingEntry): (string | number)[] {
  if (entry.options) return [...entry.options]
  if (entry.type === 'integer' && entry.min !== null && entry.max !== null) return Array.from({ length: entry.max - entry.min + 1 }, (_, index) => (entry.min ?? 0) + index)
  return []
}

function useBoundSetting(entry: SettingEntry, bindings: ShellSettingBindings | undefined) {
  const key = asSettingKey(entry.key)
  const store = settingStore(key)
  const stored = useAppSetting(store)
  if (!entry.shellState) return { value: stored as unknown, set: (next: unknown) => store.set(next as SettingValues[typeof key]) }
  const binding = bindings?.[key]
  if (!binding) throw new Error(`The setting "${entry.key}" is held by the app shell: pass its binding.`)
  return { value: binding.value, set: (next: unknown) => binding.onSelect(next as never) }
}

function RadioSetting({ entry, bindings }: { entry: SettingEntry; bindings?: ShellSettingBindings }) {
  const { value, set } = useBoundSetting(entry, bindings)
  const options = choices(entry)
  return (
    <RadioGroup
      className={`backend-options ${entry.ui.className ?? ''}`.trim()}
      optionClassName="backend-option"
      label={entry.ui.label ?? entry.key}
      name={entry.key}
      value={String(value)}
      options={options.map((option) => {
        const visible = optionText(entry, option)
        const aria = entry.optionAriaLabels?.[String(option)]
        return aria ? { value: String(option), label: aria, content: visible } : { value: String(option), label: visible }
      })}
      onChange={(next) => set(options.find((option) => String(option) === next) ?? value)}
    />
  )
}

function SelectSetting({ entry, bindings }: { entry: SettingEntry; bindings?: ShellSettingBindings }) {
  const { value, set } = useBoundSetting(entry, bindings)
  const options = choices(entry)
  return (
    <label className="settings-field">
      <span>{entry.ui.label}</span>
      <SelectInput label={entry.ui.ariaLabel ?? entry.ui.label ?? entry.key} value={String(value)} onChange={(next) => set(options.find((option) => String(option) === next) ?? value)}>
        {options.map((option) => (
          <option key={String(option)} value={String(option)}>{optionText(entry, option)}{option === entry.default ? ' (default)' : ''}</option>
        ))}
      </SelectInput>
    </label>
  )
}

function RangeSetting({ entry, bindings }: { entry: SettingEntry; bindings?: ShellSettingBindings }) {
  const { value, set } = useBoundSetting(entry, bindings)
  const [draft, setDraft] = useState<string | null>(null)
  const min = entry.min ?? 0
  const max = entry.max ?? 100
  const clampToRange = (next: number) => Math.min(max, Math.max(min, Math.round(next)))
  const current = Number(value)
  return (
    <div className="settings-font-scale-control">
      <label className="settings-font-scale-range">
        <RangeInput label={entry.ui.ariaLabel ?? entry.key} min={min} max={max} step="1" value={current} onChange={(next) => set(clampToRange(next))} />
      </label>
      <input
        aria-label={entry.ui.label ?? entry.key}
        className="settings-text-input settings-font-scale-number"
        type="text"
        inputMode="numeric"
        pattern="-?[0-9]*"
        size={4}
        value={draft ?? String(current)}
        onChange={(event) => {
          const text = event.currentTarget.value
          setDraft(text)
          if (/^-?\d+$/u.test(text)) set(clampToRange(Number(text)))
        }}
        onBlur={() => setDraft(null)}
      />
      <TextButton type="button" className="settings-font-scale-reset" onClick={() => set(typeof entry.default === 'number' ? entry.default : min)}>Reset</TextButton>
    </div>
  )
}

function ToggleSetting({ entry, bindings }: { entry: SettingEntry; bindings?: ShellSettingBindings }) {
  const { value, set } = useBoundSetting(entry, bindings)
  return <SettingsToggleRow title={entry.ui.label ?? entry.key} checked={value === true} onChange={set} />
}

/** The Share Ollama row's result line: the port shared, or the reason an address off this Mac is not shared. */
function OllamaShareLine() {
  const line = ollamaShareSettingsLine(useOllamaShareState())
  return line ? <StatusLine role={line.error ? 'alert' : 'status'} error={line.error}>{line.text}</StatusLine> : null
}

const controlByName = { toggle: ToggleSetting, radio: RadioSetting, select: SelectSetting, range: RangeSetting } as const

/** One `[[section]]` of the table, drawn (docs/ui-component-strategy.md "Settings sections drawn from the table"). */
export function TableSettingsSection({ id, bindings }: Props) {
  const section = settingsSections.find((candidate) => candidate.id === id)
  if (!section) throw new Error(`There is no settings section "${id}".`)
  const entries = section.keys.map(settingEntry)
  const inline = entries.length === 1 && entries[0]?.ui.control !== 'select'
  return (
    <section className={inline ? 'settings-section settings-inline-section' : 'settings-section'} aria-labelledby={`settings-${section.id}-heading`}>
      <h2 id={`settings-${section.id}-heading`}>{section.title}</h2>
      {entries.map((entry) => {
        const Control = controlByName[entry.ui.control as keyof typeof controlByName]
        if (!Control) throw new Error(`The setting "${entry.key}" names the control "${entry.ui.control}", which this component does not draw.`)
        return <div key={entry.key} className="settings-table-control"><Control entry={entry} bindings={bindings} />{entry.ui.help ? <small>{entry.ui.help}</small> : null}{entry.key === 'ollamaShareEnabled' ? <OllamaShareLine /> : null}</div>
      })}
    </section>
  )
}
