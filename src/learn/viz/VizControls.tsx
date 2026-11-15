import type { ComponentProps, ReactNode } from 'react'
import { RangeInput, SelectInput } from '../../components/FormAtoms'

type VizRangeProps = Omit<ComponentProps<typeof RangeInput>, 'label' | 'id'> & {
  id: string
  /** Visible name; with `valueText` it names the slider through the row's `<label>`. */
  label: ReactNode
  /** Live readout drawn at the end of the label row. */
  valueText: ReactNode
}

/** A Learn visualisation slider: the label row (name and live value) above a shared `RangeInput`. */
export function VizRange({ id, label, valueText, ...props }: VizRangeProps) {
  return (
    <div className="learn-viz-control">
      <label className="learn-viz-control-label" htmlFor={id}>
        <span>{label}</span>
        <span>{valueText}</span>
      </label>
      <RangeInput {...props} id={id} />
    </div>
  )
}

type VizSelectProps = Omit<ComponentProps<typeof SelectInput>, 'id' | 'controlClassName'> & {
  id: string
  valueText: ReactNode
}

/** A Learn visualisation dropdown: the same label row above a shared `SelectInput`. */
export function VizSelect({ id, label, valueText, children, ...props }: VizSelectProps) {
  return (
    <div className="learn-viz-control">
      <label className="learn-viz-control-label" htmlFor={id}>
        <span>{label}</span>
        <span>{valueText}</span>
      </label>
      <SelectInput {...props} id={id} label={label} controlClassName="field-bare">
        {children}
      </SelectInput>
    </div>
  )
}
