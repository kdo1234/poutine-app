import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as bins from './systemBins.mjs'
import { systemBinBinding } from './systemBins.mjs'

const expected = {
  xcrun: '/usr/bin/xcrun',
  codesign: '/usr/bin/codesign',
  security: '/usr/bin/security',
  sh: '/bin/sh',
  bash: '/bin/bash',
  mkdir: '/bin/mkdir',
  ps: '/bin/ps',
  sleep: '/bin/sleep',
  cp: '/bin/cp',
  test: '/bin/test',
  tar: '/usr/bin/tar',
  zip: '/usr/bin/zip',
  pgrep: '/usr/bin/pgrep',
  shasum: '/usr/bin/shasum',
  caffeinate: '/usr/bin/caffeinate',
  nice: '/usr/bin/nice',
  grep: '/usr/bin/grep',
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
      expect(existsSync(bins[id]), command).toBe(true)
    }
  })
})
