import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import ratchets from '../../config/principle-ratchets.json' with { type: 'json' }
import { contrastFailures, contrastMatrix, decorativeTokens, themeBlocks, themeVariants } from '../test/themeContrast'

const themeCss = readFileSync(join(process.cwd(), 'src/styles/theme.css'), 'utf8')

describe('theme token contrast (D4f, A11-3, A11-4; ratchet token-contrast-failures)', () => {
  it('meets WCAG AA for every pair in the matrix, in light, dark and both Increase Contrast variants', () => {
    const failures = contrastFailures(themeCss).map((pair) => `${pair.variant}: ${pair.fg} on ${pair.bg} is ${pair.ratio.toFixed(2)}:1 (needs ${pair.min}:1)`)
    expect(failures.length).toBeLessThanOrEqual(ratchets['token-contrast-failures'])
    expect(failures).toEqual([])
  })

  it('checks the whole matrix in every variant, with Increase Contrast raising muted text to 7:1 and borders to 3:1', () => {
    const blocks = themeBlocks(themeCss)
    for (const variant of themeVariants) expect(contrastMatrix(blocks, variant).length).toBeGreaterThan(250)
    const more = contrastMatrix(blocks, 'dark-contrast-more')
    expect(more.find((pair) => pair.fg === '--muted-2' && pair.bg === '--panel' && pair.min === 7)?.ratio).toBeGreaterThanOrEqual(7)
    expect(more.find((pair) => pair.fg === '--border' && pair.bg === '--bg')?.ratio).toBeGreaterThanOrEqual(3)
    for (const reason of Object.values(decorativeTokens)) expect(reason.length).toBeGreaterThan(20)
  })

  it('fails a planted low-contrast token (the bad example)', () => {
    const planted = themeCss.replace(/(\.app-shell \{[\s\S]*?--muted-2:\s*)[^;]+;/u, '$1#8a8176;')
    expect(contrastFailures(planted).some((pair) => pair.variant === 'light' && pair.fg === '--muted-2' && pair.bg === '--bg' && pair.ratio < 3.7)).toBe(true)
  })
})

describe('Reduce Transparency (A11-13, D13)', () => {
  const stylesDir = join(process.cwd(), 'src/styles')
  const declarations = (property: string) => readdirSync(stylesDir)
    .filter((file) => file.endsWith('.css'))
    .flatMap((file) => readFileSync(join(stylesDir, file), 'utf8').split('\n')
      .filter((line) => new RegExp(`^\\s*${property}\\s*:`, 'u').test(line))
      .map((line) => `${file}: ${line.trim()}`))

  it('has one rule in the theme tokens that makes the translucent surfaces opaque, with no blur', () => {
    const block = /@media \(prefers-reduced-transparency: reduce\) \{\s*\.app-shell \{([^}]*)\}/u.exec(themeCss)?.[1] ?? ''
    expect(block).toContain('--reduced-transparency-surface: var(--panel);')
    expect(block).toContain('--reduced-transparency-filter: none;')
  })

  it('makes every backdrop filter yield to the setting', () => {
    const filters = [...declarations('backdrop-filter'), ...declarations('-webkit-backdrop-filter')]
    expect(filters.length).toBeGreaterThan(0)
    expect(filters.filter((line) => !line.includes('var(--reduced-transparency-filter,'))).toEqual([])
  })
})
