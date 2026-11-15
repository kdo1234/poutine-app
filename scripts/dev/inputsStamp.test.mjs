import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { isUpToDate, sandboxHelperHash, writeStamp } from './inputsStamp.mjs'

const temp = useTempDirs('poutine-', { until: 'all' })

const files = {
  'mac/SandboxHelper/Sources/main.swift': 'main',
  'mac/SandboxHelper/Sources/Sub/Other.swift': 'other',
  'mac/SandboxHelper/Package.swift': 'package',
  'scripts/build-sandbox-helper.mjs': 'build',
  'scripts/lib/codesignIdentity.mjs': 'sign',
}

describe('sandbox helper build stamp', () => {
  let root
  beforeEach(() => {
    root = temp.make('inputs-stamp-')
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), text)
    }
  })

  it('keeps the hash when nothing changed', () => {
    expect(sandboxHelperHash(root, 'release', {})).toBe(sandboxHelperHash(root, 'release', {}))
  })

  it.each(Object.keys(files))('changes the hash when %s changes', (path) => {
    const before = sandboxHelperHash(root, 'release', {})
    writeFileSync(join(root, path), 'changed')
    expect(sandboxHelperHash(root, 'release', {})).not.toBe(before)
  })

  it('changes the hash with the signing identity and the config', () => {
    const before = sandboxHelperHash(root, 'release', {})
    expect(sandboxHelperHash(root, 'release', { POUTINE_HELPER_SIGN_IDENTITY: 'abc' })).not.toBe(before)
    expect(sandboxHelperHash(root, 'debug', {})).not.toBe(before)
  })

  it('is up to date only with the binary present and the stamp equal', () => {
    const binary = join(root, 'helper')
    const stamp = `${binary}.inputs`
    const hash = sandboxHelperHash(root, 'release', {})
    expect(isUpToDate(binary, stamp, hash)).toBe(false)
    writeStamp(stamp, hash)
    expect(isUpToDate(binary, stamp, hash)).toBe(false)
    writeFileSync(binary, 'x')
    expect(isUpToDate(binary, stamp, hash)).toBe(true)
    expect(isUpToDate(binary, stamp, 'other')).toBe(false)
  })
})
