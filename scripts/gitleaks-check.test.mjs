import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitleaksArgs } from './gitleaks-check.mjs'

const repoRoot = join(import.meta.dirname, '..')

function toolMissing(result) {
  return `${result.stderr ?? ''}`.includes('gitleaks did not start')
}

function check(text, name = 'sample.ts') {
  const dir = mkdtempSync(join(tmpdir(), 'poutine-gitleaks-'))
  try {
    const file = join(dir, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    return spawnSync(process.execPath, ['scripts/gitleaks-check.mjs', '--files', file], { cwd: repoRoot, encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('secret scan (security:secrets:check)', () => {
  it('scans the git history, or one file, with the repo config and redacted output', () => {
    expect(gitleaksArgs()).toEqual(['git', '--config', '.gitleaks.toml', '--no-banner', '--redact', '--verbose', '--exit-code', '1', '--log-level', 'warn', '.'])
    expect(gitleaksArgs('src/a.ts').slice(0, 1)).toEqual(['dir'])
    expect(gitleaksArgs('src/a.ts').at(-1)).toBe('src/a.ts')
  })

  it('fails a file with a token, and does not print the token', () => {
    const token = ['ghp', 'Z9yX8wV7uT6sR5qP4oN3mL2kJ1iH0gF9eD8c'].join('_')
    const result = check(`const k = "${token}"\n`)
    expect(`${result.stdout}${result.stderr}`).not.toContain(token)
    // gitleaks is the installed scanner. Without it, the script names the miss and still hides the token.
    if (toolMissing(result)) {
      expect(result.stderr).toMatch(/gitleaks did not start/u)
      expect(result.status).not.toBe(0)
      return
    }
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('1 with leaks')
  })

  it('passes a CryptoKit key type, which only names a type', () => {
    const result = check('let signingKey: P256.Signing.PrivateKey = P256.Signing.PrivateKey()\n')
    if (toolMissing(result)) {
      expect(result.stderr).toMatch(/gitleaks did not start/u)
      expect(result.status).not.toBe(0)
      return
    }
    expect(result.stdout).toContain('1 files, 0 with leaks')
    expect(result.status).toBe(0)
  })

  it('still fails a key literal on a CryptoKit line', () => {
    const token = ['ghp', 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6J7k8'].join('_')
    const result = check(`let key: P256.Signing.PrivateKey = load(token: "${token}")\n`)
    expect(`${result.stdout}${result.stderr}`).not.toContain(token)
    if (toolMissing(result)) {
      expect(result.stderr).toMatch(/gitleaks did not start/u)
      expect(result.status).not.toBe(0)
      return
    }
    expect(result.status).toBe(1)
  })

  it('gives every allowlist in .gitleaks.toml a description', () => {
    const config = readFileSync(join(repoRoot, '.gitleaks.toml'), 'utf8')
    const blocks = config.split('[[allowlists]]').slice(1)
    expect(blocks.length).toBeGreaterThan(0)
    for (const block of blocks) expect(block).toMatch(/^\s*description = "[^"\n]{10,240}"$/mu)
  })
})
