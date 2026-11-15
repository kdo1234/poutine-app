import { describe, expect, it } from 'vitest'
import { formatHourOfDay, formatWeekdayByIndex } from '../dateDisplay'
import { labelFunctions } from './settingLabels'

describe('settingLabels', () => {
  it('weekStartOptionLabel monday is the Monday name, secondsLabel(20) is 20 seconds, and hourOfDayLabel(4) equals formatHourOfDay(4)', () => {
    expect(labelFunctions.weekStartOptionLabel?.('monday')).toBe(formatWeekdayByIndex(1))
    expect(labelFunctions.secondsLabel?.(20)).toBe('20 seconds')
    expect(labelFunctions.hourOfDayLabel?.(4)).toBe(formatHourOfDay(4))
  })
})
