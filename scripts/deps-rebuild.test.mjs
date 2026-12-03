import { describe, expect, it } from 'vitest'
import { depsRebuildPackages } from './deps-rebuild.mjs'

describe('deps:rebuild packages', () => {
  it('rebuilds fsevents on Darwin only', () => {
    expect(depsRebuildPackages('darwin')).toEqual(['esbuild', 'koffi', 'fsevents'])
    expect(depsRebuildPackages('win32')).toEqual(['esbuild', 'koffi'])
    expect(depsRebuildPackages('linux')).toEqual(['esbuild', 'koffi'])
  })
})
