#!/usr/bin/env node
// D12 (VF14/VF17): writes the per-kind field tables of docs/user-guide.md's "Vault file format"
// section from objectSchemas (scripts/lib/vaultFileFormatDoc.mjs); `--check` (part of
// generated:check) fails when the guide is out of date.
//   node --import ./scripts/lib/tsImportHooks.mjs scripts/generate-vault-file-format-doc.mjs [--check]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { objectSchemas } from '../src/domain/objectSchemas.ts'
import { renderVaultFileFormat, replaceVaultFileFormat } from './lib/vaultFileFormatDoc.mjs'
import { writeOrCheckGenerated } from './lib/writeOrCheckOutputs.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const guidePath = path.join(repoRoot, 'docs/user-guide.md')
const guide = fs.readFileSync(guidePath, 'utf8')
const next = replaceVaultFileFormat(guide, renderVaultFileFormat(Object.values(objectSchemas)))
writeOrCheckGenerated(repoRoot, [[guidePath, next]], { check: process.argv.includes('--check'), command: 'vault-doc:generate', source: 'src/domain/objectSchemas.ts' })
