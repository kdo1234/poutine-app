/**
 * Restart the local Ollama process: signal `ollama`, then start the installed
 * binary with `serve`. A launch with no arguments prints a hint and exits, so
 * it is not a running server. The path is a fixed install location, not a PATH lookup.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { runCommand } from '../../commandRunner'
import { linuxToolPaths } from './components'

type ServerSpawn = (file: string, args: readonly string[], options: SpawnOptions) => Pick<ChildProcess, 'unref'>

export async function linuxRestartOllama(deps: {
  run?: (file: string, args: string[], options: { allowFailure: boolean }) => Promise<{ code: number | null }>
  exists?: (path: string) => boolean
  /** Test seam. The default is `node:child_process` `spawn`, which must receive `serve`. */
  spawn?: ServerSpawn
} = {}): Promise<void> {
  const candidates = linuxToolPaths()['ollama-app']
  const exists = deps.exists ?? existsSync
  const exe = candidates.find((path) => exists(path))
  if (!exe) {
    throw new Error(`Ollama is not installed. Install it at ${candidates[0]}.`)
  }
  const run = deps.run ?? ((file, args, options) => runCommand(file, args, options))
  await run('killall', ['-TERM', 'ollama'], { allowFailure: true })
  const launch = deps.spawn ?? spawn
  launch(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true, shell: false }).unref()
}
