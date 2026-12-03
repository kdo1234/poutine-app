// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

function read(relativePath: string) {
  return readFileSync(join(process.cwd(), relativePath), 'utf8')
}

describe('vault change source guardrails', () => {
  it('keeps the shared VaultChangeEvent source required and explicit', () => {
    const domainTypes = read('src/domain/types.ts')
    const viteTypes = read('src/vite-env.d.ts')
    const preload = read('electron/preload.ts')

    expect(domainTypes).toContain('export type VaultChangeSource')
    expect(domainTypes).toContain('source: VaultChangeSource')
    expect(viteTypes).toContain("source: import('./domain/types').VaultChangeSource")
    expect(preload).toMatch(/^import type \{[^}]*\bVaultChangeEvent\b[^}]*\} from '\.\.\/src\/domain\/types'$/mu)

    for (const source of [domainTypes, viteTypes, preload]) {
      expect(source).not.toMatch(/source\?:\s*(?:'local'|\{[^}]*VaultChange)/)
      expect(source).not.toContain("source?: 'local' | 'external'")
    }
  })

  it('prevents app-owned vault change emitters from omitting source metadata', () => {
    const capacitor = read('src/platform/capacitorPlatformApi.ts')
    const electronMain = read('electron/main.ts')
    const mobileQueue = read('ios/PoutineMobileCore/Sources/PoutineMobileCore/VaultWriteQueue.swift')

    expect(capacitor).not.toMatch(/_notifyVaultChanged\([^,\n]+,\s*['"`](?:add|change|unlink)['"`]\s*\)/)
    expect(capacitor).toContain("'conflict-resolution'")
    expect(electronMain).not.toMatch(/source:\s*['"`]local['"`]/u)
    // A main-side run job's change carries its own source (default external), never local-ui alone.
    expect(electronMain).toContain("source: change.source ?? 'local-ui'")
    // The iOS write queue reports each job's source as a renderer VaultChangeSource name.
    expect(mobileQueue).toContain('case localNative = "local-native"')
    expect(mobileQueue).not.toMatch(/= "local"$/m)
  })

})
