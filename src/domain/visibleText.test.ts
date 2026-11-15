import { describe, expect, it } from 'vitest'
import { capShownText, showBidiControls, stripBidiControls } from './visibleText'

describe('visible text for approval', () => {
  it('shows every bidi control as a marker and leaves other text alone', () => {
    expect(showBidiControls('invoice\u202Efdp.exe')).toBe('invoice[U+202E]fdp.exe')
    expect(showBidiControls('\u2066a\u2069\u200F\u061C')).toBe('[U+2066]a[U+2069][U+200F][U+061C]')
    expect(showBidiControls('Café 名前 😀')).toBe('Café 名前 😀')
    expect(stripBidiControls('invoice\u202Efdp.exe')).toBe('invoicefdp.exe')
    expect(stripBidiControls('\u2066a\u2069\u200F\u061C b')).toBe('a b')
  })

  it('cuts long text with how many characters were left out, never inside a surrogate pair', () => {
    expect(capShownText('short', 10)).toBe('short')
    expect(capShownText('abcdef', 4)).toBe('abcd\n… 2 more characters')
    expect(capShownText('abcde', 4)).toBe('abcd\n… 1 more character')
    expect(capShownText('ab😀cd', 3)).toBe('ab\n… 3 more characters')
  })
})
