// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { at } from '../test/at';

const stylesDir = __dirname
const componentsDir = resolve(__dirname, '../components')
const cssByFile = Object.fromEntries(
  readdirSync(stylesDir)
    .filter((file) => file.endsWith('.css'))
    .map((file) => [file, readFileSync(resolve(stylesDir, file), 'utf8')]),
)
const componentSourceByFile = Object.fromEntries(
  readdirSync(componentsDir)
    .filter((file) => /\.(?:tsx?|jsx?)$/.test(file))
    .map((file) => [file, readFileSync(resolve(componentsDir, file), 'utf8')]),
)

describe('motion CSS contract', () => {
  it('defines shared motion tokens and reduced-motion behavior', () => {
    const css = cssByFile['motion.css']
    for (const token of ['--motion-fast', '--motion-standard', '--motion-panel', '--motion-panel-emphasis', '--motion-panel-slide-distance-emphasis', '--motion-ease-standard']) {
      expect(css, token).toMatch(new RegExp(`${token}:`))
    }
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain('.motion-popover')
    expect(css).toContain('.motion-height-collapse')
  })

  it('keeps raw transition and animation timings in approved token files only', () => {
    const rawTiming = /(?:transition|animation)[^;{}]*(?:\b\d+(?:\.\d+)?m?s\b|cubic-bezier\(|ease-in-out)/g
    const allowRawTiming = new Set(['motion.css'])

    for (const [file, css] of Object.entries(cssByFile)) {
      if (allowRawTiming.has(file)) continue
      expect(Array.from(css.matchAll(rawTiming), (match) => match[0]), file).toEqual([])
    }
  })

  it('gives every infinite busy animation a non-motion style under Reduce Motion (W16)', () => {
    const srcDir = resolve(__dirname, '..')
    const reduced = at(cssByFile, 'motion.css').slice(at(cssByFile, 'motion.css').indexOf('@media (prefers-reduced-motion: reduce)'))
    const busyList = reduced.slice(reduced.indexOf('/* Busy indicators'), reduced.indexOf('motion-busy-fade'))
    const busySelectors = new Set(at(at(busyList.split('*/'), 1).split('{'), 0).split(',').map((selector) => selector.trim()))
    const infinite: string[] = []
    for (const entry of readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.css')) continue
      const path = resolve(entry.parentPath, entry.name)
      const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/animation(?:-iteration-count)?:[^;]*\binfinite\b/.test(at(rule, 2)) || at(rule, 2).includes('motion-busy-fade')) continue
        for (const selector of at(rule, 1).split(',')) infinite.push(`${relative(srcDir, path)}: ${selector.trim()}`)
      }
    }
    expect(infinite.length).toBeGreaterThanOrEqual(7)
    expect(infinite.filter((entry) => !busySelectors.has(entry.slice(entry.indexOf(': ') + 2)))).toEqual([])
  })

  it('does not import the removed viewport layer', () => {
    for (const [file, source] of Object.entries(componentSourceByFile)) {
      expect(source.includes("from './ViewportClampedLayer'"), file).toBe(false)
    }
  })
})
