import { describe, expect, it } from 'vitest'
import {
  classifyDevServerState,
  devServerUrlFor,
  chooseFirstAvailablePort,
  devElectronDistNeedsRefresh,
  managedStateIsReusable,
  parseAssignedPortRecord,
  parseManagedElectronChildren,
  resolveRequestedStartPort,
  stateMessageLines,
  devAppleEventsUsageDescription,
  updateDevElectronInfoPlist,
  devElectronPrunerRuns,
} from './dev-server-manager.mjs'
import { childCommandListing } from './lib/processListing.mjs'

describe('dev-server-manager helpers', () => {
  it('does not start the Electron.app pruner on Windows', () => {
    expect(devElectronPrunerRuns('darwin')).toBe(true)
    expect(devElectronPrunerRuns('linux')).toBe(true)
    expect(devElectronPrunerRuns('win32')).toBe(false)
  })

  it('parses assigned port records and rejects unusable content', () => {
    expect(parseAssignedPortRecord('{"port":5181}')).toBe(5181)
    expect(parseAssignedPortRecord({ port: '5182' })).toBe(5182)
    expect(parseAssignedPortRecord('{"port":5173.5}')).toBeNull()
    expect(parseAssignedPortRecord('{"port":"abc"}')).toBeNull()
    expect(parseAssignedPortRecord('{bad json')).toBeNull()
    expect(parseAssignedPortRecord(null)).toBeNull()
  })

  it('formats a dev URL from the resolved host and port', () => {
    expect(devServerUrlFor('127.0.0.1', 5190)).toBe('http://127.0.0.1:5190')
  })

  it('updates the dev Electron bundle identity and icon metadata', () => {
    const plist = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<plist version="1.0">',
      '<dict>',
      '<key>CFBundleName</key>',
      '<string>Electron</string>',
      '<key>CFBundleDisplayName</key>',
      '<string>Electron</string>',
      '<key>CFBundleIdentifier</key>',
      '<string>com.github.Electron</string>',
      '<key>CFBundleIconFile</key>',
      '<string>electron.icns</string>',
      '</dict>',
      '</plist>',
    ].join('\n')

    const updated = updateDevElectronInfoPlist(plist)

    expect(updated).toContain('<key>CFBundleName</key>\n<string>Poutine</string>')
    expect(updated).toContain('<key>CFBundleDisplayName</key>\n<string>Poutine</string>')
    expect(updated).toContain('<key>CFBundleIdentifier</key>\n<string>com.poutine.desktop.dev</string>')
    expect(updated).toContain('<key>CFBundleIconFile</key>\n<string>poutine-fry-icon.icns</string>')
    expect(updated).toContain('<key>NSAppleEventsUsageDescription</key>')
    expect(updated).toContain(devAppleEventsUsageDescription())
    expect(devAppleEventsUsageDescription()).toMatch(/Ollama[\s\S]*Send to Inbox/u)
  })

  it('refreshes the generated dev Electron dist only when the Electron version changes', () => {
    const plist = (version, bundleVersion = version) => [
      '<plist version="1.0">',
      '<dict>',
      '<key>CFBundleShortVersionString</key>',
      `<string>${version}</string>`,
      '<key>CFBundleVersion</key>',
      `<string>${bundleVersion}</string>`,
      '</dict>',
      '</plist>',
    ].join('\n')

    expect(devElectronDistNeedsRefresh(plist('42.0.1'), '')).toBe(true)
    expect(devElectronDistNeedsRefresh(plist('42.0.1'), plist('42.0.1'))).toBe(false)
    expect(devElectronDistNeedsRefresh(plist('42.0.2'), plist('42.0.1'))).toBe(true)
    expect(devElectronDistNeedsRefresh(plist('42.0.1', '42.0.2'), plist('42.0.1', '42.0.1'))).toBe(true)
  })

  it('resolves requested start ports using env, assignment, registry, then fallback precedence', () => {
    expect(resolveRequestedStartPort({
      envPort: '6200',
      assignedPort: 5190,
      registryPort: 5180,
      fallbackPort: 5173,
    })).toBe(6200)
    expect(resolveRequestedStartPort({
      envPort: undefined,
      assignedPort: '5190',
      registryPort: 5180,
      fallbackPort: 5173,
    })).toBe(5190)
    expect(resolveRequestedStartPort({
      envPort: undefined,
      assignedPort: null,
      registryPort: '5180',
      fallbackPort: 5173,
    })).toBe(5180)
    expect(resolveRequestedStartPort({
      envPort: undefined,
      assignedPort: null,
      registryPort: undefined,
      fallbackPort: 5173,
    })).toBe(5173)
  })

  it('reuses only live managed states when starting the sandbox app', () => {
    expect(managedStateIsReusable({ state: 'managed-running' })).toBe(true)
    expect(managedStateIsReusable({ state: 'managed-starting' })).toBe(true)
    expect(managedStateIsReusable({ state: 'managed-orphaned' })).toBe(true)
    expect(managedStateIsReusable({ state: 'stopped' })).toBe(false)
    expect(managedStateIsReusable({ state: 'blocked' })).toBe(false)
  })

  it('chooses the first unused port and reports exhausted ranges', async () => {
    const probes = []
    const port = await chooseFirstAvailablePort(5180, async (candidate) => {
      probes.push(candidate)
      return candidate < 5183
    }, 5)

    expect(port).toBe(5183)
    expect(probes).toEqual([5180, 5181, 5182, 5183])

    await expect(chooseFirstAvailablePort(6200, async () => true, 2))
      .rejects.toThrow('No available dev port found from 6200 through 6201')
  })

  it('keeps command lines for a parent\'s children and drops everyone else', () => {
    const stats = ['10 1', '20 10', '21 10', '30 99'].join('\n')
    const commands = ['20 electron .', '21 helper'].join('\n')
    expect(childCommandListing(stats, commands, 10)).toBe('20 10 electron .\n21 10 helper')
    expect(childCommandListing(stats, commands, 0)).toBe('')
  })

  it('keeps only managed Electron children for the matching parent pid', () => {
    const unmanagedElectronPath = ['', 'Applications', 'Electron.app', 'Contents', 'MacOS', 'Electron'].join('/')
    const output = [
      '  300  200 fixtures/app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .',
      '  100  200 fixtures/app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .',
      '  150  200 fixtures/app/.codex/run/electron-dist/Electron.app/Contents/MacOS/Electron .',
      '  250  999 fixtures/app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .',
      `  400  200 ${unmanagedElectronPath} .`,
      '  bad line',
    ].join('\n')

    expect(parseManagedElectronChildren(output, 200)).toEqual([
      {
        pid: 100,
        ppid: 200,
        command: 'fixtures/app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .',
      },
      {
        pid: 150,
        ppid: 200,
        command: 'fixtures/app/.codex/run/electron-dist/Electron.app/Contents/MacOS/Electron .',
      },
      {
        pid: 300,
        ppid: 200,
        command: 'fixtures/app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .',
      },
    ])
    expect(parseManagedElectronChildren(output, undefined)).toEqual([])
  })

  it('classifies registry and port states without touching processes or sockets', () => {
    const managed = {
      managed: true,
      pid: 42,
      port: '5191',
    }

    expect(classifyDevServerState({
      registry: managed,
      basePort: 5173,
      portOpen: true,
      pidAlive: true,
    })).toMatchObject({
      state: 'managed-running',
      registry: { pid: 42, port: 5191, url: 'http://127.0.0.1:5191' },
      portOpen: true,
      pidAlive: true,
    })

    expect(classifyDevServerState({
      registry: { ...managed, url: 'http://localhost:6200' },
      basePort: 5173,
      portOpen: 'blocked',
      pidAlive: true,
    })).toMatchObject({
      state: 'managed-running',
      registry: { port: 5191, url: 'http://localhost:6200' },
      portOpen: 'blocked',
    })

    expect(classifyDevServerState({
      registry: managed,
      basePort: 5173,
      portOpen: false,
      pidAlive: true,
    })).toMatchObject({
      state: 'managed-starting',
      registry: { port: 5191, url: 'http://127.0.0.1:5191' },
    })

    expect(classifyDevServerState({
      registry: managed,
      basePort: 5173,
      portOpen: true,
      pidAlive: false,
    })).toMatchObject({
      state: 'managed-orphaned',
      registry: { port: 5191, url: 'http://127.0.0.1:5191' },
    })

    expect(classifyDevServerState({
      registry: managed,
      basePort: 5173,
      portOpen: false,
      pidAlive: false,
    })).toEqual({
      state: 'stopped',
      registry: null,
      portOpen: false,
      pidAlive: false,
      clearRegistry: true,
    })

    expect(classifyDevServerState({
      registry: null,
      basePort: 5180,
      portOpen: true,
      pidAlive: false,
    })).toEqual({
      state: 'stopped',
      registry: null,
      portOpen: true,
      pidAlive: false,
    })
  })

  it('describes managed dev app states for status output', () => {
    expect(stateMessageLines({
      state: 'managed-running',
      registry: { url: 'http://127.0.0.1:5180', pid: 123 },
      portOpen: true,
    })).toEqual([
      'Poutine dev app is running at http://127.0.0.1:5180',
      'Managed pid: 123',
    ])

    expect(stateMessageLines({
      state: 'managed-running',
      registry: { url: 'http://127.0.0.1:5180', pid: 123 },
      portOpen: 'blocked',
    })).toContain('Port probe was blocked by the sandbox; trusting the live managed pid.')

    expect(stateMessageLines({
      state: 'managed-starting',
      registry: { url: 'http://127.0.0.1:5180', pid: 123 },
    })).toEqual([
      'Poutine dev app process is alive but http://127.0.0.1:5180 is not responding yet.',
      'Managed pid: 123',
    ])

    expect(stateMessageLines({
      state: 'managed-orphaned',
      registry: { url: 'http://127.0.0.1:5180', pid: 123 },
    })).toEqual([
      'Poutine dev app is responding at http://127.0.0.1:5180, but its launcher pid 123 exited.',
      'Run npm run dev:restart to replace the orphaned instance with a freshly managed one.',
    ])

    expect(stateMessageLines({ state: 'stopped' })).toEqual(['Poutine dev app is not running.'])
  })
})
