import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateSettings, readSettingsFiles } from './generate-settings.mjs'
import { appSettingsRelativePath, resolveSettings, settingConstantsSwiftSource } from './lib/settingsSpec.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('settings generator', () => {
  it('real settings files resolve with no errors', () => {
    expect(resolveSettings(readSettingsFiles()).errors).toEqual([])
  })

  it('everything example resolves with no errors', () => {
    const text = fs.readFileSync(path.join(repoRoot, 'settings/examples/everything.settings.toml'), 'utf8')
    expect(resolveSettings([{ name: 'everything.settings.toml', text }]).errors).toEqual([])
  })

  it('a misspelled key is refused with a hint', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[setting]]\nkey = "theme"\nstore = "app"\ntype = "boolean"\ndefalt = true\n',
    }])
    expect(errors.join('\n')).toContain('did you mean "default"?')
  })

  it('an unknown attribute is refused', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[setting]]\nkey = "theme"\nstore = "app"\ntype = "boolean"\nfiltrable = true\n',
    }])
    expect(errors.join('\n')).toContain('unknown key "filtrable"')
  })

  it('a wrong type is refused', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[setting]]\nkey = "scale"\nstore = "app"\ntype = "integer"\nclamp = "yes"\n',
    }])
    expect(errors.join('\n')).toContain('expected a boolean')
  })

  it('an enum without options is refused', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[setting]]\nkey = "theme"\nstore = "app"\ntype = "enum"\n',
    }])
    expect(errors.join('\n')).toContain('an enum needs "options"')
  })

  it('a clamp without min and max is refused', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[setting]]\nkey = "scale"\nstore = "app"\ntype = "integer"\nclamp = true\n',
    }])
    expect(errors.join('\n')).toContain('"clamp" needs "min" and "max"')
  })

  it('removable without nullable is refused', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[setting]]\nkey = "note"\nstore = "app"\ntype = "text"\nremovable = true\n',
    }])
    expect(errors.join('\n')).toContain('"removable" needs "nullable"')
  })

  it('a custom setting without a parser is refused', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[setting]]\nkey = "model"\nstore = "app"\ntype = "custom"\n',
    }])
    expect(errors.join('\n')).toContain('a custom setting needs "parser"')
  })

  it('a name outside the closed list is refused', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[setting]]\nkey = "weekStart"\nstore = "app"\ntype = "text"\nonChange = "doSomething"\n',
    }])
    expect(errors.join('\n')).toContain('expected one of setWeekStartOverride, setLearnDayStartHour')
  })

  it('a vault key without a [file] table is refused', () => {
    const { errors } = resolveSettings([{
      name: 'vault.settings.toml',
      text: '[[setting]]\nkey = "label"\nstore = "vault"\ntype = "text"\n',
    }])
    expect(errors.join('\n')).toContain('a vault setting needs a [file] table')
  })

  it('two files declaring one key are refused', () => {
    const { errors } = resolveSettings([
      { name: 'one.settings.toml', text: '[[setting]]\nkey = "theme"\nstore = "app"\ntype = "boolean"\n' },
      { name: 'two.settings.toml', text: '[[setting]]\nkey = "theme"\nstore = "app"\ntype = "boolean"\n' },
    ])
    expect(errors.join('\n')).toContain('is also in one')
  })

  it('a section naming a missing setting is refused', () => {
    const { errors } = resolveSettings([{
      name: 'display.settings.toml',
      text: '[[section]]\nid = "look"\ntitle = "Look"\ngroup = "appearance"\nkeys = ["missing"]\n',
    }])
    expect(errors.join('\n')).toContain('unknown setting "missing"')
  })

  it('generated files are current', () => {
    const result = generateSettings()
    expect(result.errors).toEqual([])
    expect(result.json).toBe(fs.readFileSync(path.join(repoRoot, 'settings/settings.generated.json'), 'utf8'))
    expect(result.types).toBe(fs.readFileSync(path.join(repoRoot, 'src/domain/settingTypes.generated.ts'), 'utf8'))
  })

  it('the Swift constants file is current and names only native settings', () => {
    const result = generateSettings()
    expect(result.errors).toEqual([])
    const swiftPath = path.join(repoRoot, 'ios/PoutineMobileCore/Sources/PoutineMobileCore/SettingConstants.generated.swift')
    expect(result.swift).toBe(fs.readFileSync(swiftPath, 'utf8'))
    const keyBlock = result.swift.split('public enum SettingKey {')[1]?.split('public enum SettingDefault')[0] ?? ''
    const names = [...keyBlock.matchAll(/public static let (\w+) = /gu)].map((match) => match[1])
    expect(appSettingsRelativePath).toBe('settings/app-settings.json')
    expect(names).toEqual(['autoLanSyncEnabled', 'ipadPowerDim'])
    for (const name of names) {
      const entry = result.table.settings[name]
      expect(entry.native || entry.owner === 'swift').toBe(true)
    }
    // ipadPowerDim is also the owner-only case: Swift owns it even when native is not set.
    const ownerOnly = settingConstantsSwiftSource({
      settings: {
        ipadPowerDim: { key: 'ipadPowerDim', owner: 'swift', default: { enabled: false, pauseWhileDrawingOrRecording: true } },
        theme: { key: 'theme', native: false, owner: null, default: false },
      },
    })
    expect(ownerOnly).toContain('public static let ipadPowerDim = "ipadPowerDim"')
    expect(ownerOnly).not.toContain('theme')
  })

  it('a second vault file is refused', () => {
    const { errors } = resolveSettings([
      { name: 'one.settings.toml', text: '[file]\npath = "settings/one.yaml"\nformat = "yaml"\nprimaryClock = "createdAt"\n\n[[setting]]\nkey = "createdAt"\nstore = "vault"\ntype = "text"\nvalidate = "instant"\n' },
      { name: 'two.settings.toml', text: '[file]\npath = "settings/two.yaml"\nformat = "yaml"\nprimaryClock = "name"\n\n[[setting]]\nkey = "name"\nstore = "vault"\ntype = "text"\nvalidate = "text"\n' },
    ])
    expect(errors.join('\n')).toContain('more than one vault settings file is declared: settings/one.yaml, settings/two.yaml')
  })

  it('primaryClock must be a vault key', () => {
    const { errors } = resolveSettings([{
      name: 'vault.settings.toml',
      text: '[file]\npath = "settings/settings.yaml"\nformat = "yaml"\nprimaryClock = "missing"\n\n[[setting]]\nkey = "name"\nstore = "vault"\ntype = "text"\nvalidate = "text"\n',
    }])
    expect(errors.join('\n')).toContain('primaryClock "missing" is not a vault key of settings/settings.yaml')
  })

  it('generated vault key module is current', () => {
    const result = generateSettings()
    expect(result.errors).toEqual([])
    expect(result.vaultKeys).toBe(fs.readFileSync(path.join(repoRoot, 'src/services/vaultSettingKeys.generated.ts'), 'utf8'))
  })
})
