import { at } from './at';
/**
 * WCAG contrast of the theme tokens (D4f, A11-3, A11-4), read from src/styles/theme.css:
 * the light tokens (`.app-shell`), the dark overrides (`.app-shell[data-theme="dark"]`) and
 * both Increase Contrast blocks (`@media (prefers-contrast: more)` per `[data-theme]`).
 * Token values resolve `var()`, hex, `rgb()` and `color-mix(in srgb, …)`; a colour with alpha
 * is composited over the surface it is drawn on.
 */
type Rgba = { r: number; g: number; b: number; a: number }
export type ThemeVariant = 'light' | 'dark' | 'light-contrast-more' | 'dark-contrast-more'
export type ContrastPair = { variant: ThemeVariant; fg: string; bg: string; min: number; ratio: number }

export type ThemeBlocks = Record<'light' | 'dark' | 'lightMore' | 'darkMore', Record<string, string>>

function declarations(body: string): Record<string, string> {
  const tokens: Record<string, string> = {}
  for (const match of body.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gu)) tokens[at(match, 1)] = at(match, 2).trim()
  return tokens
}

/** The body of the first rule whose selector is exactly `selector` in `css`. */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) return ''
  const open = css.indexOf('{', start)
  let depth = 0
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    if (css[index] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(open + 1, index)
    }
  }
  return ''
}

/** Every `@media (prefers-contrast: more)` block's body, concatenated. */
function contrastMoreBodies(css: string): string[] {
  const bodies: string[] = []
  let from = 0
  for (;;) {
    const start = css.indexOf('@media (prefers-contrast: more)', from)
    if (start < 0) return bodies
    const open = css.indexOf('{', start)
    let depth = 0
    let index = open
    for (; index < css.length; index += 1) {
      if (css[index] === '{') depth += 1
      if (css[index] === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    bodies.push(css.slice(open + 1, index))
    from = index
  }
}

export function themeBlocks(css: string): ThemeBlocks {
  const more = contrastMoreBodies(css).join('\n')
  return {
    light: declarations(ruleBody(css, '.app-shell')),
    dark: declarations(ruleBody(css, '.app-shell[data-theme="dark"]')),
    lightMore: declarations(ruleBody(more, '.app-shell[data-theme="light"]')),
    darkMore: declarations(ruleBody(more, '.app-shell[data-theme="dark"]')),
  }
}

function variantTokens(blocks: ThemeBlocks, variant: ThemeVariant): Record<string, string> {
  switch (variant) {
    case 'light': return blocks.light
    case 'dark': return { ...blocks.light, ...blocks.dark }
    case 'light-contrast-more': return { ...blocks.light, ...blocks.lightMore }
    case 'dark-contrast-more': return { ...blocks.light, ...blocks.dark, ...blocks.darkMore }
  }
}

function parseHex(value: string): Rgba | null {
  const hex = value.slice(1)
  const full = hex.length <= 4 ? [...hex].map((char) => char + char).join('') : hex
  if (!/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/iu.test(full)) return null
  const channel = (offset: number) => Number.parseInt(full.slice(offset, offset + 2), 16)
  return { r: channel(0), g: channel(2), b: channel(4), a: full.length === 8 ? channel(6) / 255 : 1 }
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (char === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else current += char
  }
  parts.push(current.trim())
  return parts
}

/** Resolves one token's value to a colour, or null when it is not a colour. */
function resolveColor(value: string, tokens: Record<string, string>, depth = 0): Rgba | null {
  if (depth > 20) return null
  const text = value.trim()
  const variable = /^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*(.+))?\)$/iu.exec(text)
  if (variable) {
    const next = tokens[at(variable, 1)] ?? variable[2]
    return next === undefined ? null : resolveColor(next, tokens, depth + 1)
  }
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (text.startsWith('#')) return parseHex(text)
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[/,]\s*([\d.]+)(%?))?\s*\)$/u.exec(text)
  if (rgb) {
    const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]) / (rgb[5] ? 100 : 1)
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: alpha }
  }
  const mix = /^color-mix\(\s*in srgb\s*,(.+)\)$/u.exec(text)
  if (mix) {
    const [first, second] = splitTopLevel(at(mix, 1)).map((part) => {
      const weighted = /^(.*?)\s+([\d.]+)%$/u.exec(part)
      return { color: resolveColor(weighted ? at(weighted, 1) : part, tokens, depth + 1), weight: weighted ? Number(weighted[2]) / 100 : null }
    })
    if (!first?.color || !second?.color) return null
    const p1 = first.weight ?? (second.weight === null ? 0.5 : 1 - second.weight)
    const p2 = second.weight ?? 1 - p1
    // CSS color-mix premultiplies alpha.
    const alpha = first.color.a * p1 + second.color.a * p2
    const channel = (key: 'r' | 'g' | 'b') => alpha === 0 ? 0 : (first.color![key] * first.color!.a * p1 + second.color![key] * second.color!.a * p2) / alpha
    return { r: channel('r'), g: channel('g'), b: channel('b'), a: alpha }
  }
  return null
}

