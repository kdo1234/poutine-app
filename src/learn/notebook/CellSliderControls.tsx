import { useId } from 'react'
import { RangeInput } from '../../components/FormAtoms'
import { formatSliderValue, type CellSlider } from './cellSliders'

export interface CellSliderControlsProps {
  sliders: CellSlider[]
  disabled?: boolean
  onChange: (slider: CellSlider, value: number) => void
}

function SliderControl({ slider, disabled, onChange }: { slider: CellSlider; disabled: boolean; onChange: (value: number) => void }) {
  const id = useId()
  return (
    <div className="notebook-slider">
      <label className="notebook-slider-label" htmlFor={id}>
        <span className="notebook-slider-name">{slider.name}</span>
        <output className="notebook-slider-value" htmlFor={id}>
          {formatSliderValue(slider, slider.value)}
        </output>
      </label>
      <RangeInput id={id} min={slider.min} max={slider.max} step={slider.step} value={slider.value} disabled={disabled} onChange={onChange} />
    </div>
  )
}

/** One slider per `# @slider` line of a cell (PLAN §14.3 S2), with its live value. */
export function CellSliderControls({ sliders, disabled = false, onChange }: CellSliderControlsProps) {
  if (sliders.length === 0) return null
  return (
    <div className="notebook-cell-sliders">
      {sliders.map((slider) => (
        <SliderControl key={`${slider.line}-${slider.name}`} slider={slider} disabled={disabled} onChange={(value) => onChange(slider, value)} />
      ))}
    </div>
  )
}
