import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { splitLines } from './lib/splitLines.mjs'

function globToRegExp(pattern: string): RegExp {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*' && pattern[index + 1] === '*') {
      if (pattern[index + 2] === '/') {
        source += '(?:.*\\/)?'
        index += 2
        continue
      }
      source += '.*'
      index += 1
      continue
    }
    if (char === '*') {
      source += '[^/]*'
      continue
    }
    if (char === '?') {
      source += '[^/]'
      continue
    }
    if ('\\.+^${}()|[]'.includes(char ?? '')) source += `\\${char}`
    else source += char
  }
  return new RegExp(`${source}$`, 'u')
}

function electronFilesInclude(patterns: readonly unknown[], relativePath: string): boolean {
  let included = false
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue
    const negated = pattern.startsWith('!')
    const body = negated ? pattern.slice(1) : pattern
    const matched = globToRegExp(body).test(relativePath)
    if (negated) {
      if (matched) included = false
    } else if (matched) included = true
  }
  return included
}

function mobileDocsPluginOutput(): string[] {
  // Load the Vite config in a Node process. The Vitest jsdom environment
  // makes esbuild's Uint8Array check fail, so the plugin runs outside it.
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { loadConfigFromFile } from 'vite'
    import { resolve } from 'node:path'
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, resolve('vite.mobile.config.ts'))
    const plugin = loaded?.config.plugins?.find((entry) => entry && entry.name === 'poutine-bundled-markdown-docs')
    if (!plugin?.generateBundle) throw new Error('mobile docs plugin is missing')
    const emitted = []
    await plugin.generateBundle.call({ emitFile(file) { emitted.push(file.fileName) } })
    console.log('DOCS_PLUGIN_OUTPUT ' + JSON.stringify(emitted))
  `], { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || 'mobile docs plugin failed')
  }
  const line = splitLines(result.stdout).find((entry) => entry.startsWith('DOCS_PLUGIN_OUTPUT '))
  if (!line) throw new Error(result.stdout || 'mobile docs plugin produced no output')
  return JSON.parse(line.slice('DOCS_PLUGIN_OUTPUT '.length)) as string[]
}

describe('shipped docs (DS2-27)', () => {
  it('matches a docs/** pattern and refuses it for the audit and encryption docs', () => {
    expect(electronFilesInclude(['docs/**'], 'docs/audits/2026-10-21-deep-sweep-2.md')).toBe(true)
    expect(electronFilesInclude(['docs/**'], 'docs/vault-encryption-design.md')).toBe(true)
    expect(electronFilesInclude(['docs/user-guide.md', 'docs/technical-guide.md'], 'docs/audits/2026-10-21-deep-sweep-2.md')).toBe(false)
  })

  it('keeps audits and the encryption design out of the electron files set', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { build: { files: unknown[] } }
    const files = pkg.build.files
    expect(electronFilesInclude(files, 'docs/audits/2026-10-21-deep-sweep-2.md')).toBe(false)
    expect(electronFilesInclude(files, 'docs/vault-encryption-design.md')).toBe(false)
    expect(electronFilesInclude(files, 'docs/user-guide.md')).toBe(true)
    expect(electronFilesInclude(files, 'docs/technical-guide.md')).toBe(true)
    expect(files).not.toContain('docs/**')
  })

  it('emits only the two guides from the mobile docs plugin', () => {
    const names = mobileDocsPluginOutput()
    expect(names.some((name) => name.startsWith('docs/audits/'))).toBe(false)
    expect(names).not.toContain('docs/vault-encryption-design.md')
    expect(names).toEqual(['docs/user-guide.md', 'docs/technical-guide.md'])
  })
})
