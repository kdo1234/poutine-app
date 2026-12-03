import { join } from 'node:path'

/** GNU tar. The Mac extract stays /usr/bin/tar as well; this owner is the Linux one. */
export function linuxPythonArchiveExtract(archive: string, dest: string): { command: string; args: string[]; python: string } {
  return { command: '/usr/bin/tar', args: ['-xzf', archive, '-C', dest], python: join('python', 'bin', 'python3') }
}
