#!/usr/bin/env node
/**
 * SRC-U1: the source media type `file` (plain text) is renamed `text` (design
 * docs/design/sources-replace-attachments.md, decision Q1). No alias is kept. Every fixture, test
 * and Swift case that names the old value moves. Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/src-u1-media-type-text.mjs [--write]
 */
import fs from 'node:fs'
import path from 'node:path'

export const rules = [
  { files: [
    'src/services/readModel/persistedObjectIds.test.ts', 'src/services/readModel/listQueryParity.test.ts',
    'src/domain/captureSource.test.ts', 'src/components/SourceObjectPanel.test.tsx', 'src/domain/sourceChatChip.test.ts',
    'src/domain/sourceTextExtraction.test.ts', 'electron/sourceTextExtractionQueue.test.ts', 'src/domain/sourceAwaitsTextExtraction.test.ts',
    'src/domain/sourceTextExtraction.ts',
  ], from: /mediaType( ===|:) 'file'/g, to: "mediaType$1 'text'" },
  { files: ['src/services/readModel/__snapshots__/listQueryParity/listRows/source.snap'], from: /mediaType: 'file'/g, to: "mediaType: 'text'" },
  { files: ['src/domain/sourceAwaitsTextExtraction.ts'], from: "'email', 'file', 'image'", to: "'email', 'text', 'image'" },
  { files: ['src/domain/sourceChatChip.ts'], from: "'email', 'file', 'web'", to: "'email', 'text', 'web'" },
  { files: ['src/domain/captureSource.ts'], from: "extension !== 'json') return 'file'", to: "extension !== 'json') return 'text'" },
  { files: ['src/app/sourcePanelModel.ts'], from: "  file: 'File',", to: "  text: 'Text'," },
  { files: ['ios/PoutineMobileCore/Sources/PoutineCapture/SourceFileCapture.swift'], from: '.keep(mediaType: "file"', to: '.keep(mediaType: "text"' },
  { files: ['ios/PoutineMobileCore/Tests/PoutineCaptureTests/SourceFileCaptureTests.swift'], from: /, "file", "text\//g, to: ', "text", "text/' },
]

export function apply(root, write) {
  const changed = []
  for (const rule of rules) {
    for (const file of rule.files) {
      const full = path.join(root, file)
      const before = fs.readFileSync(full, 'utf8')
      const after = before.replace(rule.from, rule.to)
      if (after === before) continue
      changed.push(file)
      if (write) fs.writeFileSync(full, after)
    }
  }
  return changed
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const write = process.argv.includes('--write')
  const changed = apply(process.cwd(), write)
  console.log(`${write ? 'changed' : 'would change'} ${changed.length} files`)
  for (const file of changed) console.log(`  ${file}`)
}
