import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { capacitorPackageClassList } from './iosPluginClasses.mjs'

const contractsDir = join(process.cwd(), 'shared/contracts/native/plugins')

/** Plugins with a contract that the app deliberately doesn't register, each with its reason. */
const notRegistered = new Map([])

describe('iOS Capacitor packageClassList', () => {
  it('registers the class of every native plugin contract', () => {
    const missing = readdirSync(contractsDir)
      .filter((file) => file.endsWith('.json'))
      .map((file) => JSON.parse(readFileSync(join(contractsDir, file), 'utf8')).plugin)
      .filter((plugin) => !notRegistered.has(plugin) && !capacitorPackageClassList.includes(`${plugin}Plugin`))
    expect(missing).toEqual([])
  })

  it('registers every Capacitor plugin class defined in the PoutinePlugins sources', () => {
    const sources = join(process.cwd(), 'ios/PoutinePlugins/Sources')
    const defined = readdirSync(sources, { recursive: true })
      .filter((file) => String(file).endsWith('.swift'))
      .flatMap((file) => [...readFileSync(join(sources, String(file)), 'utf8').matchAll(/class (Poutine\w+Plugin)\s*:\s*CAPPlugin\b/gu)].map((match) => match[1]))
    expect(defined.length).toBeGreaterThan(10)
    expect(defined.filter((name) => !capacitorPackageClassList.includes(name))).toEqual([])
  })

  it('registers the Learn listening player (native playback while the phone is locked)', () => {
    expect(capacitorPackageClassList).toContain('PoutineListeningPlayerPlugin')
  })

  it('every other copy of the list matches it exactly (capacitor.config.ts, the bridge, the linker list)', async () => {
    const { default: config } = await import('../../capacitor.config.ts')
    expect(config.packageClassList).toEqual(capacitorPackageClassList)
    const poutine = capacitorPackageClassList.filter((name) => name.startsWith('Poutine'))
    const appDir = join(process.cwd(), 'ios/App/App/App')
    const bridge = readFileSync(join(appDir, 'PoutineBridgeViewController.swift'), 'utf8')
    expect([...bridge.matchAll(/registerPluginType\((\w+)\.self\)/gu)].map((match) => match[1])).toEqual(poutine)
    const linked = readFileSync(join(appDir, 'PluginRegistration.swift'), 'utf8')
    expect([...linked.matchAll(/^\s+(Poutine\w+Plugin)\.self,$/gmu)].map((match) => match[1])).toEqual(poutine)
  })
})
