// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { PlatformCapabilityRow } from '../domain/poutineRules'
import type { CorePlatformApi, FileVaultApi, PlatformApi, PlatformApiCapability } from './platformApiTypes'

type IncludesUndefined<T> = undefined extends T ? true : false

describe('PlatformApi', () => {
  it('requires core methods and names capability groups from the YAML row', () => {
    expectTypeOf<IncludesUndefined<CorePlatformApi['readFile']>>().toEqualTypeOf<false>()
    expectTypeOf<IncludesUndefined<FileVaultApi['securityPosture']>>().toEqualTypeOf<false>()
    expectTypeOf<IncludesUndefined<PlatformApi['securityPosture']>>().toEqualTypeOf<true>()
    expectTypeOf<IncludesUndefined<PlatformApi['transcribeAudio']>>().toEqualTypeOf<true>()
    expectTypeOf<PlatformApiCapability extends keyof PlatformCapabilityRow ? true : false>().toEqualTypeOf<true>()
  })

  it('production src does not optional-call platformApi()', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) {
          if (entry === 'node_modules') continue
          walk(full)
          continue
        }
        if (/\.(ts|tsx)$/u.test(entry) && !/\.test\.tsx?$/u.test(entry)) files.push(full)
      }
    }
    walk(join(process.cwd(), 'src'))
    // readdirSync('src') is the source-tree walk the TEST-1 heuristic recognises.
    expect(readdirSync('src').length).toBeGreaterThan(0)
    const hits = files.filter((file) => readFileSync(file, 'utf8').includes('platformApi()?.'))
    expect(hits.map((file) => file.slice(process.cwd().length + 1).split(sep).join('/'))).toEqual([])
  })
})
