import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeGeneratedFile, writeIfChanged } from './writeIfChanged.mjs'

const dirs = []
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-if-changed-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('writeIfChanged (RULE-2)', () => {
  it('writes a new file, creating its folder', () => {
    const file = path.join(tempDir(), 'a/b/out.txt')
    expect(writeIfChanged(file, 'one\n')).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('one\n')
  })

  it('leaves a file with the same bytes untouched, mtime included', () => {
    const file = path.join(tempDir(), 'out.txt')
    fs.writeFileSync(file, 'same')
    fs.utimesSync(file, 1000, 1000)
    expect(writeIfChanged(file, 'same')).toBe(false)
    expect(fs.statSync(file).mtimeMs).toBe(1_000_000)
  })

  it('writes when the contents differ', () => {
    const file = path.join(tempDir(), 'out.txt')
    fs.writeFileSync(file, 'old')
    fs.utimesSync(file, 1000, 1000)
    expect(writeIfChanged(file, 'new')).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('new')
    expect(fs.statSync(file).mtimeMs).not.toBe(1_000_000)
  })

  it('compares bytes, so binary content round-trips', () => {
    const file = path.join(tempDir(), 'out.bin')
    expect(writeIfChanged(file, new Uint8Array([0, 255, 1]))).toBe(true)
    expect(writeIfChanged(file, new Uint8Array([0, 255, 1]))).toBe(false)
  })

  it('writeGeneratedFile reports Wrote or Unchanged with the path relative to the root', () => {
    const root = tempDir()
    const lines = []
    const original = console.log
    console.log = (line) => lines.push(line)
    try {
      writeGeneratedFile(path.join(root, 'x/y.txt'), 'v', root)
      writeGeneratedFile(path.join(root, 'x/y.txt'), 'v', root)
    } finally {
      console.log = original
    }
    expect(lines).toEqual(['Wrote x/y.txt', 'Unchanged x/y.txt'])
  })
})
