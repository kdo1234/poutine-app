#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// Prints every direct read of a settings-table key outside the reader: `fooSettings.key`,
// `fooSettings?.key`, `fooSettings?.['key']`. A type index such as `SettingsPanelProps['key']` is not a read.
import { execFileSync } from 'node:child_process'
import { gitBin } from '../lib/gitBin.mjs'
import fs from 'node:fs'
import path from 'node:path'

// The six modules that register a custom parser. Their bodies read the keys they own
// (vaultIdentity reads settings.vaults, settings.windows and lastActiveVaultId), so a read there is the parser, not a caller.
const ownerFiles = new Set([
  'src/app/appState.ts',
  'src/domain/ollamaModelSource.ts',
  'src/domain/runMcpServers.ts',
  'src/app/syncDeviceIdentity.ts',
  'src/platform/vaultIdentity.ts',
  'src/domain/settings/settingRegistries.ts',
])

/** Matching lines of `text` for the settings keys in `keys` (one hit per line). */
export function directReadsIn(text, keys) {
  const keyPattern = keys.join('|')
  if (!keyPattern) return []
  const pattern = new RegExp(`\\b\\w*[sS]ettings\\w*\\??\\.(?:${keyPattern})\\b|\\b\\w*[sS]ettings\\w*\\??\\.\\[\\s*['"](?:${keyPattern})['"]\\s*\\]`, 'u')
  const hits = []
  splitLines(text).forEach((line, index) => {
    if (!pattern.test(line) || /^\s*(?:\/\/|\*|\/\*)/u.test(line)) return
    hits.push({ line: index + 1, text: line.trim() })
  })
  return hits
}

/** Direct reads under `root`, outside the reader and the parser-owning modules. */
export function scanDirectReads(root = process.cwd()) {
  const table = JSON.parse(fs.readFileSync(path.join(root, 'settings/settings.generated.json'), 'utf8'))
  // A vault-store key is a settings.yaml key, read by vaultSettings.ts. Names such as `name` and
  // `createdAt` would match every object if this scanner treated them as app settings.
  const keys = Object.values(table.settings).filter((entry) => entry.store !== 'vault').map((entry) => entry.key)
  const files = splitLines(execFileSync(gitBin, ['ls-files', 'src', 'electron'], { cwd: root, encoding: 'utf8' }))
    .filter((file) => /\.(?:ts|tsx)$/u.test(file) && !/\.test\.|\.generated\./u.test(file) && !file.startsWith('src/test/') && !file.startsWith('src/domain/settings/') && !ownerFiles.has(file))
  const lines = []
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    for (const hit of directReadsIn(text, keys)) lines.push(`${file}:${hit.line}: ${hit.text.slice(0, 110)}`)
  }
  return { lines }
}

if (import.meta.main) {
  const { lines } = scanDirectReads()
  for (const line of lines) console.log(line)
  console.log(`direct reads: ${lines.length}`)
}
