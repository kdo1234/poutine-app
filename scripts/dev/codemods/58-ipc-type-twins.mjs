#!/usr/bin/env node
/**
 * Item 58 (E5-2): each IPC type declared twice, once in main and once for the renderer, is one
 * declaration in src/ that both sides import. For each twin the local declaration goes, every use
 * of the local name takes the shared name, and a type import of the shared name is added after
 * the file's last import (merged into an existing type import of the same module).
 *
 *   node scripts/dev/codemods/58-ipc-type-twins.mjs           # dry run
 *   node scripts/dev/codemods/58-ipc-type-twins.mjs --write
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { trailingDocCommentStart } from '../../lib/textTails.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/** [file, local name (declared there unless `declared: false`), shared name, shared module]. */
const twins = [
  { file: 'electron/browserHost.ts', local: 'BrowserPanelState', shared: 'BrowserPanelHostState', module: 'src/platform/browserPanelTypes.ts' },
  { file: 'electron/browserHost.test.ts', local: 'BrowserPanelState', shared: 'BrowserPanelHostState', module: 'src/platform/browserPanelTypes.ts', declared: false },
  { file: 'electron/indexServiceHost.ts', local: 'IndexServiceIndexed', shared: 'DeviceIndexIndexed', module: 'src/platform/vaultPlatformTypes.ts' },
  { file: 'electron/browserHistoryStore.ts', local: 'BrowserHistoryEntry', shared: 'BrowserHistoryRow', module: 'src/platform/browserPanelTypes.ts' },
  { file: 'electron/browserHistoryStore.test.ts', local: 'BrowserHistoryEntry', shared: 'BrowserHistoryRow', module: 'src/platform/browserPanelTypes.ts', declared: false },
  { file: 'src/app/commandPaletteSearch.ts', local: 'CommandPaletteHistoryRow', shared: 'BrowserHistoryRow', module: 'src/platform/browserPanelTypes.ts' },
  { file: 'electron/trackerRelay.ts', local: 'StoredCredential', shared: 'TrackerCredentialInput', module: 'src/services/trackerMirror/trackerRelayTypes.ts' },
]

/** Removes `export? type Name = ...` (one line, or a `{` block up to its column-0 `}`) and the doc comment above it. */
function removeDeclaration(text, name) {
  const head = new RegExp(`^(?:export )?type ${name}\\b[^\\n]*$`, 'mu').exec(text)
  if (!head) throw new Error(`type ${name} not found`)
  let end = head.index + head[0].length
  if (head[0].trimEnd().endsWith('{')) end = text.indexOf('\n}', end) + 2
  let start = head.index
  const docStart = trailingDocCommentStart(text.slice(0, start))
  if (docStart >= 0) start = docStart
  return text.slice(0, start) + text.slice(text[end] === '\n' ? end + 1 : end)
}

function specifierFrom(file, module) {
  let relative = path.relative(path.dirname(file), module).replace(/\.ts$/u, '')
  if (!relative.startsWith('.')) relative = `./${relative}`
  return relative
}

function addTypeImport(text, name, specifier) {
  const existing = new RegExp(`^import type \\{([^}]*)\\} from '${specifier.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')}(?:\\.ts)?'$`, 'mu').exec(text)
  if (existing) {
    const names = existing[1].split(',').map((part) => part.trim()).filter(Boolean)
    if (names.includes(name)) return text
    const merged = `import type { ${[...names, name].sort((a, b) => a.localeCompare(b)).join(', ')} } from ${existing[0].slice(existing[0].indexOf(' from ') + 6)}`
    return text.replace(existing[0], merged)
  }
  // The end of the last whole import statement (a multi-line one ends at its `from '...'`).
  const imports = [...text.matchAll(/^import (?:[^'\n]*?\{[^}]*\}[^'\n]*? from |[^'\n]*? from )?'[^']+'\n/gmu)]
  const last = imports.at(-1)
  const line = `import type { ${name} } from '${specifier}'\n`
  if (!last) return line + text
  const at = last.index + last[0].length
  return text.slice(0, at) + line + text.slice(at)
}

const write = process.argv.includes('--write')
for (const twin of twins) {
  const full = path.join(repoRoot, twin.file)
  let text = readFileSync(full, 'utf8')
  if (twin.declared !== false) text = removeDeclaration(text, twin.local)
  // An import of the local name from its old home goes with the name.
  text = text
    .replace(new RegExp(`\\n[ \\t]*(?:type )?${twin.local},(?=\\n)`, 'u'), '')
    .replace(new RegExp(`, (?:type )?${twin.local}\\b(?=[^\\n]*\\} from)`, 'u'), '')
    .replace(new RegExp(`(\\{ )(?:type )?${twin.local}, `, 'u'), '$1')
    .replace(new RegExp(`^import (?:type )?\\{ (?:type )?${twin.local} \\} from '[^']+'\\n`, 'mu'), '')
  const uses = text.match(new RegExp(`\\b${twin.local}\\b`, 'gu'))?.length ?? 0
  text = text.replace(new RegExp(`\\b${twin.local}\\b`, 'gu'), twin.shared)
  text = addTypeImport(text, twin.shared, specifierFrom(twin.file, twin.module))
  console.log(`${twin.file}: ${twin.local} -> ${twin.shared} (${uses} uses)`)
  if (write) writeFileSync(full, text)
}
if (!write) console.log('dry run: pass --write to apply')
