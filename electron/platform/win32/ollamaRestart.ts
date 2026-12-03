/**
 * Restart the Windows Ollama app: end ollama.exe, then start the installed
 * ollama.exe. The path is the fixed install location, not a PATH lookup.
 */
import { existsSync } from 'node:fs'
import { runCommand } from '../../commandRunner'
import { startDetachedApp } from '../../processSupervisor'
import { windowsToolPaths } from './components'

export async function windowsRestartOllama(deps: {
  run?: (file: string, args: string[], options: { allowFailure: boolean }) => Promise<{ code: number | null }>
  exists?: (path: string) => boolean
  start?: (file: string) => void
} = {}): Promise<void> {
  const exe = windowsToolPaths()['ollama-app'][0]
  const exists = deps.exists ?? existsSync
  if (!exe || !exists(exe)) {
    throw new Error(`Ollama is not installed. Install it at ${exe ?? '%LOCALAPPDATA%\\Programs\\Ollama\\ollama.exe'}.`)
  }
  const run = deps.run ?? ((file, args, options) => runCommand(file, args, options))
  await run('taskkill', ['/IM', 'ollama.exe', '/T'], { allowFailure: true })
  const start = deps.start ?? startDetachedApp
  start(exe)
}
