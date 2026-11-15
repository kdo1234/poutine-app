import { readTomlTopFields, tomlBasicString as writeTomlBasicString, tomlEscapedBasicString as writeTomlEscapedBasicString, tomlFieldInstant, tomlFieldString, tomlFieldStrings } from '../domain/tomlReader'
import { parseVaultIdFromSettingsYaml, settingsYamlUnreadable, sharedVaultFromSettingsYaml } from './vaultSettingsRead'

/**
 * The JavaScriptCore entry of the vault settings read and the TOML field read (RULE-1):
 * scripts/build-vault-identity-bundle.mjs bundles this file into PoutineVaultIdentityBundle.generated.swift,
 * and PoutineSyncCore `VaultIdentity` calls `globalThis.PoutineVaultIdentity` on the one runtime
 * `installRuntime` installs. Not the person bundle or the merge bundle.
 * No Node or DOM API is reachable from here.
 */
const poutineVaultIdentity = {
  version: 1,
  /** The vault id, or '' when the text has none or cannot be read. */
  parseVaultId(yaml: string): string {
    return parseVaultIdFromSettingsYaml(yaml)
  },
  isSharedVault(yaml: string): boolean {
    return sharedVaultFromSettingsYaml(yaml)
  },
  settingsUnreadable(yaml: string): boolean {
    return settingsYamlUnreadable(yaml)
  },
  /** Top-level fields (`TomlTopField` map) as JSON. */
  readTomlFields(text: string): string {
    return JSON.stringify(readTomlTopFields(text))
  },
  /** A string or bare scalar's text, or null. JSON. */
  tomlFieldString(key: string, text: string): string {
    return JSON.stringify(tomlFieldString(key, text))
  },
  /** A string list, or null. JSON. */
  tomlFieldStrings(key: string, text: string): string {
    return JSON.stringify(tomlFieldStrings(key, text))
  },
  /** Epoch milliseconds, or null. JSON. */
  tomlFieldInstant(text: string): string {
    return JSON.stringify(tomlFieldInstant(text))
  },
  /** A quoted TOML basic string (not JSON). */
  tomlBasicString(value: string): string {
    return writeTomlBasicString(value)
  },
  /** The escaped body of a basic string, without quotes. */
  tomlEscapedBasicString(value: string): string {
    return writeTomlEscapedBasicString(value)
  },
}

;(globalThis as { PoutineVaultIdentity?: typeof poutineVaultIdentity }).PoutineVaultIdentity = poutineVaultIdentity
