// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// E3: 3–4B MLX models need more headroom than the OS gives an app by default.
// The `increased-memory-limit` entitlement raises the jetsam ceiling on
// Apple-Intelligence-eligible devices. The simulator build check proves the
// entitlements file is well-formed and actually signed in; this test guards
// the source-level wiring (entitlement value + Xcode build setting).
const entitlementsPath = 'ios/App/App/App/App.entitlements'
const projectPath = 'ios/App/App/App.xcodeproj/project.pbxproj'

async function read(path: string) {
  return readFile(join(repoRoot, path), 'utf8')
}

describe('iOS increased-memory-limit entitlement', () => {
  it('grants com.apple.developer.kernel.increased-memory-limit', async () => {
    const entitlements = await read(entitlementsPath)
    expect(entitlements).toMatch(
      /<key>com\.apple\.developer\.kernel\.increased-memory-limit<\/key>\s*<true\/>/u,
    )
  })

  it('signs the App target with the entitlements file in both Debug and Release', async () => {
    const project = await read(projectPath)
    // Only the App target's configurations: the extensions (Q1 widgets, Share, Safari)
    // carry their own app-group entitlements files.
    const configListId = /buildConfigurationList = (\w+) \/\* Build configuration list for PBXNativeTarget "App" \*\//u.exec(project)?.[1]
    expect(configListId).toBeTruthy()
    const configList = new RegExp(`\\t${configListId} /\\*[^*]*\\*/ = \\{[^}]*buildConfigurations = \\(([^)]*)\\)`, 'u').exec(project)?.[1] ?? ''
    const configIds = [...configList.matchAll(/(\w+) \/\* (\w+) \*\//gu)].map((match) => ({ id: match[1], name: match[2] }))
    expect(configIds.map((config) => config.name).sort()).toEqual(['Debug', 'Release'])
    for (const { id, name } of configIds) {
      const settings = new RegExp(`\\t${id} /\\*[^*]*\\*/ = \\{\\s*isa = XCBuildConfiguration;[\\s\\S]*?name = \\w+;`, 'u').exec(project)?.[0] ?? ''
      const entitlements = /CODE_SIGN_ENTITLEMENTS = ([^;]+);/u.exec(settings)?.[1]
      expect(entitlements).toBeTruthy()
      if (name === 'Debug') expect(entitlements).toBe('App/App.entitlements')
      const file = await read(`ios/App/App/${entitlements}`)
      expect(file).toMatch(
        /<key>com\.apple\.developer\.kernel\.increased-memory-limit<\/key>\s*<true\/>/u,
      )
    }
  })
})
