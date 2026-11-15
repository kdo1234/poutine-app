import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { allowUnloadWhileQuitting } from './quitUnloadPolicy'

function fakeContents() {
  let listener: ((event: { preventDefault(): void }) => void) | undefined
  return {
    on: (_event: 'will-prevent-unload', next: (event: { preventDefault(): void }) => void) => { listener = next },
    fire: () => {
      const event = { preventDefault: vi.fn() }
      listener?.(event)
      return event
    },
  }
}

describe('beforeunload veto while quitting', () => {
  it('is ignored while the app quits, so the window closes', () => {
    const contents = fakeContents()
    allowUnloadWhileQuitting(contents, () => true)
    expect(contents.fire().preventDefault).toHaveBeenCalled()
  })

  it('still applies when the app is not quitting (e.g. a stray navigation)', () => {
    const contents = fakeContents()
    allowUnloadWhileQuitting(contents, () => false)
    expect(contents.fire().preventDefault).not.toHaveBeenCalled()
  })

  it('is installed on every app window', () => {
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    const createWindow = main.slice(main.indexOf('async function createWindow('), main.indexOf('function loadDevRendererWithRetry('))
    expect(createWindow).toMatch(/allowUnloadWhileQuitting\(win\.webContents, \(\) => appIsQuitting\)/u)
  })
})
