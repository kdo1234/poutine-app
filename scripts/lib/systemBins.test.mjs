import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as bins from './systemBins.mjs'
import { systemBinBinding } from './systemBins.mjs'
import { windowsEnv } from './windowsEnv.mjs'

function win(macPath, exeName) {
  if (process.platform !== 'win32') return macPath
  const roots = [windowsEnv('ProgramW6432'), windowsEnv('ProgramFiles'), windowsEnv('ProgramFiles(x86)')].filter((root) => typeof root === 'string' && root.length > 0)
  for (const root of roots) {
    const candidate = join(root, 'Git', 'usr', 'bin', exeName)
    if (existsSync(candidate)) return candidate
  }
  return macPath
}

const expected = {
  xcrun: '/usr/bin/xcrun',
  codesign: '/usr/bin/codesign',
  security: '/usr/bin/security',
  sh: win('/bin/sh', 'sh.exe'),
  bash: win('/bin/bash', 'bash.exe'),
  mkdir: win('/bin/mkdir', 'mkdir.exe'),
  ps: win('/bin/ps', 'ps.exe'),
  sleep: win('/bin/sleep', 'sleep.exe'),
  cp: win('/bin/cp', 'cp.exe'),
  test: win('/bin/test', 'test.exe'),
  tar: process.platform === 'win32' && windowsEnv('SystemRoot') && existsSync(join(windowsEnv('SystemRoot'), 'System32', 'tar.exe'))
    ? join(windowsEnv('SystemRoot'), 'System32', 'tar.exe')
    : win('/usr/bin/tar', 'tar.exe'),
  zip: '/usr/bin/zip',
  unzip: win('/usr/bin/unzip', 'unzip.exe'),
  pgrep: '/usr/bin/pgrep',
  shasum: '/usr/bin/shasum',
  caffeinate: '/usr/bin/caffeinate',
  nice: win('/usr/bin/nice', 'nice.exe'),
  grep: win('/usr/bin/grep', 'grep.exe'),
  cc: '/usr/bin/cc',
  swift: '/usr/bin/swift',
  sample: '/usr/bin/sample',
  'sourcekit-lsp': '/usr/bin/sourcekit-lsp',
  'swift-inspect': '/usr/bin/swift-inspect',
  sysctl: '/usr/sbin/sysctl',
  lsof: '/usr/sbin/lsof',
}

describe('systemBins', () => {
  it('is the fixed absolute program, and that file is present', () => {
    expect(Object.keys(systemBinBinding).sort()).toEqual(Object.keys(expected).sort())
    for (const [command, id] of Object.entries(systemBinBinding)) {
      expect(bins[id], command).toBe(expected[command])
      expect(bins[id].includes('homebrew'), command).toBe(false)
      if (process.platform === 'darwin') expect(existsSync(bins[id]), command).toBe(true)
    }
  })
})
