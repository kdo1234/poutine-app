import { join } from 'node:path'
import type { ProtocolClientApp } from '../darwin/protocol'

/** The unpackaged repo binary Windows registers for poutine://. */
export function windowsRepoProtocolTarget(repoRoot: string): { path: string; args: string[] } {
  return {
    path: join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [repoRoot],
  }
}

/** Registers poutine:// for a real profile, pointing at this repo's Electron binary. */
export function windowsRegisterProtocol(app: ProtocolClientApp, options: { isTemporary: boolean }): boolean {
  if (options.isTemporary) return false
  const target = windowsRepoProtocolTarget(process.cwd())
  return app.setAsDefaultProtocolClient('poutine', target.path, target.args)
}
