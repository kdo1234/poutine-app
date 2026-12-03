import { expect, it } from 'vitest'
import { macLoginSwitch, macQuitsWhenLastWindowCloses } from './resident'

it('keeps the Mac up with no window and writes the login item through Electron', () => {
  expect(macQuitsWhenLastWindowCloses()).toBe(false)
  let open = false
  const sw = macLoginSwitch({
    getLoginItemSettings: () => ({ openAtLogin: open }),
    setLoginItemSettings: (settings) => { open = settings.openAtLogin },
  })
  expect(sw?.get()).toBe(false)
  sw?.set(true)
  expect(open).toBe(true)
})
