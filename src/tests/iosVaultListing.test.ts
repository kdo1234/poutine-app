// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { objectSchemas } from '../domain/objectSchemas'

// A full reindex on iPhone/iPad loads objects from PoutineVault.listMarkdown.
// Its directory list comes from VaultObjectDirectories (PoutineSyncCore, shared by every Swift
// package), which reads KindRegistry (swift/PoutineRegistry) from kinds/kinds.generated.json
// through `npm run config:generate`, so a new kind's folder cannot be missed (team/ and then
// source, schedule, report, attachment, card and study were, and their objects only reached the
// mobile read model through synced-path reindexes).
const pluginsDir = resolve(__dirname, '../../ios/PoutinePlugins/Sources/PoutinePlugins')
const facadePath = resolve(__dirname, '../../swift/PoutineSyncCore/Sources/PoutineSyncCore/VaultObjectDirectories.swift')
const kindsJson = JSON.parse(readFileSync(resolve(__dirname, '../../kinds/kinds.generated.json'), 'utf8')) as { swift: Record<string, { d: string }> }
const registryDirectories = Object.values(kindsJson.swift).map((entry) => entry.d)

function stringLiterals(source: string) {
  return [...source.matchAll(/"([^"]+)"/gu)].map((match) => match[1])
}

function listMarkdownDirectories() {
  const source = readFileSync(resolve(pluginsDir, 'PoutineVaultPlugin.swift'), 'utf8')
  const listMarkdown = source.slice(source.indexOf('@objc func listMarkdown'), source.indexOf('@objc func listFiles'))
  const expression = listMarkdown.match(/directories:\s*([^\n]*)\n/u)?.[1] ?? ''
  const generated = expression.includes('VaultObjectDirectories.all') ? registryDirectories : []
  return [...generated, ...stringLiterals(expression)]
}

describe('iOS vault listing', () => {
  it('lists every object kind directory for full reindexes', () => {
    const directories = listMarkdownDirectories()
    const missing = objectKinds.map((kind) => objectSchemas[kind].vaultDirectory).filter((directory) => !directories.includes(directory))
    expect(missing).toEqual([])
  })

  it('takes the kind directories from the generated registry list, not a hand list', () => {
    expect(readFileSync(facadePath, 'utf8')).toContain('public static let all: [String] = KindRegistry.kinds.map(\\.directory)')
    expect([...registryDirectories].sort()).toEqual(objectKinds.map((kind) => objectSchemas[kind].vaultDirectory).sort())
  })
})
