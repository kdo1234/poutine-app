/**
 * Absolute git. Scripts pass this to execFileSync so git is not taken from PATH.
 * macOS keeps /usr/bin/git. Windows uses the Git for Windows command the app's scripts can start.
 */
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { hostPlatform } from '../../electron/platform/host.ts'
import { windowsEnv } from './windowsEnv.mjs'

function resolveGitBin() {
  if (hostPlatform() !== 'win32') return '/usr/bin/git'
  // ProgramW6432 is the 64-bit Program Files even when ProgramFiles names the x86 one (a 32-bit parent, Git Bash).
  const roots = [windowsEnv('ProgramW6432'), windowsEnv('ProgramFiles'), windowsEnv('ProgramFiles(x86)')].filter((root) => typeof root === 'string' && root.length > 0)
  const candidates = roots.map((root) => join(root, 'Git', 'cmd', 'git.exe'))
  const onPath = (windowsEnv('PATH') ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, 'git.exe'))
  return [...candidates, ...onPath].find((candidate) => existsSync(candidate)) ?? candidates[0] ?? 'git.exe'
}

export const gitBin = resolveGitBin()
