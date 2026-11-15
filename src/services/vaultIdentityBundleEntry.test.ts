import { spawnSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it } from 'vitest'
import basicStrings from '../../shared/contracts/toml/basic-strings.json' with { type: 'json' }
import contract from '../../shared/contracts/vault-identity/parser-cases.json' with { type: 'json' }
import {
  parseVaultIdFromSettingsYaml as exportedParseVaultId,
  settingsYamlUnreadable as exportedUnreadable,
  sharedVaultFromSettingsYaml as exportedShared,
} from './vaultIdentityService'
import { parseVaultIdFromSettingsYaml, settingsYamlUnreadable, sharedVaultFromSettingsYaml } from './vaultSettingsRead'

// The JavaScriptCore bundle (scripts/build-vault-identity-bundle.mjs) is the settings read
// itself: a bare context and the same answers as the TypeScript functions (RULE-1).

type Bridge = {
  parseVaultId: (yaml: string) => string
  isSharedVault: (yaml: string) => boolean
  settingsUnreadable: (yaml: string) => boolean
  readTomlFields: (text: string) => string
  tomlFieldString: (key: string, text: string) => string
  tomlFieldStrings: (key: string, text: string) => string
  tomlFieldInstant: (text: string) => string
  tomlBasicString: (value: string) => string
  tomlEscapedBasicString: (value: string) => string
}

describe('vault identity bundle for JavaScriptCore', () => {
  const context: { PoutineVaultIdentity?: Bridge } = {}
  let bridge: Bridge
  let builtSource = ''

  beforeAll(() => {
    const built = spawnSync(process.execPath, ['scripts/build-vault-identity-bundle.mjs', '--print'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    if (built.status !== 0) throw new Error(built.stderr)
    builtSource = built.stdout
    runInNewContext(builtSource, context)
    bridge = context.PoutineVaultIdentity as Bridge
  })

  it('matches the shared vault id cases and the TypeScript reader', () => {
    expect(bridge).toBeDefined()
    expect(exportedParseVaultId).toBe(parseVaultIdFromSettingsYaml)
    expect(exportedShared).toBe(sharedVaultFromSettingsYaml)
    expect(exportedUnreadable).toBe(settingsYamlUnreadable)
    expect(builtSource).not.toContain('platformApi')
    expect(builtSource).not.toContain('onDeviceModelCatalog')
    expect(builtSource).not.toContain('window.poutine')
    expect(contract.cases.length).toBeGreaterThanOrEqual(80)
    for (const entry of contract.cases) {
      const id = entry.vaultId ?? ''
      expect(bridge.parseVaultId(entry.yaml), entry.name).toBe(id)
      expect(bridge.parseVaultId(entry.yaml), entry.name).toBe(parseVaultIdFromSettingsYaml(entry.yaml))
    }
  })

  it('matches the shared-vault flag and a refused file', () => {
    const shared = 'format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: true\n'
    const notShared = 'format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: false\n'
    const wrongType = 'format: poutine.settings.v1\nvaultId: vault_a\nsharedVault: yes please\n'
    const anchored = 'format: poutine.settings.v1\nbase: &b vault_own\nvaultId: *b\n'
    const unresolved = 'format: poutine.settings.v1\nvaultId: vault_a\nname: *nothing\n'
    expect(bridge.isSharedVault(shared)).toBe(true)
    expect(bridge.isSharedVault(notShared)).toBe(false)
    expect(bridge.isSharedVault(wrongType)).toBe(false)
    expect(bridge.settingsUnreadable(shared)).toBe(false)
    expect(bridge.settingsUnreadable(wrongType)).toBe(true)
    expect(bridge.settingsUnreadable(unresolved)).toBe(true)
    expect(bridge.parseVaultId(anchored)).toBe('vault_own')
    expect(bridge.parseVaultId(unresolved)).toBe('')
    expect(bridge.isSharedVault(shared)).toBe(sharedVaultFromSettingsYaml(shared))
    expect(bridge.settingsUnreadable(wrongType)).toBe(settingsYamlUnreadable(wrongType))
    expect(bridge.parseVaultId(anchored)).toBe(parseVaultIdFromSettingsYaml(anchored))
  })

  it('reads a top-level field and writes a basic string through the same bundle', () => {
    const text = 'name = "A \\"q\\" B"\nlayout = \'freeform\'\n[[rows]]\nname = "not top level"\n'
    expect(JSON.parse(bridge.tomlFieldString('name', text))).toBe('A "q" B')
    expect(JSON.parse(bridge.tomlFieldString('layout', text))).toBe('freeform')
    expect(JSON.parse(bridge.readTomlFields(text)).rows).toBeUndefined()
    expect(JSON.parse(bridge.tomlFieldStrings('missing', text))).toBeNull()
    expect(JSON.parse(bridge.tomlFieldInstant('2026-10-01T09:00:00Z'))).toBe(JSON.parse(bridge.tomlFieldInstant('2026-10-01T09:00:00.000Z')))
    expect(JSON.parse(bridge.tomlFieldInstant('2026-10-01'))).toBeNull()
    const sample = basicStrings.cases[0]
    if (!sample) throw new Error('basic-strings.json has no case')
    expect(bridge.tomlBasicString(sample.value)).toBe(sample.encoded)
    expect(bridge.tomlEscapedBasicString(sample.value)).toBe(sample.encoded.slice(1, -1))
  })
})
