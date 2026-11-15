// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { at } from '../test/at';

/**
 * Verifies the poutine-view categorical chart palette (theme.css --chart-1…8,
 * finding 5) is actually distinguishable in both themes — the bug this
 * replaces was two semantic status tokens (--warning/--overdue) being the
 * exact same hex in dark mode, so two chart series became indistinguishable.
 */
const themeCss = readFileSync(resolve(__dirname, './theme.css'), 'utf8')

const chartTokenNames = Array.from({ length: 8 }, (_, index) => `--chart-${index + 1}`)

function themeBlock(css: string, selector: RegExp): string {
  const start = css.search(selector)
  if (start < 0) throw new Error(`Unable to find block for ${selector}`)
  const openBrace = css.indexOf('{', start)
  let depth = 0
  for (let index = openBrace; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    else if (css[index] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(openBrace + 1, index)
    }
  }
  throw new Error('Unbalanced braces in theme.css')
}

function chartHexValues(block: string): string[] {
  return chartTokenNames.map((name) => {
    const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(block)
    if (!match) throw new Error(`${name} is not defined in this theme block`)
    return at(match, 1).toLowerCase()
  })
}

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

function rgbDistance(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a)
  const [r2, g2, b2] = hexToRgb(b)
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2)
}

function assertAllDistinct(values: string[], label: string) {
  for (let i = 0; i < values.length; i += 1) {
    for (let j = i + 1; j < values.length; j += 1) {
      expect(values[i], `${label}: ${chartTokenNames[i]} vs ${chartTokenNames[j]} must not be the exact same color`).not.toBe(values[j])
      expect(
        rgbDistance(at(values, i), at(values, j)),
        `${label}: ${chartTokenNames[i]} (${values[i]}) and ${chartTokenNames[j]} (${values[j]}) are too close to tell apart`,
      ).toBeGreaterThan(50)
    }
  }
}

describe('poutine-view chart palette distinctness (finding 5)', () => {
  it('defines all 8 tokens with no duplicate/near-duplicate colors in light mode', () => {
    const lightBlock = themeBlock(themeCss, /\.app-shell(?!\[)/)
    assertAllDistinct(chartHexValues(lightBlock), 'light theme')
  })

  it('defines all 8 tokens with no duplicate/near-duplicate colors in dark mode', () => {
    const darkBlock = themeBlock(themeCss, /\.app-shell\[data-theme="dark"\]/)
    assertAllDistinct(chartHexValues(darkBlock), 'dark theme')
  })
})
