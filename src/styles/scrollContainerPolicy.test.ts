// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { at } from '../test/at';

// Guard for the iPhone "Settings goes blank when flick-scrolled" bug (U5).
//
// CSS turns `overflow-y: visible` into `auto` as soon as `overflow-x` is `hidden` (and vice
// versa), so a rule that only means "clip horizontal overflow" silently makes the element a
// vertical scroll container. On iPhone that made `.workspace-panel-card` a second scroller
// around the panel body; fast flicks chained into it and scrolled the whole panel out of view.
// Use `overflow-x: clip` to clip one axis, or declare the other axis explicitly in the same
// rule when a real scroll container is intended.

const srcRoot = resolve(__dirname, '..')

function cssFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return cssFiles(path)
    return entry.isFile() && entry.name.endsWith('.css') ? [path] : []
  })
}

export function implicitScrollContainerRules(css: string) {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
  const offenders: Array<{ line: number; selector: string }> = []
  for (const match of withoutComments.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const declarations = at(match, 2)
    const declares = (property: string) => new RegExp(`(^|[;\\s])${property}\\s*:`).test(declarations)
    const clipsWithHidden = (property: string) => new RegExp(`(^|[;\\s])${property}\\s*:\\s*hidden\\b`).test(declarations)
    if (declares('overflow') || !clipsWithHidden('overflow-x') || declares('overflow-y')) continue
    const selectorStart = (match.index ?? 0) + at(match, 1).length - at(match, 1).trimStart().length
    offenders.push({
      line: withoutComments.slice(0, selectorStart).split('\n').length,
      selector: at(match, 1).trim().replace(/\s+/g, ' '),
    })
  }
  return offenders
}

/**
 * A container query that restacks table rows (`tr`/`td`/`th` `display`) hung the layout lint
 * on the Components table. Overlay scrollbars do not change the container width, so that hang
 * was the restack, not a scrollbar oscillation. The restack stays out.
 */
export function containerQueryTableRestacks(css: string) {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
  const offenders: Array<{ line: number; selector: string }> = []
  let searchFrom = 0
  while (searchFrom < withoutComments.length) {
    const start = withoutComments.indexOf('@container', searchFrom)
    if (start < 0) break
    const open = withoutComments.indexOf('{', start)
    if (open < 0) break
    let depth = 0
    let end = open
    for (; end < withoutComments.length; end += 1) {
      const char = withoutComments[end]
      if (char === '{') depth += 1
      else if (char === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    const body = withoutComments.slice(open + 1, end)
    for (const match of body.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      const selector = match[1] ?? ''
      const declarations = match[2] ?? ''
      const tablePart = /(^|[\s,>+~])(table|thead|tbody|tr|td|th)\b/.test(selector)
      const setsDisplay = /(^|[;\s])display\s*:/.test(declarations)
      if (!tablePart || !setsDisplay) continue
      const selectorStart = open + 1 + (match.index ?? 0) + selector.length - selector.trimStart().length
      offenders.push({
        line: withoutComments.slice(0, selectorStart).split('\n').length,
        selector: selector.trim().replace(/\s+/g, ' '),
      })
    }
    searchFrom = end + 1
  }
  return offenders
}

describe('scroll container policy', () => {
  it('flags a one-axis overflow rule that silently makes the other axis scroll', () => {
    expect(implicitScrollContainerRules('.card {\n  overflow-x: hidden;\n}')).toEqual([{ line: 1, selector: '.card' }])
    expect(implicitScrollContainerRules('.card { overflow-x: clip; }')).toEqual([])
    expect(implicitScrollContainerRules('.card { overflow-x: hidden; overflow-y: auto; }')).toEqual([])
    expect(implicitScrollContainerRules('.card { overflow: hidden; overflow-x: hidden; }')).toEqual([])
    expect(implicitScrollContainerRules('.list { overflow-y: auto; }')).toEqual([])
    expect(implicitScrollContainerRules('/* overflow-x: hidden */ .card { color: red; }')).toEqual([])
  })

  it('flags a container query that restacks table rows', () => {
    expect(containerQueryTableRestacks('@container panel (max-width: 420px) {\n  tr, td { display: block; }\n}')).toEqual([{ line: 2, selector: 'tr, td' }])
    expect(containerQueryTableRestacks('@container panel (max-width: 420px) { .grid { grid-template-columns: 1fr; } }')).toEqual([])
    expect(containerQueryTableRestacks('.components-table td { display: table-cell; }')).toEqual([])
  })

  it('app CSS never restacks a table from a container query', () => {
    const offenders = cssFiles(srcRoot).flatMap((file) => containerQueryTableRestacks(readFileSync(file, 'utf8'))
      .map((offender) => `${relative(srcRoot, file)}:${offender.line} ${offender.selector}`))
    expect(offenders).toEqual([])
  })

  it('app CSS never makes a vertical scroll container implicitly (overflow-x: clip, or declare overflow-y)', () => {
    const offenders = cssFiles(srcRoot).flatMap((file) => implicitScrollContainerRules(readFileSync(file, 'utf8'))
      .map((offender) => `${relative(srcRoot, file)}:${offender.line} ${offender.selector}`))
    expect(offenders).toEqual([])
  })
})
