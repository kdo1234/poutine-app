#!/usr/bin/env node
/**
 * RULE-1 / RULE-2: bundles the vault settings read and the TOML field read
 * (src/services/vaultIdentityBundleEntry.ts and what it imports: parse vault id, the shared-vault
 * flag, whether settings.yaml cannot be read, and src/domain/tomlReader.ts) into one
 * self-contained script for JavaScriptCore, embedded as a Swift string in
 * swift/PoutineSyncCore/Sources/PoutineSyncCore/PoutineVaultIdentityBundle.generated.swift.
 * Swift calls it through the one runtime VaultIdentity.installRuntime installs (SYNC-5).
 * Not the person bundle or the merge bundle.
 *
 * Usage: npm run vault-identity-bundle:generate; `--check` (npm run vault-identity-bundle:check,
 * part of generated:check) fails when the committed file is stale; `--print` writes the bundle
 * to stdout.
 */
import { buildJscBundleSource, jscBundleSwift, runJscBundleCli } from './lib/jscBundle.mjs'

export const vaultIdentityBundleEntry = 'src/services/vaultIdentityBundleEntry.ts'
export const vaultIdentityBundleSwiftPath = 'swift/PoutineSyncCore/Sources/PoutineSyncCore/PoutineVaultIdentityBundle.generated.swift'

export function buildVaultIdentityBundleSource() {
  return buildJscBundleSource({ entry: vaultIdentityBundleEntry })
}

export function buildVaultIdentityBundleSwift(source) {
  return jscBundleSwift({
    source,
    script: 'scripts/build-vault-identity-bundle.mjs',
    entry: vaultIdentityBundleEntry,
    generateCommand: 'npm run vault-identity-bundle:generate',
    checkCommand: 'vault-identity-bundle:check',
    typeName: 'PoutineVaultIdentityBundle',
    doc: `/// The vault settings read and the TOML field read (src/services/vaultSettingsRead.ts,
/// src/domain/tomlReader.ts), bundled for JavaScriptCore:
/// \`VaultIdentity\` calls \`globalThis.PoutineVaultIdentity\` on one installed runtime (RULE-1).`,
  })
}

if (import.meta.main) {
  await runJscBundleCli({
    buildSource: buildVaultIdentityBundleSource,
    buildSwift: buildVaultIdentityBundleSwift,
    swiftPath: vaultIdentityBundleSwiftPath,
    staleMessage: `${vaultIdentityBundleSwiftPath} is out of date (RULE-2: generated code is never hand-edited; RULE-1: Swift must run the current settings reader). Run npm run vault-identity-bundle:generate.`,
    upToDateMessage: 'The vault identity bundle is up to date.',
  })
}
