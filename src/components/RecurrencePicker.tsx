import { useInsertionEffect, useRef, useState, type ReactNode } from 'react'
import { formatTaskRecurrence, parseTaskRecurrence } from '../domain/taskRecurrence'
import { nowDate, pad2 } from '../domain/dateKeys'
import { cronPresetLastMonthDay, formatCronPreset, parseCronPreset, type CronPreset } from '../domain/cron'
import { CheckboxInput, SelectInput } from './FormAtoms'
import { TextInput } from './TextInput'

const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
const weekdayShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

type RecurrenceMode = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'every' | 'yearly'

const modeOptions: readonly { value: RecurrenceMode; label: string }[] = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'every', label: 'Every N days' },
  { value: 'yearly', label: 'Yearly' },
]

/** The menu's choice for a stored rule. One the app cannot read shows as none, under the field's "Recurrence is invalid" message. */
function recognizedMode(value: string): RecurrenceMode {
  return parseTaskRecurrence(value)?.freq ?? 'none'
}

export type RecurrencePickerProps = {
  /** `recurrence` (default): a task's repeat rule. `cron`: a routine's When, stored as cron. */
  format?: 'recurrence' | 'cron'
  label: string
  value: string
  disabled?: boolean
  invalid?: boolean
  icon?: ReactNode
  describedBy?: string
  onChange: (value: string) => void
  onBlur?: (value: string) => void
}

/**
 * The one recurrence control (B15), for tasks and routines. A task's rule (FR24) is one of the
 * rules `parseTaskRecurrence` accepts, picked from the menu and its controls, with no free-text
 * rule (Custom is not a choice). A routine's When (`format="cron"`) is a preset at a time, or the
 * Advanced (cron) text, which the field's error validates inline.
 */
export function RecurrencePicker(props: RecurrencePickerProps) {
  return props.format === 'cron' ? <CronRecurrencePicker {...props} /> : <TaskRecurrencePicker {...props} />
}

function TaskRecurrencePicker({
  label,
  value,
  disabled = false,
  invalid = false,
  icon,
  describedBy,
  onChange,
  onBlur,
}: RecurrencePickerProps) {
  const parsed = parseTaskRecurrence(value)
  const mode = recognizedMode(value)
  const valueRef = useRef(value)
  useInsertionEffect(() => { valueRef.current = value })

  function emit(next: string) {
    valueRef.current = next
    onChange(next)
  }

  function blur() {
    onBlur?.(valueRef.current)
  }

  function choose(next: string) {
    if (next === 'none') {
      emit('')
      return
    }
    if (next === 'daily' || next === 'weekdays' || next === 'yearly') {
      emit(next)
      return
    }
    if (next === 'weekly') {
      if (parsed?.freq === 'weekly') return
      emit(formatTaskRecurrence({ freq: 'weekly', days: [nowDate().getDay()] }))
      return
    }
    if (next === 'monthly') {
      if (parsed?.freq === 'monthly') return
      emit('monthly:1')
      return
    }
    if (next === 'every') {
      if (parsed?.freq === 'every') return
      emit('every:1')
    }
  }

  function changeMonthDay(text: string) {
    if (!/^\d{1,2}$/u.test(text)) return
    const day = Number(text)
    if (day < 1 || day > 31) return
    emit(`monthly:${day}`)
  }

  function changeEvery(text: string) {
    if (!/^\d{1,3}$/u.test(text)) return
    const days = Number(text)
    if (days < 1 || days > 999) return
    emit(`every:${days}`)
  }

  function toggleDay(day: number, checked: boolean) {
    if (parsed?.freq !== 'weekly') return
    const days = toggledWeekdays(parsed.days, day, checked)
    if (days) emit(formatTaskRecurrence({ freq: 'weekly', days }))
  }

  const described = describedBy ? { 'aria-describedby': describedBy } : {}

  return (
    <div className="recurrence-picker">
      <SelectInput
        label={label}
        icon={icon}
        value={mode}
        disabled={disabled}
        invalid={invalid}
        data-empty={mode === 'none' ? 'true' : undefined}
        onChange={choose}
        onBlur={blur}
        {...described}
      >
        {modeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </SelectInput>
      {mode === 'weekly' && parsed?.freq === 'weekly' ? (
        <WeekdayChecks days={parsed.days} disabled={disabled} onToggle={toggleDay} onBlur={blur} />
      ) : null}
      {mode === 'monthly' && parsed?.freq === 'monthly' ? (
        <span className="recurrence-picker-monthly">
          <span>Day</span>
          <MonthDayInput
            day={parsed.day}
            max={31}
            disabled={disabled}
            invalid={invalid}
            onChange={changeMonthDay}
            onBlur={blur}
            {...described}
          />
          {/* A day the month lacks is its last day (nextRecurrenceDate), so 31 always means the last day. */}
          <small className="recurrence-picker-hint">31 = last day of the month</small>
        </span>
      ) : null}
      {mode === 'every' && parsed?.freq === 'every' ? (
        <span className="recurrence-picker-every">
          <TextInput
            label="Every N days"
            value={String(parsed.days)}
            type="number"
            min={1}
            max={999}
            step={1}
            className="recurrence-picker-number"
            inputMode="numeric"
            disabled={disabled}
            invalid={invalid}
            onChange={changeEvery}
            onBlur={blur}
            {...described}
          />
          <span>days</span>
        </span>
      ) : null}
    </div>
  )
}

/** The weekly days after one checkbox change, sorted; null when it would leave no day. */
/** The "Day of month" number field both pickers show for a monthly recurrence. */
function MonthDayInput({ day, max, disabled, invalid, onChange, onBlur, 'aria-describedby': describedBy }: { day: number; max: number; disabled: boolean; invalid?: boolean; onChange: (text: string) => void; onBlur: () => void; 'aria-describedby'?: string }) {
  return (
    <TextInput
      label="Day of month"
      value={String(day)}
      type="number"
      min={1}
      max={max}
      step={1}
      className="recurrence-picker-number"
      inputMode="numeric"
      disabled={disabled}
      invalid={invalid}
      onChange={onChange}
      onBlur={onBlur}
      aria-describedby={describedBy}
    />
  )
}

function toggledWeekdays(days: readonly number[], day: number, checked: boolean): number[] | null {
  const next = checked ? [...days, day] : days.filter((item) => item !== day)
  return next.length === 0 ? null : [...new Set(next)].sort((left, right) => left - right)
}

function WeekdayChecks({ days, disabled, onToggle, onBlur }: { days: readonly number[]; disabled: boolean; onToggle: (day: number, checked: boolean) => void; onBlur: () => void }) {
  return (
    <div className="recurrence-picker-days" role="group" aria-label="Days of the week">
      {weekdayLabels.map((dayLabel, day) => (
        <CheckboxInput
          key={dayLabel}
          label={dayLabel}
          checked={days.includes(day)}
          disabled={disabled}
          onChange={(checked) => onToggle(day, checked)}
          onBlur={onBlur}
        >
          {weekdayShort[day]}
        </CheckboxInput>
      ))}
    </div>
  )
}

type CronMode = CronPreset['freq'] | 'advanced'

const cronModeOptions: readonly { value: CronMode; label: string }[] = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly on…' },
  { value: 'monthly', label: 'Monthly on…' },
  { value: 'advanced', label: 'Advanced (cron)…' },
]

