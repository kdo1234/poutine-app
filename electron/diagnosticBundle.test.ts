import { describe, expect, it } from 'vitest'
import { redactedPathToken } from '../src/services/logRedaction'
import {
  diagnosticBundleText,
  diagnosticComponentRows,
  diagnosticComponentStates,
  windowComponentReport,
  diagnosticNativeLogNames,
  nativeCrashReportNote,
  rendererTailText,
  type DiagnosticBundleInput,
} from './diagnosticBundle'

const home = ['', 'Users', 'sample'].join('/')

function bundleInput(overrides: Partial<DiagnosticBundleInput> = {}): DiagnosticBundleInput {
  return {
    exportedAt: '2026-10-24T12:00:00.000Z',
    appVersion: '1.0.0',
    osVersion: 'Version 15.1 (Build 24B83)',
    platform: 'darwin',
    arch: 'arm64',
    vaultRoot: '/v/x',
    gitBranch: '',
    watchedVaults: [],
    recentVaults: [],
    settings: {},
    mainLog: '',
    rendererTail: '',
    nativeLogs: {},
    lastAction: '',
    components: [],
    componentStates: [],
    ...overrides,
  }
}

describe('diagnosticBundleText (OB4)', () => {
  it('merges the window\'s Ollama and sync states with main\'s, drops malformed or foreign entries, and reads a missing one as unknown', () => {
    const at = '2026-11-09T10:00:00.000Z'
    const fromWindow = windowComponentReport({
      ollama: { state: 'unreachable', reason: 'Ollama is not running.', checkedAt: at },
      sync: { state: 'bogus', checkedAt: at },
      mlx: { state: 'running', checkedAt: at },
    })
    const rows = diagnosticComponentStates({ ...fromWindow, lan: { state: 'running', checkedAt: at } }, at)
    expect(rows.map((row) => [row.id, row.state, row.reason])).toEqual([
      ['ollama', 'unreachable', 'Ollama is not running.'],
      ['mlx', 'unknown', ''],
      ['sync', 'unknown', ''],
      ['lan', 'running', ''],
    ])
  })

  it('writes each component\'s running state, its reason redacted', () => {
    const at = '2026-11-09T10:00:00.000Z'
    const bundle = JSON.parse(diagnosticBundleText(bundleInput({
      componentStates: diagnosticComponentStates({ lan: { state: 'running', checkedAt: at }, mlx: { state: 'stopped', reason: 'starts with the first MLX chat', checkedAt: at } }, at),
    }))) as { componentStates: { id: string; state: string; reason: string; checkedAt: string }[] }
    expect(bundle.componentStates.find((row) => row.id === 'lan')).toEqual({ id: 'lan', state: 'running', reason: '', checkedAt: at })
    expect(bundle.componentStates.find((row) => row.id === 'mlx')).toEqual({ id: 'mlx', state: 'stopped', reason: 'starts with the first MLX chat', checkedAt: at })
    expect(bundle.componentStates.find((row) => row.id === 'sync')).toEqual({ id: 'sync', state: 'unknown', reason: '', checkedAt: at })
  })

  it('redacts vault paths, the renderer tail, native logs, last action and a component version', () => {
    const vaultRoot = `${home}/Vaults/Private Vault`
    const text = diagnosticBundleText(bundleInput({
      vaultRoot,
      gitBranch: 'private branch name',
      watchedVaults: [vaultRoot],
      recentVaults: [`${home}/Vaults/Other`],
      settings: { theme: 'dark', selectedModel: 'llama3', notificationsEnabled: true },
      osVersion: 'Version 15.1 (Build 24B83)',
      mainLog: `[info] vault.open ${vaultRoot}/notes/secret.md\n`,
      rendererTail: `${JSON.stringify({ event: 'save', details: { message: 'private note text', path: `${vaultRoot}/a.md` } })}\n`,
      nativeLogs: {
        'conflict-resolutions.jsonl': `${JSON.stringify({ event: 'resolve', path: `${vaultRoot}/a.md` })}\n`,
        [`${vaultRoot}/native-mlx-debug.jsonl`]: `${JSON.stringify({ event: 'mlx' })}\n`,
      },
      lastAction: JSON.stringify({ event: 'click', details: { label: 'private label' } }, null, 2),
      components: [{ id: 'mlx-lm', version: `${vaultRoot}/mlx`, status: 'installed' }],
    }))
    const bundle = JSON.parse(text) as Record<string, unknown>

    expect(text).not.toMatch(/sample|Private Vault|private note|private label|private branch/u)
    expect(bundle.vault).toBe(redactedPathToken(vaultRoot))
    expect(bundle.watchedVaults).toEqual([redactedPathToken(vaultRoot)])
    expect(bundle.osVersion).toBe('Version 15.1 (Build 24B83)')
    expect(bundle.appVersion).toBe('1.0.0')
    expect(bundle.settings).toEqual({ theme: 'dark', selectedModel: 'llama3', notificationsEnabled: true })
    expect(bundle.mainLog).toContain('vault.open')
    expect(bundle.mainLog).toContain('[path:')
    expect(String(bundle.rendererTail)).toContain('"event":"save"')
    expect(bundle.lastAction).toEqual({ event: 'click', details: { label: '[redacted:string,13]' } })
    const nativeLogs = bundle.nativeLogs as Record<string, string>
    expect(nativeLogs['conflict-resolutions.jsonl']).toContain('[path:')
    expect(nativeLogs['conflict-resolutions.jsonl']).not.toContain('Private')
    expect(Object.keys(nativeLogs).some((key) => key.includes('sample') || key.includes('/'))).toBe(false)
    const components = bundle.components as Array<{ id: string; version: string; status: string }>
    expect(components.map((row) => ({ id: row.id, status: row.status }))).toEqual([{ id: 'mlx-lm', status: 'installed' }])
    expect(components[0]?.version).toContain('[path:')
    expect(components[0]?.version).not.toMatch(/sample|Private/)
    expect(bundle.nativeCrashReports).toBe(nativeCrashReportNote())
    expect(nativeCrashReportNote('win32')).toBe('This app does not collect crash reports.')
    expect(nativeCrashReportNote('linux')).toBe('This app does not collect crash reports.')
    expect(nativeCrashReportNote('win32')).not.toContain('~/Library')
    expect(nativeCrashReportNote('darwin')).toContain('~/Library/Logs/DiagnosticReports')
  })

  it('keeps only the length of a last-action file that does not parse', () => {
    const bundle = JSON.parse(diagnosticBundleText(bundleInput({ lastAction: 'not json' }))) as { lastAction: unknown; rendererTail: string }
    expect(bundle.lastAction).toBe('[redacted:string,8]')
    expect(bundle.rendererTail).toBe('')
  })

  it('uses the runtime log as the renderer tail when it has lines, else the tail file', () => {
    expect(rendererTailText('tail line\n', 'runtime line\n')).toBe('runtime line\n')
    expect(rendererTailText('tail line\n', '  \n')).toBe('tail line\n')
  })

  it('reports installed versions and the registry kind, and skips other platforms', () => {
    const rows = diagnosticComponentRows([
      { id: 'mlx-lm', kind: 'managed', platforms: ['darwin'] },
      { id: 'apple-speech', kind: 'system', platforms: ['darwin'] },
      { id: 'codex-cli', kind: 'builtin', platforms: ['darwin'] },
      { id: 'ollama', kind: 'external', platforms: ['darwin'] },
      { id: 'elsewhere', kind: 'managed', platforms: ['freebsd'] },
    ], { 'mlx-lm': { version: '1.2.3' } }, 'darwin')
    expect(rows).toEqual([
      { id: 'mlx-lm', version: '1.2.3', status: 'installed' },
      { id: 'apple-speech', version: '', status: 'system' },
      { id: 'codex-cli', version: '', status: 'builtin' },
      { id: 'ollama', version: '', status: 'external' },
    ])
    expect(diagnosticNativeLogNames.every((name) => !name.includes('/'))).toBe(true)
  })
})
