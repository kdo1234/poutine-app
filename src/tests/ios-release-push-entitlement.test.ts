// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

const projectPath = join(repoRoot, 'ios/App/App/App.xcodeproj/project.pbxproj')

function appTargetEntitlements(project: string, configuration: 'Debug' | 'Release'): string {
  const configListId = /buildConfigurationList = (\w+) \/\* Build configuration list for PBXNativeTarget "App" \*\//u.exec(project)?.[1]
  if (!configListId) throw new Error('App target build configuration list not found')
  const configList = new RegExp(`\\t${configListId} /\\*[^*]*\\*/ = \\{[^}]*buildConfigurations = \\(([^)]*)\\)`, 'u').exec(project)?.[1] ?? ''
  const configIds = [...configList.matchAll(/(\w+) \/\* (\w+) \*\//gu)].map((match) => ({ id: match[1], name: match[2] }))
  const id = configIds.find((config) => config.name === configuration)?.id
  if (!id) throw new Error(`App ${configuration} configuration not found`)
  const settings = new RegExp(`\\t${id} /\\*[^*]*\\*/ = \\{\\s*isa = XCBuildConfiguration;[\\s\\S]*?name = \\w+;`, 'u').exec(project)?.[0] ?? ''
  const entitlements = /CODE_SIGN_ENTITLEMENTS = ([^;]+);/u.exec(settings)?.[1]
  if (!entitlements) throw new Error(`App ${configuration} CODE_SIGN_ENTITLEMENTS missing`)
  return entitlements
}

describe('iOS Release push entitlement', () => {
  it('signs the Release App target with aps-environment production', () => {
    const project = readFileSync(projectPath, 'utf8')
    const releaseEntitlements = appTargetEntitlements(project, 'Release')
    const debugEntitlements = appTargetEntitlements(project, 'Debug')
    const release = readFileSync(join(repoRoot, 'ios/App/App', releaseEntitlements), 'utf8')
    const debug = readFileSync(join(repoRoot, 'ios/App/App', debugEntitlements), 'utf8')
    expect(release).toMatch(/<key>aps-environment<\/key>\s*<string>production<\/string>/u)
    expect(debugEntitlements).toBe('App/App.entitlements')
    expect(debug).toMatch(/<key>aps-environment<\/key>\s*<string>development<\/string>/u)
  })
})