function over(top: Rgba, under: Rgba): Rgba {
  const a = top.a + under.a * (1 - top.a)
  const channel = (key: 'r' | 'g' | 'b') => (top[key] * top.a + under[key] * under.a * (1 - top.a)) / (a || 1)
  return { r: channel('r'), g: channel('g'), b: channel('b'), a }
}

function luminance(color: Rgba): number {
  const linear = (value: number) => {
    const c = value / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b)
}

/** The contrast of `fg` drawn on `bg`, the surface itself drawn on the page background `--bg`. */
function contrastRatio(tokens: Record<string, string>, fg: string, bg: string): number {
  const page = resolveColor(`var(${'--bg'})`, tokens)
  const surfaceColor = resolveColor(`var(${bg})`, tokens)
  const textColor = resolveColor(`var(${fg})`, tokens)
  if (!page || !surfaceColor || !textColor) throw new Error(`theme contrast: ${fg} on ${bg} does not resolve to colours`)
  const surface = over(surfaceColor, { ...page, a: 1 })
  const ink = over(textColor, surface)
  const lightSource = [luminance(ink), luminance(surface)].sort((a, b) => b - a)
  const light = at(lightSource, 0)
  const dark = at(lightSource, 1)
  return (light + 0.05) / (dark + 0.05)
}

/** Surfaces text and controls sit on. */
const contrastSurfaces = ['--bg', '--bg-2', '--panel', '--panel-2', '--panel-3', '--field-bg', '--sidebar-bg'] as const

/** A button's label on its own resting, hover and pressed backgrounds. */
const buttonTextTokens = ['--button-text', '--button-text-hover'] as const
const buttonSurfaces = ['--button-bg', '--button-hover', '--button-active'] as const

/** Text tokens: at least 4.5:1 on every surface (1.4.3). */
const textTokens = [
  '--text', '--text-muted', '--muted', '--muted-2', '--placeholder', '--field-placeholder', '--field-text', '--text-soft',
  '--accent', '--accent-text', '--danger', '--danger-text', '--success', '--warning', '--urgent', '--overdue', '--info',
  '--task-progress', '--recording', '--button-text', '--button-text-hover', '--markdown-text', '--markdown-link',
  '--sidebar-label', '--syntax-comment', '--syntax-keyword', '--syntax-atom', '--syntax-number', '--syntax-string',
  '--syntax-property', '--syntax-punctuation',
] as const

/** Text drawn on its own background token (4.5:1). */
const ownBackgroundPairs: ReadonlyArray<readonly [string, string]> = [
  ['--accent-contrast', '--accent'], ['--accent-contrast', '--accent-strong'], ['--accent-contrast', '--recording-bg'],
  ['--accent-text', '--accent-bg'], ['--danger-text', '--danger-bg'], ['--urgent', '--urgent-bg'], ['--overdue', '--overdue-bg'],
  ['--success', '--success-bg'], ['--info', '--info-bg'], ['--recording-text', '--recording-soft-bg'],
  ['--task-progress', '--task-progress-bg'], ['--user-message-text', '--user-message-bg'],
  ['--button-error-text', '--button-error-bg'], ['--button-error-text', '--button-error-hover-bg'],
]

/** Non-text: component boundaries, focus and chart marks reach 3:1 (1.4.11). */
const nonTextTokens = [
  '--field-border', '--border-strong', '--field-border-focus', '--accent',
  '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5', '--chart-6', '--chart-7', '--chart-8',
] as const
const nonTextSurfaces = ['--bg', '--panel', '--panel-2', '--field-bg'] as const

