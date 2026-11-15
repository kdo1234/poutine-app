import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { clamp } from '../../domain/clamp.ts'
import { trimTrailingChar } from '../../domain/trailingTrim.ts'
/**
 * `# @slider` annotations in notebook code (PLAN §14.3 S2). Pure, no React:
 *
 *     temperature = 0.7  # @slider 0.1..2.0
 *     k = 3  # @slider 1..10 step 1
 *
 * Each matching line renders a slider above its cell; dragging rewrites the
 * number in the code (so the code stays the source of truth) and re-runs the
 * cell. `parseCellSliders` finds them; `setSliderValue` writes a new value
 * back into the code.
 */

export interface CellSlider {
  /** The variable name, shown as the slider's label. */
  name: string
  /** 0-based line index in the cell's code. */
  line: number
  value: number
  min: number
  max: number
  step: number
  /** Whether every number involved is a whole number: the value is written back without a decimal point. */
  integer: boolean
}

const NUMBER = String.raw`-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?`

// name = <number>  # @slider <min>..<max>[ step <s>]
const SLIDER_LINE = new RegExp(
  String.raw`^(\s*[A-Za-z_]\w*\s*=\s*)(${NUMBER})(\s*#\s*@slider\s+)(${NUMBER})\s*\.\.\s*(${NUMBER})(?:\s+step\s+(${NUMBER}))?\s*$`,
)

function decimalsOf(text: string): number {
  const mantissa = text.toLowerCase().split('e')[0] ?? ''
  const dot = mantissa.indexOf('.')
  return dot < 0 ? 0 : mantissa.length - dot - 1
}

function isWhole(text: string): boolean {
  return /^-?\d+$/.test(text)
}

/** A default step when the annotation gives none: 1 for whole numbers, otherwise fine enough for ~20+ positions. */
function defaultStep(texts: string[], min: number, max: number): number {
  if (texts.every(isWhole)) return 1
  let decimals = Math.max(...texts.map(decimalsOf))
  let step = 10 ** -decimals
  while ((max - min) / step < 20 && decimals < 6) {
    decimals += 1
    step = 10 ** -decimals
  }
  return step
}

/** Every `# @slider` line in `code`, in order. Lines with an empty or inverted range are ignored. */
export function parseCellSliders(code: string): CellSlider[] {
  const sliders: CellSlider[] = []
  markdownTextLines(code).forEach((text, line) => {
    const match = SLIDER_LINE.exec(text)
    if (!match) return
    const [, head = '', valueText = '', , minText = '', maxText = '', stepText] = match
    const value = Number(valueText)
    const min = Number(minText)
    const max = Number(maxText)
    if (![value, min, max].every(Number.isFinite) || !(max > min)) return
    const explicitStep = stepText === undefined ? undefined : Number(stepText)
    const step = explicitStep !== undefined && explicitStep > 0 ? explicitStep : defaultStep([valueText, minText, maxText], min, max)
    const integer = [valueText, minText, maxText, ...(stepText ? [stepText] : [])].every(isWhole)
    sliders.push({ name: (head.split('=')[0] ?? '').trim(), line, value, min, max, step, integer })
  })
  return sliders
}

/** How a slider value is written into the code: an int stays an int; a float keeps at least one decimal so Python still sees a float. */
export function formatSliderValue(slider: Pick<CellSlider, 'step' | 'integer'>, value: number): string {
  if (slider.integer) return String(Math.round(value))
  const decimals = clamp(decimalsOf(String(slider.step)), 1, 10)
  const text = trimTrailingChar(value.toFixed(decimals), '0')
  return text.endsWith('.') ? `${text}0` : text
}

/** Returns `code` with the number on `slider`'s line replaced by `value` (spacing and the comment untouched). */
export function setSliderValue(code: string, slider: CellSlider, value: number): string {
  const lines = markdownTextLines(code)
  const text = lines[slider.line]
  if (text === undefined) return code
  const match = SLIDER_LINE.exec(text)
  if (!match) return code
  const [, head = '', valueText = ''] = match
  lines[slider.line] = `${head}${formatSliderValue(slider, value)}${text.slice(head.length + valueText.length)}`
  return lines.join('\n')
}
