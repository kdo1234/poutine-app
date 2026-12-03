/**
 * Linux confine (PORT-1). bubblewrap for Claude Code, the Python agent, and
 * the Learn kernel. Copilot and Codex stay unconfined. Network is shared only
 * when the program must reach the loopback bridge or a model API. The Learn
 * kernel does not.
 */
import { dirname } from 'node:path'
import { existsSync } from 'node:fs'

export const linuxBubblewrapPath = '/usr/bin/bwrap'

export function linuxBubblewrapReady(exists: (path: string) => boolean = existsSync): boolean {
  return exists(linuxBubblewrapPath)
}

export function linuxBubblewrapArgs(options: {
  command: string
  args: readonly string[]
  cwd: string
  readOnly?: readonly string[]
  readWrite?: readonly string[]
  shareNet?: boolean
  /** False binds no program directory: only libraries and zone data, so nothing but the command can be started. */
  systemPrograms?: boolean
  /** True also forbids the sandbox to make user namespaces of its own, and makes its root read-only. */
  sealed?: boolean
}): string[] {
  const system = options.systemPrograms === false
    ? [
      '--ro-bind-try', '/usr/lib', '/usr/lib',
      '--ro-bind-try', '/usr/lib64', '/usr/lib64',
      '--ro-bind-try', '/usr/share/zoneinfo', '/usr/share/zoneinfo',
      // The dynamic loader is reached as /lib or /lib64.
      '--symlink', 'usr/lib', '/lib',
      '--symlink', 'usr/lib64', '/lib64',
    ]
    : [
      '--ro-bind-try', '/usr', '/usr',
      '--ro-bind-try', '/lib', '/lib',
      '--ro-bind-try', '/lib64', '/lib64',
      '--ro-bind-try', '/bin', '/bin',
    ]
  const args = [
    '--die-with-parent',
    '--unshare-user',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    ...(options.sealed ? ['--disable-userns'] : []),
    ...(options.shareNet ? ['--share-net'] : ['--unshare-net']),
    '--proc', '/proc',
    '--dev', '/dev',
    '--tmpfs', '/tmp',
    ...system,
    '--ro-bind-try', '/etc/ssl', '/etc/ssl',
    '--ro-bind-try', '/etc/ca-certificates', '/etc/ca-certificates',
  ]
  const seen = new Set<string>()
  const bind = (flag: '--ro-bind' | '--bind', path: string) => {
    if (!path || path === '/' || seen.has(path)) return
    seen.add(path)
    args.push(flag, path, path)
  }
  bind('--ro-bind', dirname(options.command))
  for (const path of options.readOnly ?? []) bind('--ro-bind', path)
  for (const path of options.readWrite ?? []) bind('--bind', path)
  bind('--bind', options.cwd)
  if (options.sealed) args.push('--remount-ro', '/')
  args.push('--chdir', options.cwd, '--', options.command, ...options.args)
  return args
}

export function linuxConfinedLaunch<T extends { file: string; args: string[]; cwd: string; env: Record<string, string> }>(
  spec: T,
  extra: { readOnly?: readonly string[]; readWrite?: readonly string[]; shareNet?: boolean },
): T {
  return {
    ...spec,
    file: linuxBubblewrapPath,
    args: linuxBubblewrapArgs({
      command: spec.file,
      args: spec.args,
      cwd: spec.cwd,
      readOnly: extra.readOnly,
      readWrite: extra.readWrite,
      shareNet: extra.shareNet,
    }),
  }
}
