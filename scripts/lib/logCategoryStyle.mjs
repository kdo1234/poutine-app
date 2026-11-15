/**
 * PoutineNativeLogger category style (X15, SEC-7). A category is kebab-case:
 * lowercase words and digits, hyphen-separated. One style, no second name.
 */

import { stripBlockComments, stripLineComments } from './textTails.mjs'

/** @param {string} category */
export function isKebabLogCategory(category) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(category)
}

/** Swift source with block and line comments removed, so a mentioned old name is not a call. */
function swiftCode(source) {
  return stripLineComments(stripBlockComments(source))
}

/**
 * Category arguments of `PoutineNativeLogger(category:)` that are not kebab-case.
 * A non-literal argument counts: the style cannot hide in a variable.
 * @param {string} source
 * @returns {string[]}
 */
export function nonKebabLogCategories(source) {
  const found = []
  const pattern = /PoutineNativeLogger\(\s*category:\s*("(?:\\.|[^"\\])*"|[^,\n)]+)/g
  for (const match of swiftCode(source).matchAll(pattern)) {
    const raw = match[1].trim()
    const literal = /^"((?:\\.|[^"\\])*)"$/u.exec(raw)
    if (!literal) {
      found.push(raw)
      continue
    }
    const value = literal[1].replace(/\\"/g, '"')
    if (!isKebabLogCategory(value)) found.push(value)
  }
  return found
}

/** @param {string} source */
export function nonKebabLogCategoryCount(source) {
  return nonKebabLogCategories(source).length
}

/**
 * Rewrites a non-kebab `PoutineNativeLogger` category literal to kebab-case
 * (`watch_capture` to `watch-capture`). Leaves a value that would not become
 * kebab-case, and leaves event names, alone. Idempotent.
 * @param {string} source
 */
export function rewriteNativeLogCategories(source) {
  return source.replace(/PoutineNativeLogger\(\s*category:\s*"([^"\\]*)"/g, (full, value) => {
    if (isKebabLogCategory(value)) return full
    const next = value.replaceAll('_', '-').toLowerCase()
    if (!isKebabLogCategory(next)) return full
    return full.replace(/"[^"]*"$/u, `"${next}"`)
  })
}
