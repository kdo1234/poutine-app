import { describe, expect, it } from 'vitest'
import { packageJsonWidens } from './packageJsonWidens.mjs'

const base = { name: 'x', version: '1.0.0', description: 'a', build: { electronLanguages: ['en'] }, scripts: { dev: 'vite', test: 'vitest run', 'gate:x': 'a', 'pack:mac': 'b' }, dependencies: { a: '1' }, devDependencies: { b: '1' } }
const widens = (change) => packageJsonWidens(JSON.stringify(base), JSON.stringify({ ...base, ...change }))

describe('packageJsonWidens', () => {
  it.each([
    ['build.electronLanguages', { build: { electronLanguages: ['en', 'fr'] } }],
    ['description', { description: 'b' }],
    ['version', { version: '2.0.0' }],
    ['productName', { productName: 'P' }],
    ['nothing', {}],
  ])('selects nothing for %s', (_name, change) => {
    expect(widens(change)).toBe(false)
  })

  it.each([
    ['dependencies', { dependencies: { a: '2' } }],
    ['devDependencies', { devDependencies: { b: '1', c: '1' } }],
    ['optionalDependencies', { optionalDependencies: { c: '1' } }],
    ['overrides', { overrides: { a: '3' } }],
    ['type', { type: 'module' }],
    ['imports', { imports: { '#a': './a.js' } }],
    ['exports', { exports: './a.js' }],
    ['main', { main: 'x.js' }],
    ['vitest', { vitest: { a: 1 } }],
    ['any script change', { scripts: { ...base.scripts, 'pack:mac': 'c' } }],
    ['a new script', { scripts: { ...base.scripts, 'pack:win': 'c' } }],
    ['a test script', { scripts: { ...base.scripts, test: 'vitest run --x' } }],
    ['a gate script', { scripts: { ...base.scripts, 'gate:x': 'z' } }],
    ['a removed test script', { scripts: { dev: 'vite' } }],
  ])('widens for %s', (_name, change) => {
    expect(widens(change)).toBe(true)
  })

  it('widens when either side is unparseable', () => {
    expect(packageJsonWidens('{', JSON.stringify(base))).toBe(true)
    expect(packageJsonWidens(JSON.stringify(base), '')).toBe(true)
    expect(packageJsonWidens(JSON.stringify(base), 'null')).toBe(true)
  })
})
