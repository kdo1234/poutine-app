import { describe, expect, it } from 'vitest'
import { dropSpaceBefore, fencedBodies, firstAtLineStart, replaceAngleSpans, replaceBetween, replaceMarkdownLinks, replaceWikiLinks } from './textSpans.ts'

/** A small deterministic generator so a failure reproduces. */
function samples(alphabet: string[], count: number, maxLength: number): string[] {
  let seed = 0x2545f491
  const next = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 0x100000000
  }
  return Array.from({ length: count }, () => {
    const length = Math.floor(next() * maxLength)
    return Array.from({ length }, () => alphabet[Math.floor(next() * alphabet.length)]).join('')
  })
}

function sameAsRegex(inputs: string[], actual: (text: string) => unknown, expected: (text: string) => unknown) {
  for (const input of inputs) expect(actual(input), JSON.stringify(input)).toEqual(expected(input))
}

const adversarial = (unit: string) => unit.repeat(60_000)

function linear(run: () => void) {
  const started = performance.now()
  run()
  expect(performance.now() - started).toBeLessThan(500)
}

describe('textSpans', () => {
  it('replaceAngleSpans matches /<[^>]+>/gu and /<[^>\\n]+>/gu', () => {
    const inputs = samples(['<', '>', 'a', ' ', '\n', '<>'], 4000, 14)
    sameAsRegex(inputs, (t) => replaceAngleSpans(t, ' '), (t) => t.replace(/<[^>]+>/gu, ' '))
    sameAsRegex(inputs, (t) => replaceAngleSpans(t, '', true), (t) => t.replace(/<[^>\n]+>/gu, ''))
    linear(() => replaceAngleSpans(adversarial('<'), ''))
    linear(() => replaceAngleSpans(adversarial('<a\n'), '', true))
  })

  it('replaceWikiLinks matches the wiki-link regex', () => {
    const inputs = samples(['[', ']', '|', 'a', ' '], 4000, 14)
    sameAsRegex(inputs, replaceWikiLinks, (t) => t.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/gu, '$1'))
    linear(() => replaceWikiLinks(adversarial('[[')))
    linear(() => replaceWikiLinks(adversarial('[[a]')))
  })

  it('replaceMarkdownLinks matches the markdown-link regex', () => {
    const inputs = samples(['[', ']', '(', ')', 'a', ' '], 4000, 14)
    sameAsRegex(inputs, replaceMarkdownLinks, (t) => t.replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1'))
    linear(() => replaceMarkdownLinks(adversarial('[a](')))
    linear(() => replaceMarkdownLinks(adversarial('[')))
  })

  it('replaceBetween matches a lazy open-to-close regex', () => {
    const inputs = samples(['<style', '</style>', '<STYLE', '</Style>', 'a', ' ', '\n'], 3000, 8)
    sameAsRegex(inputs, (t) => replaceBetween(t, /<style/giu, /<\/style>/giu, ''), (t) => t.replace(/<style[\s\S]*?<\/style>/giu, ''))
    linear(() => replaceBetween(adversarial('<style '), /<style/giu, /<\/style>/giu, ''))
  })

  it('dropSpaceBefore matches the whitespace-then-token regexes', () => {
    const inputs = samples([' ', '\t', '\n', ',', '.', 'a', '(n)', '@x', '@y-1', '!'], 4000, 12)
    sameAsRegex(inputs, (t) => dropSpaceBefore(t, /\(n\)/g), (t) => t.replace(/\s*\(n\)/g, ''))
    sameAsRegex(inputs, (t) => dropSpaceBefore(t, /@[\w-]+/g, { requireSpace: true }), (t) => t.replace(/\s+@[\w-]+/g, ''))
    sameAsRegex(inputs, (t) => dropSpaceBefore(t, /[,.;]/gu, { requireSpace: true, keep: true }), (t) => t.replace(/\s+([,.;])/gu, '$1'))
    sameAsRegex(inputs, (t) => dropSpaceBefore(t, /[.,!?;:]/g, { requireSpace: true, keep: true }), (t) => t.replace(/\s+([.,!?;:])/g, '$1'))
    linear(() => dropSpaceBefore(`${' '.repeat(200_000)}x`, /@[\w-]+/g, { requireSpace: true }))
    linear(() => dropSpaceBefore(`${' '.repeat(200_000)}x`, /\(n\)/g))
  })

  it('firstAtLineStart matches the anchored multiline regexes', () => {
    const inputs = samples([' ', '\n', '\r', '\t', 'format', ':', '=', '"v"', 'x', '-', 'title'], 5000, 10)
    const group = (match: RegExpExecArray | null) => match?.[1]
    sameAsRegex(inputs, (t) => group(firstAtLineStart(t, /format\s*=\s*"([^"]+)"/gu)), (t) => group(/^\s*format\s*=\s*"([^"]+)"/mu.exec(t)))
    sameAsRegex(inputs, (t) => firstAtLineStart(t, /format\s*:/g) !== null, (t) => /^\s*format\s*:/m.test(t))
    sameAsRegex(inputs, (t) => firstAtLineStart(t, /-\s+title\s*:/g, '\n')?.lineStart ?? -1, (t) => t.search(/(?:^|\n)\s*-\s+title\s*:/))
    linear(() => firstAtLineStart(`${' '.repeat(200_000)}x`, /format\s*:/g))
    linear(() => firstAtLineStart(adversarial('x format'), /format\s*=\s*"([^"]+)"/gu))
  })

  it('fencedBodies matches the fenced-block regexes', () => {
    const inputs = samples(['```', 'yaml', 'yml', 'plaintext', ' ', '\n', 'a', '`'], 4000, 10)
    sameAsRegex(inputs, (t) => fencedBodies(t, /```(?:ya?ml)?\s*/gi), (t) => Array.from(t.matchAll(/```(?:ya?ml)?\s*([\s\S]*?)```/gi), (m) => m[1] ?? ''))
    sameAsRegex(inputs, (t) => fencedBodies(t, /```(?:ya?ml|plaintext)?\s*/gi), (t) => Array.from(t.matchAll(/```(?:ya?ml|plaintext)?\s*([\s\S]*?)```/gi), (m) => m[1] ?? ''))
    linear(() => fencedBodies(`\`\`\`${' '.repeat(200_000)}x`, /```(?:ya?ml)?\s*/gi))
  })
})
