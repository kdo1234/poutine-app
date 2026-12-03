import { expect, it } from 'vitest'
import { windowsLoginSwitch, windowsQuitsWhenLastWindowCloses } from './resident'

it('stays up after the last window and writes the Run key through Electron', () => {
  expect(windowsQuitsWhenLastWindowCloses()).toBe(false)
  let open = false
  const sw = windowsLoginSwitch({
    getLoginItemSettings: () => ({ openAtLogin: open }),
    setLoginItemSettings: (settings) => { open = settings.openAtLogin },
  })
  sw?.set(true)
  expect(open).toBe(true)
})
