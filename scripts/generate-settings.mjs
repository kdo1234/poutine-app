#!/usr/bin/env node
/**
 * Settings config generator: settings/*.settings.toml -> settings/settings.generated.json,
 * src/domain/settingTypes.generated.ts and SettingConstants.generated.swift. `--check` fails
 * when a file on disk differs. Run by `npm run config:generate` and `npm run config:check`.
 * Refuses unknown keys at every level.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveSettings, settingConstantsSwiftSource, settingTypesSource, vaultSettingKeysSource } from './lib/settingsSpec.mjs'
import { writeOrCheckGenerated } from './lib/writeOrCheckOutputs.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function readSettingsFiles(dir = path.join(repoRoot, 'settings')) {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.settings.toml')).sort()
    .map((name) => ({ name, text: fs.readFileSync(path.join(dir, name), 'utf8') }))
}

export function generateSettings(dir) {
  const { errors, table } = resolveSettings(readSettingsFiles(dir))
  return { errors, table, json: `${JSON.stringify(table, null, 1)}\n`, types: settingTypesSource(table), swift: settingConstantsSwiftSource(table), vaultKeys: vaultSettingKeysSource(table) }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const dirIndex = args.indexOf('--dir')
  const result = generateSettings(dirIndex >= 0 ? path.resolve(args[dirIndex + 1]) : undefined)
  if (result.errors.length > 0) {
    for (const error of result.errors) console.error(error)
    process.exit(1)
  }
  const outputs = [
    [path.join(repoRoot, 'settings/settings.generated.json'), result.json],
    [path.join(repoRoot, 'src/domain/settingTypes.generated.ts'), result.types],
    [path.join(repoRoot, 'ios/PoutineMobileCore/Sources/PoutineMobileCore/SettingConstants.generated.swift'), result.swift],
  ]
  if (result.vaultKeys !== null) outputs.push([path.join(repoRoot, 'src/services/vaultSettingKeys.generated.ts'), result.vaultKeys])
  writeOrCheckGenerated(repoRoot, outputs, { check: args.includes('--check'), command: 'config:generate', source: 'settings/*.settings.toml' })
}
