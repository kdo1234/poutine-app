import { join } from 'node:path'
import type { ProtocolClientApp } from '../darwin/protocol'

/** The unpackaged repo binary Linux registers for poutine://. */
export function linuxRepoProtocolTarget(repoRoot: string): { path: string; args: string[] } {
  return {
    path: join(repoRoot, 'node_modules', 'electron', 'dist', 'electron'),
    args: [repoRoot],
  }
}

/** Registers poutine:// for a real profile, pointing at this repo's Electron binary. */
export function linuxRegisterProtocol(app: ProtocolClientApp, options: { isTemporary: boolean }): boolean {
  if (options.isTemporary) return false
  const target = linuxRepoProtocolTarget(process.cwd())
  return app.setAsDefaultProtocolClient('poutine', target.path, target.args)
}
