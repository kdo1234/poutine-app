import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertCredentialsNotInArgv, codexApiKey, codexMcpTokenEnvVar, codexRunEnv, secretEnvFileArgs } from './secretEnv'

describe('secretEnvFileArgs', () => {
  it('writes the secrets owner-only in code-point order and names the file, or does nothing for none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'poutine-secret-env-'))
    try {
      expect(secretEnvFileArgs(dir, {})).toEqual([])
      const args = secretEnvFileArgs(dir, { B: '2', A: '1' })
      expect(args).toEqual(['--env-file', join(dir, 'secret-env.json')])
      expect(readFileSync(args[1] ?? '', 'utf8')).toBe('{"A":"1","B":"2"}')
      if (process.platform !== 'win32') expect(statSync(args[1] ?? '').mode & 0o777).toBe(0o600)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('assertCredentialsNotInArgv', () => {
  it.each([
    ['a long secret inside an argument', ['--x', 'Bearer abcdef123'], 'abcdef123'],
    ['a short secret as a whole argument', ['--x', 'ab'], 'ab'],
    ['a short secret as a NAME=value value', ['--env', 'KEY=ab'], 'ab'],
  ])('throws for %s', (_name, args, secret) => {
    expect(() => assertCredentialsNotInArgv(args, [secret])).toThrow('A credential must stay out of the process arguments.')
  })

  it('passes when no secret is in argv, and ignores an empty secret', () => {
    const args = ['--max-processes', '32', 'tab']
    expect(() => assertCredentialsNotInArgv(args, ['ab', '', '  ', 'abcdef123'])).not.toThrow()
    expect(() => assertCredentialsNotInArgv(args, ['ab', '', '32'])).toThrow('A credential')
  })
})

describe('codex credentials', () => {
  it('puts the MCP bearer in the child environment and picks the OpenAI key before the Codex one', () => {
    expect(codexRunEnv({ HOME: '/h' }, 'tok')).toEqual({ HOME: '/h', [codexMcpTokenEnvVar]: 'tok' })
    expect(codexApiKey({ OPENAI_API_KEY: 'o', CODEX_API_KEY: 'c' })).toBe('o')
    expect(codexApiKey({ CODEX_API_KEY: 'c' })).toBe('c')
    expect(codexApiKey({})).toBeUndefined()
  })
})
