import { join } from 'node:path'

/** Windows tar (bsdtar). The Mac extract stays /usr/bin/tar. */
export function windowsPythonArchiveExtract(archive: string, dest: string): { command: string; args: string[]; python: string } {
  const root = process.env.SystemRoot || 'C:\\Windows'
  return { command: join(root, 'System32', 'tar.exe'), args: ['-xzf', archive, '-C', dest], python: join('python', 'python.exe') }
}
