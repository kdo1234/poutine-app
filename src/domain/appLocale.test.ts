import { afterEach, describe, expect, it } from 'vitest'
import { formatBytes, formatDuration, formatNumber, formatPercent, formatRelative, setSystemLocale } from './appLocale'

afterEach(() => setSystemLocale(undefined))

describe('display number formats (D7, L10N-13)', () => {
  it.each([
    [0, 0, '0'],
    [1234.5, 1, '1,234.5'],
    [3.14159, 2, '3.14'],
    [2, 2, '2.00'],
  ])('formatNumber(%s, %s) is %s', (value, digits, expected) => {
    expect(formatNumber(value, digits)).toBe(expected)
  })

  it('formatNumber with max drops trailing zeros and with no digits groups', () => {
    expect(formatNumber(2.5, { max: 2 })).toBe('2.5')
    expect(formatNumber(1234567)).toBe('1,234,567')
  })

  it('formats a percent from a fraction', () => {
    expect(formatPercent(0.256)).toBe('26%')
    expect(formatPercent(0.256, 1)).toBe('25.6%')
    expect(formatPercent(undefined)).toBe('0%')
  })

  it('formats the eval percent (scaled rounding, no trailing zero) for the eval panels and the eval status text', () => {
    expect(formatPercent(0.955, 1, 'scaled')).toBe('95.5%')
    expect(formatPercent(undefined, 1, 'scaled')).toBe('0%')
    expect(formatPercent(0.96, 1, 'scaled')).toBe('96%')
    expect(formatPercent(0.9545, 1, 'scaled')).toBe('95.5%')
    expect(formatPercent(0.12345, 1, 'scaled')).toBe('12.3%')
    expect(formatPercent(1, 1, 'scaled')).toBe('100%')
    expect(formatPercent(0.96, 1)).toBe('96.0%')
  })

  it.each([
    [0, '0 bytes'],
    [512, '512 bytes'],
    [48_400, '48 KB'],
    [148_000_000, '148 MB'],
    [1_540_000_000, '1.5 GB'],
    [100, '100 bytes'],
    [1, '1 byte'],
    [1000, '1 KB'],
    [50_000_000, '50 MB'],
  ])('formatBytes(%s) is %s', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected)
  })

  it('formatBytes never shows a size above zero as 0 MB, and takes a digits override', () => {
    expect(formatBytes(200_000_000, 1)).toBe('200 MB')
    expect(formatBytes(1_234_000, 1)).toBe('1.2 MB')
    expect(formatBytes(Number.NaN)).toBe('0 bytes')
  })

  it.each([
    [0, '0 sec'],
    [undefined, '0 sec'],
    [-1, '0 sec'],
    [42_000, '42 sec'],
    [303_000, '5 min 3 sec'],
    [65_000, '1 min 5 sec'],
    [3_900_000, '1 hr 5 min'],
  ])('formatDuration(%s) is %s', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected)
  })

  it('keeps fraction digits under a minute only when asked', () => {
    expect(formatDuration(4_250, 1)).toBe('4.3 sec')
    expect(formatDuration(125_000, 1)).toBe('2 min 5 sec')
    expect(formatDuration(900, 1)).toBe('0.9 sec')
    expect(formatDuration(3 * 3_600_000 + 60_000, 1)).toBe('3 hr 1 min')
  })

  it('formats relative time with numeric auto, long and compact', () => {
    const now = Date.UTC(2026, 9, 31, 12)
    expect(formatRelative(now - 10_000, now)).toBe('now')
    expect(formatRelative(now - 5 * 60_000, now)).toBe('5 minutes ago')
    expect(formatRelative(now - 5 * 60_000, now, true)).toBe('5m ago')
    expect(formatRelative(now - 3 * 3_600_000, now)).toBe('3 hours ago')
    expect(formatRelative(now - 86_400_000, now)).toBe('yesterday')
    expect(formatRelative(now - 3 * 86_400_000, now)).toBe('3 days ago')
  })

  it('uses the app locale region for separators', () => {
    setSystemLocale({ tag: 'de_DE' })
    expect(formatNumber(1234.5, 1)).toBe('1.234,5')
  })
})
