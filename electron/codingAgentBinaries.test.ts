import { readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { slashPath } from '../src/domain/vaultPathIdentity'
import { claudeCodeExecutablePath, codingAgentBinaryInstalled, codexCliExecutablePath, copilotRuntimePath, unpackedPath } from './codingAgentBinaries'

const asarUnpack = (JSON.parse(readFileSync('package.json', 'utf8')) as { build: { asarUnpack: string[] } }).build.asarUnpack

/** `**\/node_modules/@scope/name-*\/**` as a test of a resolved path. */
function unpackedBy(pattern: string, path: string): boolean {
  const packagePrefix = pattern.replace(/^\*\*\//u, '/').replace(/\*\/\*\*$/u, '')
  return slashPath(path).includes(packagePrefix)
}

describe('bundled coding-agent CLIs (IN2)', () => {
  it.each([
    ['/Applications/Poutine.app/Contents/Resources/app.asar/node_modules/@openai/codex-darwin-arm64/vendor/bin/codex', '/Applications/Poutine.app/Contents/Resources/app.asar.unpacked/node_modules/@openai/codex-darwin-arm64/vendor/bin/codex'],
    ['/Users/example/poutine/node_modules/@openai/codex-darwin-arm64/vendor/bin/codex', '/Users/example/poutine/node_modules/@openai/codex-darwin-arm64/vendor/bin/codex'],
    ['/Applications/Poutine.app/Contents/Resources/app.asar.unpacked/node_modules/x', '/Applications/Poutine.app/Contents/Resources/app.asar.unpacked/node_modules/x'],
  ])('maps %s outside app.asar', (path, expected) => {
    expect(unpackedPath(path)).toBe(expected)
  })

  it.each([
    ['Codex', codexCliExecutablePath],
    ['Claude Code', claudeCodeExecutablePath],
    ['Copilot', copilotRuntimePath],
  ])('resolves the pinned %s binary to a file that build.asarUnpack unpacks', (_label, resolve) => {
    const path = resolve()
    expect(statSync(path).isFile()).toBe(true)
    expect(slashPath(path)).not.toContain('/app.asar/')
    expect(asarUnpack.some((pattern) => unpackedBy(pattern, path))).toBe(true)
  })

  it('treats each pinned CLI that resolves as installed', () => {
    expect(codingAgentBinaryInstalled('claude-code')).toBe(true)
    expect(codingAgentBinaryInstalled('copilot')).toBe(true)
    expect(codingAgentBinaryInstalled('codex')).toBe(true)
  })
})
