// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Startup stays usable when optional pieces are missing. Python, notebook
 * kernels, the coding-agent SDKs, koffi, Ollama, MLX, mlx-audio, whisper.cpp,
 * and model weights load on first use. A value import of those packages at
 * module scope would throw while the app is starting.
 */
const forbiddenSpecifiers = [
  'koffi',
  '@anthropic-ai/claude-agent-sdk',
  '@github/copilot-sdk',
  '@openai/codex-sdk',
  '@openai/codex',
]

const dynamicImportAllowlist = new Set(['electron/codingAgentDrive.ts'])
/** A sync require inside a function. Missing koffi answers "start unknown" instead of throwing at startup. */
const lazyRequireAllowlist = new Set([
  'electron/processStartTime.ts',
  // Windows Hello loads credui.dll through koffi on the presence call, not at startup.
  'electron/platform/win32/presence.ts',
  // The Windows open-file walk and the process-tree kill load kernel32 through koffi on the first call and answer unknown without it.
  'electron/platform/win32/fileScan.ts',
  'electron/taskkillTree.ts',
])

function sourceFiles(dir: string): string[] {
  const found: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'out' || name === 'dist') continue
    const path = join(dir, name)
    const info = statSync(path)
    if (info.isDirectory()) {
      found.push(...sourceFiles(path))
      continue
    }
    if (!/\.(?:ts|tsx)$/u.test(name) || /\.test\.(?:ts|tsx)$/u.test(name)) continue
    found.push(path.split(sep).join('/'))
  }
  return found
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1')
}

describe('optional native and SDK modules stay off the startup import graph', () => {
  const files = [...sourceFiles('electron'), ...sourceFiles('src')]

  it('has no value import of koffi or the coding-agent SDKs', () => {
    const offenders: string[] = []
    for (const path of files) {
      const text = stripComments(readFileSync(path, 'utf8')).replace(/import\s+type\b[\s\S]*?;/gu, '')
      for (const specifier of forbiddenSpecifiers) {
        const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
        if (new RegExp(`\\bfrom\\s+['"]${escaped}['"]`, 'u').test(text)) offenders.push(`${path} imports ${specifier}`)
        if (new RegExp(`\\bimport\\s*\\(\\s*['"]${escaped}['"]`, 'u').test(text) && !dynamicImportAllowlist.has(path)) {
          offenders.push(`${path} dynamically imports ${specifier}`)
        }
        const lazyRequire = new RegExp(`(?:\\brequire\\s*\\(\\s*|\\bcreateRequire\\s*\\([^)]*\\)\\s*\\(\\s*)['"]${escaped}['"]`, 'u')
        if (lazyRequire.test(text) && !lazyRequireAllowlist.has(path)) offenders.push(`${path} requires ${specifier}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('has no top-level await in the app sources', () => {
    const offenders: string[] = []
    for (const path of files) {
      const text = stripComments(readFileSync(path, 'utf8'))
      for (const line of text.split('\n')) {
        if (/^(?:export\s+)?await\b/u.test(line) || /^(?:export\s+)?(?:const|let|var)\s+.*=\s*await\b/u.test(line)) {
          offenders.push(`${path}: ${line.trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
