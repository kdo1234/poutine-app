/**
 * Absolute system programs. Scripts pass these to spawn so the program is not taken from PATH.
 * macOS keeps the /bin and /usr/bin paths. Windows uses the Git for Windows usr\bin copy when
 * that tool exists there; Mac-only programs stay on their macOS path.
 */
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { hostPlatform } from '../../electron/platform/host.ts'
import { windowsEnv } from './windowsEnv.mjs'

function windowsGitTool(exeName) {
  if (hostPlatform() !== 'win32') return null
  // ProgramW6432 is the 64-bit Program Files even when ProgramFiles names the x86 one (a 32-bit parent, Git Bash).
  const roots = [windowsEnv('ProgramW6432'), windowsEnv('ProgramFiles'), windowsEnv('ProgramFiles(x86)')].filter((root) => typeof root === 'string' && root.length > 0)
  for (const root of roots) {
    const candidate = join(root, 'Git', 'usr', 'bin', exeName)
    if (existsSync(candidate)) return candidate
  }
  return null
}

function bin(macPath, exeName) {
  return windowsGitTool(exeName) ?? macPath
}

function windowsSystemTar() {
  if (hostPlatform() !== 'win32') return null
  const root = windowsEnv('SystemRoot') ?? windowsEnv('windir')
  if (typeof root !== 'string' || root.length === 0) return null
  const candidate = join(root, 'System32', 'tar.exe')
  return existsSync(candidate) ? candidate : null
}

export const xcrunBin = '/usr/bin/xcrun'
export const codesignBin = '/usr/bin/codesign'
export const securityBin = '/usr/bin/security'
export const shBin = bin('/bin/sh', 'sh.exe')

/** Git bash tools (tr, grep) live beside sh. A direct spawn of bash.exe does not put them on PATH. */
export function unixToolEnv(env = process.env) {
  if (hostPlatform() !== 'win32') return env
  const root = dirname(shBin)
  const current = typeof env.PATH === 'string' ? env.PATH : ''
  const listed = current.split(delimiter).some((part) => part.toLowerCase() === root.toLowerCase())
  if (listed) return env
  return { ...env, PATH: current.length === 0 ? root : `${root}${delimiter}${current}` }
}
export const bashBin = bin('/bin/bash', 'bash.exe')
export const mkdirBin = bin('/bin/mkdir', 'mkdir.exe')
export const psBin = bin('/bin/ps', 'ps.exe')
export const sleepBin = bin('/bin/sleep', 'sleep.exe')
export const cpBin = bin('/bin/cp', 'cp.exe')
export const testBin = bin('/bin/test', 'test.exe')
export const tarBin = windowsSystemTar() ?? bin('/usr/bin/tar', 'tar.exe')
export const zipBin = '/usr/bin/zip'
export const unzipBin = bin('/usr/bin/unzip', 'unzip.exe')
export const pgrepBin = '/usr/bin/pgrep'
export const shasumBin = '/usr/bin/shasum'
export const caffeinateBin = '/usr/bin/caffeinate'
export const niceBin = bin('/usr/bin/nice', 'nice.exe')
export const grepBin = bin('/usr/bin/grep', 'grep.exe')
export const ccBin = '/usr/bin/cc'
export const stdbufBin = '/usr/bin/stdbuf'
export const envBin = '/usr/bin/env'
export const swiftBin = '/usr/bin/swift'
export const sampleBin = '/usr/bin/sample'
export const sourcekitLspBin = '/usr/bin/sourcekit-lsp'
export const swiftInspectBin = '/usr/bin/swift-inspect'
export const sysctlBin = '/usr/sbin/sysctl'
export const lsofBin = '/usr/sbin/lsof'

/** Bare command name → the binding a script passes to spawn. */
export const systemBinBinding = {
  xcrun: 'xcrunBin',
  codesign: 'codesignBin',
  security: 'securityBin',
  sh: 'shBin',
  bash: 'bashBin',
  mkdir: 'mkdirBin',
  ps: 'psBin',
  sleep: 'sleepBin',
  cp: 'cpBin',
  test: 'testBin',
  tar: 'tarBin',
  zip: 'zipBin',
  unzip: 'unzipBin',
  pgrep: 'pgrepBin',
  shasum: 'shasumBin',
  caffeinate: 'caffeinateBin',
  nice: 'niceBin',
  grep: 'grepBin',
  cc: 'ccBin',
  swift: 'swiftBin',
  sample: 'sampleBin',
  'sourcekit-lsp': 'sourcekitLspBin',
  'swift-inspect': 'swiftInspectBin',
  sysctl: 'sysctlBin',
  lsof: 'lsofBin',
}
