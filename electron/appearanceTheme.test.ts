import { describe, expect, it } from 'vitest'
import { applyAppearanceTheme, themeSourceForPreference, windowBackgroundColor } from './appearanceTheme'

describe('appearance theme (SM4)', () => {
  it.each([['dark', 'dark'], ['light', 'light'], ['system', 'system'], [undefined, 'system'], ['sepia', 'system']])('%s sets themeSource %s', (preference, source) => {
    expect(themeSourceForPreference(preference)).toBe(source)
  })

  it('sets native UI to the chosen theme and repaints live windows with its background', () => {
    const nativeTheme: { themeSource: 'system' | 'light' | 'dark', shouldUseDarkColors: boolean } = { themeSource: 'system', shouldUseDarkColors: false }
    const painted: string[] = []
    const live = { isDestroyed: () => false, setBackgroundColor: (color: string) => { painted.push(color) } }
    const gone = { isDestroyed: () => true, setBackgroundColor: () => { throw new Error('destroyed window painted') } }
    Object.defineProperty(nativeTheme, 'shouldUseDarkColors', { get: () => nativeTheme.themeSource === 'dark' })
    applyAppearanceTheme(nativeTheme, 'dark', [live, gone])
    expect(nativeTheme.themeSource).toBe('dark')
    expect(painted).toEqual([windowBackgroundColor(true)])
    expect(windowBackgroundColor(false)).not.toBe(windowBackgroundColor(true))
  })
})
