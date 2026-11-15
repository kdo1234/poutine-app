import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { escapeRegExp } from '../domain/regExpEscape'

export function readCssWithImports(filePath: string, seen = new Set<string>()): string {
  const resolved = resolve(filePath)
  if (seen.has(resolved)) return ''
  seen.add(resolved)

  const css = readFileSync(resolved, 'utf8')
  return css.replace(/^@import\s+['"](.+)['"];\s*$/gm, (_match, importPath: string) =>
    readCssWithImports(resolve(dirname(resolved), importPath), seen),
  )
}

export function readNumericDeclaration(css: string, selector: string, property: string): number {
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- selector is controlled test fixture text and escaped before interpolation.
  const block = css.match(new RegExp(`${escapeRegExp(selector)}\\s*{(?<body>[^}]*)}`, 's'))?.groups?.body
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- property is controlled test fixture text.
  const value = block?.match(new RegExp(`${property}\\s*:\\s*(\\d+)`))?.[1]
  if (!value) throw new Error(`Missing ${property} for ${selector}`)
  return Number(value)
}
