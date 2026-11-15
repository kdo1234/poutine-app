import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { appIpcChannels } from '../src/platform/appIpcChannels'

/** Channel names passed to `ipc.handle` or `ipc.on` in electron/appIpc.ts. */
function registeredChannels(source: string): string[] {
  return [...source.matchAll(/ipc\.(?:handle|on)\(\s*'([^']+)'/g)].flatMap((match) => {
    const channel = match[1]
    return channel === undefined ? [] : [channel]
  })
}

describe('registerAppIpc stays on the app channel table', () => {
  it('quotes every appIpcChannels key and registers no app:lanSync channel (SEC-1)', () => {
    const app = readFileSync('electron/appIpc.ts', 'utf8')
    const main = readFileSync('electron/main.ts', 'utf8')
    const registered = registeredChannels(app)
    const keys = Object.keys(appIpcChannels)
    // The renderer completion listener stayed in main; every other app row moved here.
    const stillInMain = ['app:flush-unsaved-data-complete']
    expect(registered.filter((channel) => channel.startsWith('app:lanSync'))).toEqual([])
    expect([...registered].sort()).toEqual(keys.filter((key) => !stillInMain.includes(key)).sort())
    for (const key of keys) {
      const quoted = `'${key}'`
      expect(app.includes(quoted) || main.includes(quoted), key).toBe(true)
    }
    for (const channel of stillInMain) {
      expect(main.includes(`ipcMain.on('${channel}'`), channel).toBe(true)
    }
  })
})
