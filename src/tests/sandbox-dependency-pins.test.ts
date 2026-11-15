// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const sandboxDir = path.resolve(__dirname, '../../sandbox')

describe('sandbox agent dependency pins', () => {
  it('pins pydantic-ai below 3 in pyproject and the uv lockfile', () => {
    const pyproject = fs.readFileSync(path.join(sandboxDir, 'pyproject.toml'), 'utf8')
    expect(pyproject).toMatch(/"pydantic-ai-slim>=1\.0,<3"/)

    const lock = fs.readFileSync(path.join(sandboxDir, 'uv.lock'), 'utf8')
    expect(lock).toMatch(/\{ name = "pydantic-ai-slim", specifier = ">=1\.0,<3" \}/)
    const locked = /\[\[package\]\]\nname = "pydantic-ai-slim"\nversion = "(\d+)\./.exec(lock)
    expect(Number(locked?.[1])).toBeLessThan(3)
  })
})
