import { describe, expect, it } from 'vitest'
import { readSystemLocale } from './systemLocale'

describe('readSystemLocale (D4)', () => {
  const defaults = (values: Record<string, unknown>) => (key: string) => values[key]

  it.each([
    [{}, { tag: 'en-US' }],
    [{ AppleICUForce24HourTime: true }, { tag: 'en-US', hourCycle: 'h23' }],
    [{ AppleICUForce12HourTime: true, AppleFirstWeekday: { gregorian: 2 } }, { tag: 'en-US', hourCycle: 'h12', firstWeekday: 2 }],
    [{ AppleFirstWeekday: { gregorian: 0 } }, { tag: 'en-US' }],
    [{ AppleFirstWeekday: 'monday' }, { tag: 'en-US' }],
  ])('reports the macOS clock and week defaults %o', (values, expected) => {
    expect(readSystemLocale('en-US', defaults(values))).toEqual(expected)
  })

  it('reports the tag alone off macOS or when a default throws', () => {
    expect(readSystemLocale('en-GB', undefined)).toEqual({ tag: 'en-GB' })
    expect(readSystemLocale('en-GB', () => { throw new Error('no defaults') })).toEqual({ tag: 'en-GB' })
  })
})