/** The time a preset runs at when the stored When is not a preset (the daily briefing's 5:00). */
const defaultCronTime = { hour: 5, minute: 0 }

/**
 * A routine's When: Every day, Weekdays, Weekly on days or Monthly on a day, at a time, or the
 * Advanced (cron) text. A cron no preset reads opens in Advanced; a preset can never store an
 * invalid cron.
 */
function CronRecurrencePicker({ label, value, disabled = false, invalid = false, icon, describedBy, onChange, onBlur }: RecurrencePickerProps) {
  const preset = parseCronPreset(value)
  const [advanced, setAdvanced] = useState(() => preset === null)
  const mode: CronMode = advanced || !preset ? 'advanced' : preset.freq
  const valueRef = useRef(value)
  useInsertionEffect(() => { valueRef.current = value })
  const at = preset ? { hour: preset.hour, minute: preset.minute } : defaultCronTime

  function emit(next: CronPreset) {
    const text = formatCronPreset(next)
    valueRef.current = text
    onChange(text)
  }

  function blur() {
    onBlur?.(valueRef.current)
  }

  function choose(next: string) {
    if (next === 'advanced') {
      setAdvanced(true)
      return
    }
    setAdvanced(false)
    if (preset?.freq === next) return
    if (next === 'daily' || next === 'weekdays') emit({ freq: next, ...at })
    else if (next === 'weekly') emit({ freq: 'weekly', days: [1], ...at })
    else if (next === 'monthly') emit({ freq: 'monthly', day: 1, ...at })
  }

  function changeTime(text: string) {
    const match = /^(\d{2}):(\d{2})$/u.exec(text)
    if (!preset || !match) return
    const hour = Number(match[1])
    const minute = Number(match[2])
    if (hour > 23 || minute > 59) return
    emit({ ...preset, hour, minute })
  }

  function changeMonthDay(text: string) {
    if (preset?.freq !== 'monthly' || !/^\d{1,2}$/u.test(text)) return
    const day = Number(text)
    if (day >= 1 && day <= cronPresetLastMonthDay) emit({ ...preset, day })
  }

  function toggleDay(day: number, checked: boolean) {
    if (preset?.freq !== 'weekly') return
    const days = toggledWeekdays(preset.days, day, checked)
    if (days) emit({ ...preset, days })
  }

  const described = describedBy ? { 'aria-describedby': describedBy } : {}

  return (
    <div className="recurrence-picker">
      <SelectInput label={label} icon={icon} value={mode} disabled={disabled} invalid={invalid && mode !== 'advanced'} onChange={choose} onBlur={blur} {...described}>
        {cronModeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </SelectInput>
      {mode === 'weekly' && preset?.freq === 'weekly' ? (
        <WeekdayChecks days={preset.days} disabled={disabled} onToggle={toggleDay} onBlur={blur} />
      ) : null}
      {mode === 'monthly' && preset?.freq === 'monthly' ? (
        <span className="recurrence-picker-monthly">
          <span>Day</span>
          <MonthDayInput day={preset.day} max={cronPresetLastMonthDay} disabled={disabled} onChange={changeMonthDay} onBlur={blur} />
        </span>
      ) : null}
      {mode !== 'advanced' && preset ? (
        <span className="recurrence-picker-time">
          <span>at</span>
          <TextInput
            label="Time"
            value={`${pad2(preset.hour)}:${pad2(preset.minute)}`}
            type="time"
            step={60}
            disabled={disabled}
            onChange={changeTime}
            onBlur={blur}
          />
        </span>
      ) : null}
      {mode === 'advanced' ? (
        <TextInput
          label="Cron expression"
          value={value}
          placeholder="0 5 * * * or @daily"
          className="recurrence-picker-cron"
          spellCheck={false}
          disabled={disabled}
          invalid={invalid}
          onChange={(text) => {
            valueRef.current = text
            onChange(text)
          }}
          onBlur={blur}
          {...described}
        />
      ) : null}
    </div>
  )
}
