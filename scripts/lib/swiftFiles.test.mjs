import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { listCheckedSwiftFiles } from './swiftFiles.mjs'

describe('listCheckedSwiftFiles', () => {
  it('lists the Swift files on disk and never a generated one', () => {
    const files = listCheckedSwiftFiles(process.cwd())
    expect(files.length).toBeGreaterThan(0)
    expect(files.every((file) => file.endsWith('.swift') && !file.endsWith('.generated.swift') && existsSync(file))).toBe(true)
    expect(files).toContain('swift/PoutineIndexCore/Sources/PoutineIndexEngine/IndexEngineContext.swift')
  })
})