/**
 * Decorative tokens are left soft on purpose, each with its reason. Under Increase Contrast
 * they still reach 3:1 (A11-3).
 */
export const decorativeTokens: Record<string, string> = {
  '--border': 'separates regions and cards; a control\'s own boundary uses --field-border or --border-strong',
  '--border-soft': 'hairline between rows and list items, never the only edge of a control',
  '--divider': 'section rule between blocks of text',
}

/** Increase Contrast raises these text tokens to 7:1 on the page and panel surfaces. */
const contrastMoreTextTokens = ['--muted', '--muted-2', '--placeholder'] as const
const contrastMoreSurfaces = ['--bg', '--panel', '--panel-2'] as const

export const themeVariants: readonly ThemeVariant[] = ['light', 'dark', 'light-contrast-more', 'dark-contrast-more']

/** Every pair in D4f's matrix with its ratio and minimum, for one variant. */
export function contrastMatrix(blocks: ThemeBlocks, variant: ThemeVariant): ContrastPair[] {
  const tokens = variantTokens(blocks, variant)
  const more = variant.endsWith('contrast-more')
  const pair = (fg: string, bg: string, min: number): ContrastPair => ({ variant, fg, bg, min, ratio: contrastRatio(tokens, fg, bg) })
  const pairs: ContrastPair[] = []
  for (const fg of textTokens) for (const bg of contrastSurfaces) pairs.push(pair(fg, bg, 4.5))
  for (const fg of buttonTextTokens) for (const bg of buttonSurfaces) pairs.push(pair(fg, bg, 4.5))
  for (const [fg, bg] of ownBackgroundPairs) pairs.push(pair(fg, bg, 4.5))
  for (const fg of nonTextTokens) for (const bg of nonTextSurfaces) pairs.push(pair(fg, bg, 3))
  if (more) {
    for (const fg of contrastMoreTextTokens) for (const bg of contrastMoreSurfaces) pairs.push(pair(fg, bg, 7))
    for (const fg of Object.keys(decorativeTokens)) for (const bg of nonTextSurfaces) pairs.push(pair(fg, bg, 3))
  }
  return pairs
}

/** The pairs below their minimum, across every variant (the `token-contrast-failures` measure). */
export function contrastFailures(css: string): ContrastPair[] {
  const blocks = themeBlocks(css)
  return themeVariants.flatMap((variant) => contrastMatrix(blocks, variant)).filter((pair) => pair.ratio < pair.min)
}

/**
 * `prefers-contrast-theme-coverage` (A11-3): Increase Contrast lives only in theme.css, as one
 * block per `[data-theme]`; every token it sets exists in the base tokens and is set for both
 * themes. Returns one line per problem.
 */
export function contrastMoreCoverageProblems(files: ReadonlyArray<{ rel: string; css: string }>): string[] {
  const problems: string[] = []
  for (const { rel, css } of files) {
    const bodies = contrastMoreBodies(css)
    if (bodies.length === 0) continue
    if (!rel.endsWith('src/styles/theme.css')) {
      problems.push(`${rel}: a prefers-contrast block outside theme.css`)
      continue
    }
    const blocks = themeBlocks(css)
    for (const body of bodies) {
      const selectors = [...body.matchAll(/([^{}]+)\{/gu)].map((match) => at(match, 1).trim())
      for (const selector of selectors) {
        if (selector !== '.app-shell[data-theme="light"]' && selector !== '.app-shell[data-theme="dark"]') problems.push(`${rel}: prefers-contrast selector ${selector} is not one theme`)
      }
    }
    const known = new Set([...Object.keys(blocks.light), ...Object.keys(blocks.dark)])
    for (const name of new Set([...Object.keys(blocks.lightMore), ...Object.keys(blocks.darkMore)])) {
      if (!known.has(name)) problems.push(`${rel}: Increase Contrast sets unknown token ${name}`)
      if (!(name in blocks.lightMore) || !(name in blocks.darkMore)) problems.push(`${rel}: Increase Contrast sets ${name} for one theme only`)
    }
  }
  return problems
}
