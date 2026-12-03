// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Source guards for electron/main.ts: it registers IPC and creates windows at import time, so
// tests cannot import it. These pin the wiring (menu items, managed dev restart, LAN helper
// request options, window destroy order) that no behaviour test can reach.
const root = resolve(__dirname, '../..')
const electronMainSource = readFileSync(resolve(root, 'electron/main.ts'), 'utf8')
const appIpcSource = readFileSync(resolve(root, 'electron/appIpc.ts'), 'utf8')
const lanSyncIpcSource = readFileSync(resolve(root, 'electron/lanSyncIpc.ts'), 'utf8')

describe('electron/main.ts wiring guards', () => {
  it('keeps the Electron application menu aligned with command metadata', () => {
    // The menu's items are electron/applicationMenu.ts's (electron/applicationMenu.test.ts); main
    // builds each registry item and the vault group it owns.
    expect(electronMainSource).toContain('applicationMenuTemplate({')
    expect(electronMainSource).toContain("if (id === 'file.restart')")
    expect(electronMainSource).toContain("commandMenuItem('file.backupVault')")
    expect(electronMainSource).toContain('registerVaultBackupIpc(ipcMain,')
    expect(readFileSync(resolve(root, 'electron/vaultBackupCopy.ts'), 'utf8')).toContain("ipc.handle('app:backupVault'")
    const commandMenuItem = electronMainSource.slice(
      electronMainSource.indexOf('function commandMenuItem'),
      electronMainSource.indexOf('function installApplicationMenu'),
    )
    expect(commandMenuItem).toContain('registerAccelerator: false')
    expect(electronMainSource).not.toContain("{ role: 'viewMenu' }")
    expect(electronMainSource).not.toContain("role: 'forceReload'")
  })

  it('reopens the saved session whenever a window opens with none open: Dock, tray, second launch, an app command (SM10)', () => {
    const tray = readFileSync(resolve(root, 'electron/platform/darwin/tray.ts'), 'utf8')
    expect(tray).toContain("label: 'Open Poutine'")
    expect(electronMainSource).toContain('else void openSavedWindowSession()')
    for (const site of ["app.on('activate'", "app.on('second-instance'", 'pendingAppCommands.push(', "'windows.open': async"]) {
      const start = electronMainSource.indexOf(site)
      expect(start, site).toBeGreaterThan(-1)
      expect(electronMainSource.slice(start, start + 450), site).toContain('openSavedWindowSession()')
    }
    // Only File ▸ New Window, and a first launch with nothing saved, open a blank window.
    expect(electronMainSource.match(/void createWindow\(\)/g)).toHaveLength(2)
    expect(electronMainSource).toContain("if (id === 'file.newWindow') {\n    void createWindow()")
    expect(electronMainSource).toContain('} else {\n    void createWindow()')
  })

  it('restarts the managed dev app through the repo manager instead of npm shell state', () => {
    expect(electronMainSource).toContain('function devRestartWorkspaceRoot()')
    expect(electronMainSource).toContain('function managedDevRegistryNodeExecutable(workspace: string)')
    expect(electronMainSource).toContain("readFileSync(join(workspace, '.codex', 'run', 'app.json'), 'utf8')")
    expect(electronMainSource).toContain('managedDevRegistryNodeExecutable(workspace)')
    expect(electronMainSource).toContain('function nodeExecutableForManagedDevRestart(workspace: string)')
    expect(electronMainSource).toContain("existsSync(join(candidate, 'scripts/dev-server-manager.mjs'))")
    expect(electronMainSource).toContain("spawnDetached(nodeExecutable, ['scripts/dev-server-manager.mjs', 'restart']")
    expect(electronMainSource).toContain("CODEX_WORKSPACE: workspace")
    expect(electronMainSource).toContain('if (canUseManagedDevRestart()) {')
    expect(electronMainSource).not.toContain("spawn('npm', ['run', 'dev:restart']")
    expect(electronMainSource).not.toContain("spawn(process.execPath, ['scripts/dev-server-manager.mjs', 'restart']")
  })

  it('uses the shared current chat file matcher for native SQLite rebuilds', () => {
    // The device index service (the desktop's only index) reads vault files through one loader;
    // main builds no index of its own.
    const vaultIndexFilesSource = readFileSync(resolve(root, 'src/services/deviceIndex/vaultIndexFiles.ts'), 'utf8')
    expect(readFileSync(resolve(root, 'src/services/deviceIndex/indexWriter.ts'), 'utf8')).toContain("import { loadVaultIndexData, loadVaultIndexPaths, type VaultIndexChange, type VaultIndexData } from './vaultIndexFiles'")
    expect(electronMainSource).not.toContain('loadVaultIndexData')
    expect(vaultIndexFilesSource).toContain('chatMetadataListFromRecords, isCurrentChatFilePath, parseVaultMessageLine, vaultChatFileRecordFromText')
    expect(vaultIndexFilesSource).toContain('chatMetadataListFromRecords(this.chatRecords)')
    expect(vaultIndexFilesSource).toContain('vaultChatFileRecordFromText(text, path)')
    expect(vaultIndexFilesSource).not.toContain('function isCurrentChatFilePath(path: string)')
    expect(electronMainSource).not.toContain("function isCurrentChatFilePath(path: string)")
    expect(electronMainSource).not.toContain('parseVaultMessages(await readFile')
    expect(electronMainSource).not.toContain("\\/chats\\/\\d{4}-\\d{2}-\\d{2}")
  })

  it('keeps LAN helper read requests stable across config relaunches', () => {
    expect(electronMainSource).toContain('let lanSyncConfigureRelaunchPromise: Promise<void> | null = null')
    expect(electronMainSource).toContain('if (lanSyncConfigureRelaunchPromise) await lanSyncConfigureRelaunchPromise')
    expect(electronMainSource).toContain("rejectAllPendingLanSyncCommands('LAN sync helper restarting for updated configuration.')")
    expect(electronMainSource).toContain('retry: helperRequestRetry,')
    // Retries only reach a helper once it is configured (electron/lanSyncHelperRequest.ts).
    expect(electronMainSource).toContain('helperConfigured: () => lanSyncConfigured,')
    // The paired-devices read lives with the lan handlers (electron/lanSyncIpc.ts).
    expect(lanSyncIpcSource).toContain("{ timeoutMs: 20_000, timeoutMessage: 'LAN sync helper did not return paired devices in time.' }")
    // The conflicts request names the vault the window asked for, checked as one that window
    // mounted (electron/lanSyncConflictVault.ts; multi-vault runtime). It lives with the other app handlers.
    expect(appIpcSource).toContain('const repoPath = await conflictVaultFor(options, ipcEvent.sender.id)')
    expect(appIpcSource).toContain("{ timeoutMs: 30_000, timeoutMessage: 'LAN sync helper did not return conflicts in time.', fields: { id: '', command: 'list_conflicts', repoPath } }")
  })

  it('gives Codex and Copilot the settings MCP server list, asks natively, and keeps the list main-owned (SEC-10)', () => {
    expect(electronMainSource).not.toContain('agentUserData')
    expect(electronMainSource).toContain('runMcpServers: () => runMcpServersFromSettings(readAppSettingsSync())')
    expect(electronMainSource).toContain('approveTool: (senderId, agent, request) => askNativeQuestion(webContents.fromId(senderId), runMcpToolQuestion(agent, request))')
    expect(electronMainSource).toContain('registerCodingAgentIpc(ipcMain,')
    expect(electronMainSource).not.toContain("ipcMain.handle('coding-agent:set-mcp-servers'")
    expect(readFileSync(resolve(root, 'electron/codingAgentIpc.ts'), 'utf8')).toContain("ipc.handle('coding-agent:set-mcp-servers'")
    expect(electronMainSource).toContain('assertRendererLeavesRunMcpServers(Object.keys(patch))')
    expect(electronMainSource).toContain('addedServerAuth: (server) => runMcpServerCredentials.httpAuth(server)')
    expect(electronMainSource).toContain('forgetCredentials: (servers) => runMcpServerCredentials.forgetUnlisted(servers)')
    expect(electronMainSource).toContain('registerRunMcpServerCredentialsIpc(ipcMain, runMcpServerCredentials, (event, server, host) => askNativeQuestion(event.sender, runMcpSignInQuestion(server, host)))')
    expect(electronMainSource).toContain('browserHistoryConsented(readAppSettingsSync())')
  })

  it('destroys native windows after the close checkpoint so renderer beforeunload cannot block closing', () => {
    expect(electronMainSource).toContain("flushRendererUnsavedData(win, 'window-close')")
    expect(electronMainSource).toContain('if (!win.isDestroyed()) win.destroy()')
    expect(electronMainSource).not.toContain('if (!win.isDestroyed()) win.close()')
  })

  it('saves the renderer\'s reset layout on Reset View, so the kept Settings tab is restored on the next launch', () => {
    const start = appIpcSource.indexOf("ipc.handle('app:resetViewState'")
    const handler = appIpcSource.slice(start, appIpcSource.indexOf('\n  })\n', start))
    expect(handler).toMatch(/isPersistedTabLayout\(options\.layout\)/u)
    expect(handler).toMatch(/replaceWindowTabLayout\(\{[^}]*\blayout,\s*\}\)/u)
    expect(handler).not.toMatch(/workspacePanels: \[\]/u)
  })
  it('never rebuilds the app menu or reads settings for it on a window focus (SM18)', () => {
    const main = electronMainSource
    const body = (start: string) => {
      const from = main.indexOf(start)
      expect(from).toBeGreaterThan(-1)
      return main.slice(from, main.indexOf('\n  })\n', from))
    }
    const focus = body("win.on('focus', () => {")
    expect(focus).not.toMatch(/installApplicationMenu|readAppSettings/)
    expect(focus).toMatch(/syncKeepOnTopMenuItem\(\)/)
    const install = main.slice(main.indexOf('function installApplicationMenu() {'), main.indexOf('\n}\n', main.indexOf('function installApplicationMenu() {')))
    expect(install).toMatch(/applicationMenuRecentVaults \?\?= /)
    expect(install.match(/readAppSettingsSync\(/g) ?? []).toHaveLength(1)
    expect(main).toMatch(/onKeysChanged: \(keys, after\) => \{[^}]*refreshApplicationMenuSettings\(keys, after\)/)
  })
})
