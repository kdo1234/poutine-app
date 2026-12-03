import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { ensurePrivateDirectory, removePathIfPresentSync, writeFileAtomicSync } from '../../atomicWrite'
import type { LoginItemApp, LoginSwitch } from '../darwin/resident'

/** A tray-only Linux app stays up after the last window closes. */
export function linuxStaysUpWithNoWindow(): boolean {
  return true
}

/** The tray keeps the process up after the last window closes. */
export function linuxQuitsWhenLastWindowCloses(): boolean {
  return !linuxStaysUpWithNoWindow()
}

/** XDG autostart file. Electron's login-item API is macOS and Windows only. */
export function linuxAutostartFile(home = homedir()): string {
  return join(home, '.config', 'autostart', 'poutine.desktop')
}

function autostartEntry(execPath: string): string {
  const quoted = `'${execPath.replaceAll("'", "'\\''")}'`
  return `[Desktop Entry]\nType=Application\nName=Poutine\nExec=${quoted}\nX-GNOME-Autostart-enabled=true\n`
}

function autostartEnabled(file: string): boolean {
  if (!existsSync(file)) return false
  return !readFileSync(file, 'utf8').includes('X-GNOME-Autostart-enabled=false')
}

function writeAutostart(file: string, execPath: string, enabled: boolean): void {
  if (!enabled) {
    removePathIfPresentSync(file)
    return
  }
  ensurePrivateDirectory(dirname(file))
  writeFileAtomicSync(file, autostartEntry(execPath), { mode: 0o644 })
}

/**
 * Open at login writes `~/.config/autostart/poutine.desktop`.
 * Electron's login-item methods are macOS and Windows only, so this owner
 * answers `getLoginItemSettings` / `setLoginItemSettings` from that file.
 */
export function linuxLoginSwitch(app: LoginItemApp, env: { home?: string; execPath?: string } = {}): LoginSwitch | null {
  const file = linuxAutostartFile(env.home ?? homedir())
  const execPath = env.execPath ?? process.execPath
  const read = () => autostartEnabled(file)
  const write = (enabled: boolean) => { writeAutostart(file, execPath, enabled) }
  app.getLoginItemSettings = () => ({ openAtLogin: read() })
  app.setLoginItemSettings = (settings) => { write(Boolean(settings.openAtLogin)) }
  return { get: read, set: write }
}
