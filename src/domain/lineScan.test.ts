import { isDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  atxHeading, blankParenSpans, firstToLastBrace, fencedBlockBody, fencedBlockRanges, hashHeadingText, isTableRule,
  lineAfterMarker, listItem, matchSlashCommand, removeAngleSpans, replaceAfterIdentifier, replaceLinkLabels, restAfterSpace,
  splitOuterSpace, taggedBlocks,
} from './lineScan'
import { fastestOf } from '../test/fastestOf'

const PIECES = ['#', '##', ' ', '  ', 'a', '\n', '\r', '-', '*', '1', '.', ')', '|', ':', '`', '[', ']', '(', '<', '>', '{', '}', '_', '·']

type Same = (actual: unknown, expected: unknown) => void

/**
 * Runs `check` on every string of up to `depth` pieces and reports the first differences. The walk
 * compares directly: millions of `expect` calls ran it past the default timeout on a loaded machine.
 */
function everyString(depth: number, check: (value: string, same: Same) => void) {
  const different: { input: string; actual: unknown; expected: unknown }[] = []
  const walk = (prefix: string, left: number) => {
    check(prefix, (actual, expected) => {
      if (different.length < 5 && !isDeepStrictEqual(actual, expected)) different.push({ input: prefix, actual, expected })
    })
    if (left === 0 || different.length >= 5) return
    for (const piece of PIECES) walk(prefix + piece, left - 1)
  }
  walk('', depth)
  expect(different).toEqual([])
}

const LONG = 60_000

describe('lineScan matches the regexes it replaces', () => {
  it('headings and markers', () => {
    everyString(4, (s, same) => {
      const heading = /^(#{1,3})\s+(.+)$/.exec(s)
      const hashes = /^#{1,3}/u.exec(s)?.[0] ?? ''
      same(hashes ? restAfterSpace(s, hashes.length) : null, heading ? (heading[2] ?? '') : null)
      const atx = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(s)
      same(atxHeading(s), atx ? { hashes: atx[1], text: atx[2] } : null)
      const h2 = /^##\s+(.+?)\s*$/.exec(s)
      same(lineAfterMarker(s, '##'), h2 ? (h2[1] ?? '') : null)
      const hash = /^\s*#{1,6}\s+(.*)$/u.exec(s)
      same(hashHeadingText(s), hash ? (hash[1] ?? '') : null)
      const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/u.exec(s)
      same(listItem(s), item ? { ordinal: item[2], text: item[3] ?? '' } : null)
      const bullet = /^[-*]\s+(.*)$/.exec(s)
      same(s[0] === '-' || s[0] === '*' ? restAfterSpace(s, 1, { allowEmpty: true }) : null, bullet ? (bullet[1] ?? '') : null)
      const table = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/u.test(s)
      same(isTableRule(s), table)
      const slash = /^\/a(?:\s+([^\n]*))?$/i.exec(s)
      same(matchSlashCommand(s, 'a'), slash ? { args: slash[1] } : null)
    })
    for (const s of ['| --- | :-: |', '|---|', '-- | --', '--|', '| |', '||', ' -- ', '--||', '|--|--|']) {
      expect(isTableRule(s)).toBe(/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/u.test(s))
    }
  })

  it('spans and braces', () => {
    everyString(4, (s, same) => {
      same(replaceLinkLabels(s), s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'))
      same(removeAngleSpans(s), s.replace(/<[^>]+>/g, ''))
      same(blankParenSpans(s), s.replace(/\([^)]*\)/gu, ' '))
      same(firstToLastBrace(s), /\{[\s\S]*\}/u.exec(s)?.[0] ?? null)
      same(fencedBlockBody(s), /^```[^\n]*\n?([\s\S]*?)\n```$/u.exec(s)?.[1] ?? null)
      same(replaceAfterIdentifier(replaceAfterIdentifier(s, '(', ' of '), '[', ' at '), s.replace(/(?<=[A-Za-z_]\w*)\(/gu, ' of ').replace(/(?<=[A-Za-z_]\w*)\[/gu, ' at '))
    })
    for (const s of ['```\n```', '```js\nx\n```', 'a ```\nb\n``` c ```\nd\n```', '```\n```\n```', '```a```\n```', 'x\n```']) {
      expect(fencedBlockRanges(s)).toEqual([...s.matchAll(/```[^\n]*\n?[\s\S]*?\n```/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length })))
    }
    for (const s of ['x```\n```y```\nz\n```', '```', '```\n', '```\n```\n```\n```']) {
      expect(fencedBlockRanges(s)).toEqual([...s.matchAll(/```[^\n]*\n?[\s\S]*?\n```/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length })))
    }
  })

  it('outer space and tagged blocks', () => {
    everyString(4, (s, same) => {
      const match = /^(\s*)([\s\S]*?)(\s*)$/u.exec(s)
      same(splitOuterSpace(s), { lead: match?.[1], body: match?.[2], trail: match?.[3] })
      const tagged = `<t>${s}</t><T> ${s} </T>`
      same(taggedBlocks(tagged, /<t>/gi, /<\/t>/gi), [...tagged.matchAll(/<t>\s*([\s\S]*?)\s*<\/t>/gi)].map((m) => m[1] ?? ''))
      same(taggedBlocks(s, /<t>/gi, /<\/t>/gi), [...s.matchAll(/<t>\s*([\s\S]*?)\s*<\/t>/gi)].map((m) => m[1] ?? ''))
    })
    expect(taggedBlocks('<t> a </t> x <T>\n b \n</t> <t>open', /<t>/gi, /<\/t>/gi)).toEqual(['a', 'b'])
  })

  it('stays fast on long adversarial inputs', () => {
    const work = () => {
    expect(restAfterSpace(`# ${' '.repeat(LONG)}\r${' '.repeat(LONG)}x\r`, 1)).toBeNull()
    expect(atxHeading(`# ${' '.repeat(LONG)}x\ry`)).toBeNull()
    expect(lineAfterMarker(`## ${' '.repeat(LONG)}x\ry`, '##')).toBeNull()
    expect(listItem(`- ${' '.repeat(LONG)}x\ry`)).toBeNull()
    expect(matchSlashCommand(`/model ${' '.repeat(LONG)}x\n${' '.repeat(LONG)}`, 'model')).toBeNull()
    expect(replaceLinkLabels('['.repeat(LONG))).toHaveLength(LONG)
    expect(removeAngleSpans('<'.repeat(LONG))).toHaveLength(LONG)
    expect(blankParenSpans('('.repeat(LONG))).toHaveLength(LONG)
    expect(firstToLastBrace('{'.repeat(LONG))).toBeNull()
    expect(fencedBlockRanges('```'.repeat(LONG))).toBeDefined()
    expect(isTableRule(`${' '.repeat(LONG)}x`)).toBe(false)
    expect(replaceAfterIdentifier('9'.repeat(LONG), '(', 'x')).toHaveLength(LONG)
    expect(splitOuterSpace(`${' '.repeat(LONG)}x${' '.repeat(LONG)}`).body).toBe('x')
    expect(taggedBlocks(`<t>${' '.repeat(LONG)}`, /<t>/gi, /<\/t>/gi)).toEqual([])
    }
    expect(fastestOf(3, work)).toBeLessThan(3000)
  })
})
