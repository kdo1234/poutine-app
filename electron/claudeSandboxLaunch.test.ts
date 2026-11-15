import { chmodSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { claudeQueryOptions } from './codingAgentPolicy'
import { claudeCodeNotInstalledMessage } from '../src/domain/codingAgentHarness'
import { claudeSandboxLaunch } from './claudeSandboxLaunch'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })
const mcpUrl = 'http://127.0.0.1:9/mcp'

function fakeClaudeBinary(): string {
  const binary = join(temp.make('poutine-claude-bin-'), 'claude')
  writeFileSync(binary, '#!/bin/sh\nexit 0\n')
  chmodSync(binary, 0o755)
  return binary
}

describe('claudeSandboxLaunch (SEC-3)', () => {
  it('copies the CA files the child trusts into the scratch directory, and drops one that does not exist', () => {
    const dir = temp.make('poutine-claude-bin-')
    const scratch = temp.make('poutine-claude-scratch-')
    const binary = join(dir, 'claude')
    writeFileSync(binary, '#!/bin/sh\nexit 0\n')
    chmodSync(binary, 0o755)
    const company = join(dir, 'system-ca.pem')
    writeFileSync(company, 'COMPANY CA\n')
    const launch = claudeSandboxLaunch({
      helper: '/usr/bin/false',
      binary,
      vault: '/private/tmp/vault',
      scratch,
      proxyPort: 43123,
      mcpUrl,
      args: ['-p'],
      env: { PATH: '/usr/bin', NODE_EXTRA_CA_CERTS: company, SSL_CERT_FILE: join(dir, 'missing.pem') },
    })
    const envArgs = launch.args.filter((item, index) => launch.args[index - 1] === '--env')
    const copied = join(scratch, 'ca', 'node_extra_ca_certs-system-ca.pem')
    expect(envArgs).toContain(`NODE_EXTRA_CA_CERTS=${copied}`)
    expect(readFileSync(copied, 'utf8')).toBe('COMPANY CA\n')
    expect(envArgs.some((item) => item.startsWith('SSL_CERT_FILE='))).toBe(false)
  })

  it('asks the helper for the vault-read profile and forces the local proxy', () => {
    const dir = temp.make('poutine-claude-bin-')
    const scratch = temp.make('poutine-claude-scratch-')
    try {
      const binary = join(dir, 'claude')
      writeFileSync(binary, '#!/bin/sh\nexit 0\n')
      chmodSync(binary, 0o755)
      const resolved = realpathSync(binary)
      const token = 'mcp-token-value'
      const options = claudeQueryOptions({
        cwd: '/private/tmp/vault',
        env: { PATH: '/usr/bin' },
        mcpUrl,
        mcpToken: token,
        claudeCodePath: binary,
      })
      const launch = claudeSandboxLaunch({
        helper: '/usr/bin/false',
        binary,
        vault: '/private/tmp/vault',
        scratch,
        proxyPort: 43123,
        mcpUrl,
        args: ['-p', '--mcp-config', JSON.stringify({ mcpServers: options.mcpServers })],
        env: {
          ANTHROPIC_API_KEY: 'anthropic-secret-value',
          AWS_SECRET_ACCESS_KEY: 'aws-secret-value',
          OPENAI_API_KEY: 'openai-secret-value',
          GITHUB_TOKEN: 'github-token-value',
          PATH: '/usr/bin',
          HTTPS_PROXY: 'http://evil.example',
          NO_PROXY: '*',
          lowercase: 'no',
        },
      })
      expect(launch).toMatchObject({ file: '/usr/bin/false', cwd: scratch, env: {} })
      expect(launch.args.slice(0, 13)).toEqual([
        'run',
        '--runtime', dirname(resolved),
        '--scratch', scratch,
        '--read-only', '/private/tmp/vault',
        '--work-dir', '/private/tmp/vault',
        '--local-port', '43123',
        '--mcp-port', '9',
      ])
      const joined = launch.args.join('\n')
      for (const secret of ['anthropic-secret-value', 'aws-secret-value', 'openai-secret-value', 'github-token-value', token, 'Bearer']) {
        expect(joined).not.toContain(secret)
      }
      const envArgs = launch.args.filter((item, index) => launch.args[index - 1] === '--env')
      expect(envArgs).toEqual(expect.arrayContaining([
        'PATH=/usr/bin',
        `HOME=${scratch}`,
        `TMPDIR=${scratch}`,
        `CLAUDE_CODE_TMPDIR=${scratch}`,
        'HTTP_PROXY=http://127.0.0.1:43123',
        'HTTPS_PROXY=http://127.0.0.1:43123',
        'ALL_PROXY=http://127.0.0.1:43123',
      ]))
      expect(envArgs.some((item) => item.startsWith('ANTHROPIC_') || item.startsWith('AWS_') || item.startsWith('OPENAI_') || item.startsWith('GITHUB_'))).toBe(false)
      // The MCP URL's own host plus the host name, never the parent's list: the MCP request skips the proxy.
      expect(envArgs.filter((item) => item.startsWith('NO_PROXY='))).toEqual(['NO_PROXY=127.0.0.1,localhost'])
      expect(envArgs.some((item) => item.startsWith('lowercase='))).toBe(false)
      const secretFile = launch.args[launch.args.indexOf('--env-file') + 1] ?? ''
      const secrets = JSON.parse(readFileSync(secretFile, 'utf8')) as Record<string, string>
      expect(secrets).toEqual({
        ANTHROPIC_API_KEY: 'anthropic-secret-value',
        AWS_SECRET_ACCESS_KEY: 'aws-secret-value',
        GITHUB_TOKEN: 'github-token-value',
        OPENAI_API_KEY: 'openai-secret-value',
      })
      const mcpPath = launch.args[launch.args.indexOf('--mcp-config') + 1] ?? ''
      const mcp = JSON.parse(readFileSync(mcpPath, 'utf8')) as { mcpServers: { poutine: { headers: { Authorization: string } } } }
      expect(mcp.mcpServers.poutine.headers.Authorization).toBe(`Bearer ${token}`)
      expect(launch.args.slice(-4)).toEqual([resolved, '-p', '--mcp-config', mcpPath])
      expect(() => claudeSandboxLaunch({
        helper: '/usr/bin/false',
        binary,
        vault: '/private/tmp/vault',
        scratch: '/private/tmp/scratch',
        proxyPort: 0,
        mcpUrl,
        args: [],
        env: {},
      })).toThrow(/proxy port/u)
      const onPath = claudeSandboxLaunch({
        helper: '/usr/bin/false',
        binary: 'claude',
        vault: '/private/tmp/vault',
        scratch,
        proxyPort: 43123,
        mcpUrl,
        args: ['-p'],
        env: { PATH: dir },
      })
      expect(onPath.args.slice(-2)).toEqual([resolved, '-p'])
      expect(() => claudeSandboxLaunch({
        helper: '/usr/bin/false',
        binary: 'claude',
        vault: '/private/tmp/vault',
        scratch,
        proxyPort: 43123,
        mcpUrl,
        args: [],
        env: { PATH: '/usr/bin' },
      })).toThrow(claudeCodeNotInstalledMessage)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  it('allows a localhost MCP URL with no proxy for the host name alone', () => {
    const launch = claudeSandboxLaunch({
      helper: '/usr/bin/false', binary: fakeClaudeBinary(), vault: '/private/tmp/vault', scratch: temp.make('poutine-claude-scratch-'),
      proxyPort: 43123, mcpUrl: 'http://localhost:43124/mcp', args: [], env: { PATH: '/usr/bin' },
    })
    expect(launch.args[launch.args.indexOf('--mcp-port') + 1]).toBe('43124')
    expect(launch.args.filter((item) => item.startsWith('NO_PROXY='))).toEqual(['NO_PROXY=localhost'])
  })

  it.each([
    'https://127.0.0.1:9/mcp',
    'http://example.com:9/mcp',
    'http://10.0.0.1:9/mcp',
    'http://127.0.0.1/mcp',
    'http://127.0.0.1:0/mcp',
    'not a url',
  ])('refuses the MCP address %s: the profile opens only a loopback port', (url) => {
    expect(() => claudeSandboxLaunch({
      helper: '/usr/bin/false', binary: fakeClaudeBinary(), vault: '/private/tmp/vault', scratch: temp.make('poutine-claude-scratch-'),
      proxyPort: 43123, mcpUrl: url, args: [], env: { PATH: '/usr/bin' },
    })).toThrow(/MCP address/u)
  })
})
