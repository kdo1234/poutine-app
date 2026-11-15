import { describe, expect, it } from 'vitest'
import { quickEntryTitleRange } from './inboxImport'
import { normalizedGitBackupEntryPath } from './gitBackupPaths'
import { quickAddLinkQueryAt } from './quickAddChips'
import { peopleMentionKeys } from './peopleContext'
import { normalizeEmail } from './personEmail'
import { stripTranscriptNoise } from './transcriptQuality'
import { separatorForLiveTranscriptAppend } from './transcriptText'
import { workspaceObjectFormatFromText } from './objectYaml'
import { commitFailureReason } from './vaultCommitHealth'
import { parseSlashCommand } from './commands'
import personContract from '../../shared/contracts/person/person-resolution.json' with { type: 'json' }
import { candidateFullName, foldPersonText, personDirectoryFromCandidates, resolvePersonReference, type PersonCandidate } from './personResolver'
import { parseQuickAdd } from './quickAddTokens'
import { portableNoteMarkdown } from './portableNoteMarkdown'
import { scanToml } from './tomlReader'
import { ocrMarkdownPlainText } from './ocrAgreement'
import { listItemParts } from './routineRunDiff'
import { projectInPhraseMatches } from './spokenQuickAdd'
import { textAfterLeadingBlank, trimmedTextAfterLeadingBlank } from './textSpans'
import { markdownPlainExcerpt } from './references'

function samples(alphabet: string[], count: number, maxLength: number): string[] {
  let seed = 0x9e3779b9
  const next = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 0x100000000
  }
  return Array.from({ length: count }, () => Array.from({ length: Math.floor(next() * maxLength) }, () => alphabet[Math.floor(next() * alphabet.length)]).join(''))
}

function linear(run: () => void) {
  const started = performance.now()
  run()
  expect(performance.now() - started).toBeLessThan(500)
}

describe('rewritten regexes keep their matches', () => {
  it('git backup entry paths', () => {
    const old = (raw: string) => raw.replace(/^(?:\.\/+)+/u, '').replace(/^\/+|\/+$/gu, '')
    for (const input of samples(['.', '/', 'a', './', '..'], 4000, 10)) expect(normalizedGitBackupEntryPath(input), input).toBe(old(input))
    linear(() => normalizedGitBackupEntryPath(`${'./'.repeat(100_000)}a`))
  })

  it('the quick-entry title range', () => {
    const old = (text: string) => {
      const match = /[^\r\n]*\S[^\r\n]*/u.exec(text)
      return match ? { start: match.index, text: match[0] } : { start: text.length, text: '' }
    }
    for (const input of samples([' ', '\n', '\r', '\t', 'a', ' '], 4000, 10)) expect(quickEntryTitleRange(input), JSON.stringify(input)).toEqual(old(input))
    linear(() => quickEntryTitleRange(' '.repeat(200_000)))
  })

  it('the [[ link query', () => {
    const old = (text: string, caret: number) => {
      const match = /\[\[([^\]\n]*)$/u.exec(text.slice(0, caret))
      return match && match.index !== undefined ? { start: match.index, end: caret, query: match[1] ?? '' } : null
    }
    for (const input of samples(['[', ']', '\n', 'a'], 4000, 10)) {
      for (const caret of [0, 3, input.length]) expect(quickAddLinkQueryAt(input, caret), JSON.stringify(input)).toEqual(old(input, caret))
    }
    linear(() => quickAddLinkQueryAt('[['.repeat(100_000), 200_000))
  })

  it('people mention emails and words', () => {
    const pattern = /[^\s<>()[\]{}"',;:]+@[^\s<>()[\]{}"',;:]+\.[^\s<>()[\]{}"',;:]+/gu
    const oldEmails = (text: string) => [...new Set((text.match(pattern) ?? []).map((candidate) => normalizeEmail(candidate)).filter(Boolean))]
    for (const input of samples(['a', '@', '.', ' ', ',', '<', '>', 'b.c', '\n'], 6000, 12)) {
      expect(peopleMentionKeys(input).emails, JSON.stringify(input)).toEqual(oldEmails(input))
    }
    linear(() => peopleMentionKeys('a'.repeat(200_000)))
    linear(() => peopleMentionKeys('a@'.repeat(100_000)))
  })

  it('email shape', () => {
    const old = (value: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(value)
    for (const input of samples(['a', '@', '.', ' ', '\t'], 6000, 9)) {
      const normalized = normalizeEmail(input)
      if (normalized) expect(old(normalized), input).toBe(true)
    }
    expect(normalizeEmail('Casey <casey@example.org> ')).toBe('casey@example.org')
    expect(normalizeEmail('a@b.')).toBe('')
    expect(normalizeEmail('a@.b')).toBe('')
    expect(normalizeEmail('a@b.c')).toBe('a@b.c')
    linear(() => normalizeEmail(`a@${'.'.repeat(200_000)}x y`))
    linear(() => normalizeEmail(`<${'<'.repeat(100_000)}`))
  })

  it('transcript cue prefixes and live separators', () => {
    const old = (line: string) => line.replace(/^\[[\d:. -]+-->\s*[\d:. -]+\]\s*/, '').trim()
    for (const input of samples(['[', ']', '0', '1', ':', '.', ' ', '-', '->', '-->', 'a', '\t'], 6000, 12)) {
      const expected = input.trim() ? old(input.trim()) : ''
      expect(stripTranscriptNoise(input), JSON.stringify(input)).toBe(expected)
    }
    const oldSeparator = (current: string) => (/\n\n\s*$/.test(current) ? '' : /\n\s*$/.test(current) ? '\n' : '\n\n')
    for (const input of samples(['a', ' ', '\n', '\t'], 4000, 10)) {
      if (input.trim()) expect(separatorForLiveTranscriptAppend(input, undefined, 0), JSON.stringify(input)).toBe(oldSeparator(input))
    }
    linear(() => separatorForLiveTranscriptAppend(`a${'\n '.repeat(100_000)}b`, undefined, 0))
    linear(() => stripTranscriptNoise(`[${'1'.repeat(200_000)}`))
  })

  it('the first format line and failure reasons', () => {
    for (const input of samples(['format', ' = ', '"toml"', '\n', ' ', 'x'], 4000, 8)) {
      const frontmatterFree = input.includes('+++') ? '' : input
      expect(workspaceObjectFormatFromText(frontmatterFree), JSON.stringify(frontmatterFree)).toBe(/^\s*format\s*=\s*"([^"]+)"/m.exec(frontmatterFree)?.[1])
    }
    expect(commitFailureReason('fatal: unable to write...')).toBe('unable to write')
    expect(commitFailureReason(new Error(''))).toBe('the commit failed')
    expect(parseSlashCommand('/task   do it').args).toBe('do it')
    expect(parseSlashCommand('/task').args).toBe('')
    linear(() => workspaceObjectFormatFromText(' '.repeat(200_000)))
    linear(() => commitFailureReason('.'.repeat(200_000) + 'x'))
  })
})

describe('private regex rewrites, compared with the old regex through the public function', () => {
  const directory = personDirectoryFromCandidates(personContract.people as PersonCandidate[])
  const me = (personContract.people as PersonCandidate[]).find((person) => person.id === personContract.currentUserId)
  const myName = me ? candidateFullName(me) : ''
  const known = ['person_alex_smith', 'person_zz9']

  it('person references: the (me) suffix and the labelled id', () => {
    const resolve = (text: string) => resolvePersonReference(text, { directory, currentUserId: personContract.currentUserId })
    const alphabet = [myName, 'Alex', ' ', '\t', '\n', '\r', ' ', '(me)', '(ME)', 'me', 'i', `(${personContract.currentUserId})`, `(${known[0]})`, `(${known[1]})`, '(person_', 'x', ')', 'A']
    const idPattern = /^person_[a-z0-9_]+$/u
    for (const text of samples(alphabet, 12000, 8)) {
      const trimmed = text.trim()
      if (!trimmed) continue
      const meSuffix = /\s+\(me\)$/iu.exec(trimmed)
      const labelled = /^.*\S\s+\((person_[a-z0-9_]+)\)$/u.exec(trimmed)?.[1] ?? (idPattern.test(trimmed) ? trimmed : '')
      const result = resolve(text)
      const name = JSON.stringify(text)
      if (meSuffix) {
        const label = trimmed.slice(0, meSuffix.index)
        const matches = me && foldPersonText(label) === foldPersonText(myName)
        if (matches) expect(result, name).toMatchObject({ status: 'resolved', id: personContract.currentUserId, via: 'me' })
        else expect(result, name).toEqual({ status: 'none' })
      } else if (trimmed.toLowerCase() === 'me' || trimmed.toLowerCase() === 'i') {
        expect(result, name).toMatchObject({ status: 'resolved', via: 'me' })
      } else if (labelled) {
        const byId = directory.byId(labelled)
        const survivor = byId ? labelled : directory.redirect(labelled)
        if (survivor) expect(result, name).toMatchObject({ status: 'resolved', id: survivor, via: byId ? 'id' : 'redirect' })
        else expect(result, name).toEqual({ status: 'none' })
      } else if (result.status === 'resolved') {
        expect(['me', 'id', 'redirect'], name).not.toContain(result.via)
      }
    }
    linear(() => resolve(`a${' '.repeat(200_000)}x`))
    linear(() => resolve(`a ${' '.repeat(200_000)}(person_x`))
  })

  it('quick add titles: the whitespace and punctuation tidy', () => {
    const old = (text: string) => text.replace(/[ \t]{2,}/gu, ' ').replace(/\s+([,.;])/gu, '$1').replace(/^[ \t,;]+|[ \t,;]+$/gu, '').trim()
    for (const text of samples([' ', '  ', '\t', '\n', '\r', ',', '.', ';', 'a', 'bc', ' '], 12000, 10)) {
      expect(parseQuickAdd(text, { readDueAndUrgency: false }).title, JSON.stringify(text)).toBe(old(text))
    }
    linear(() => parseQuickAdd(`a${' '.repeat(200_000)}b`, { readDueAndUrgency: false }))
    linear(() => parseQuickAdd(`a${' \n'.repeat(100_000)}b`, { readDueAndUrgency: false }))
  })

  it('share text: which fences close, as the old fence regex read them', () => {
    const fenceAt = (line: string) => {
      const match = /^( {0,3})(`{3,}|~{3,})(.*)$/u.exec(line.replace(/\r$/u, ''))
      return match ? { marker: match[2] ?? '', info: (match[3] ?? '').trim() } : null
    }
    const hasView = (lines: string[]) => {
      for (let index = 0; index < lines.length; index += 1) {
        const fence = fenceAt(lines[index] ?? '')
        if (!fence) continue
        const closeAt = lines.findIndex((line, cursor) => {
          const closing = cursor > index && fenceAt(line)
          return Boolean(closing && closing.info === '' && closing.marker[0] === fence.marker[0] && closing.marker.length >= fence.marker.length)
        })
        if (closeAt < 0) return false
        if (fence.info === 'poutine-view') return true
        index = closeAt
      }
      return false
    }
    const alphabet = ['```\n', '````\n', '~~~\n', '```poutine-view\n', '~~~poutine-view\n', '``` poutine-view \n', '```js\n', '    ```\n', '  ```\n', 'text\n', '\n', ' \n']
    for (const body of samples(alphabet, 12000, 7)) {
      expect(portableNoteMarkdown(body) !== body, JSON.stringify(body)).toBe(hasView(body.split('\n')))
    }
    linear(() => portableNoteMarkdown(`\`\`\`${'`'.repeat(100_000)} x\n`))
  })

  it('TOML headers: the brackets around a table name', () => {
    const headOf = (text: string) => scanToml(text).statements[0]?.head
    const alphabet = ['[', '[[', ']', ']]', 'a', 'b.c', '.', ' ', '\t']
    for (const text of samples(alphabet, 12000, 8)) {
      const oldInner = text.replace(/^\[+/u, '').replace(/\]+\s*$/u, '')
      if (!text.startsWith('[') || /[[\]]/u.test(oldInner) || oldInner.trim() === '') continue
      expect(headOf(`${text}\n`), JSON.stringify(text)).toBe((oldInner.trim().split('.')[0] ?? '').trim())
    }
    linear(() => scanToml(`[a${']'.repeat(100_000)}x\n`))
    linear(() => scanToml(`[a]${' '.repeat(100_000)}x\n`))
  })

  it('slash command names and the rest', () => {
    for (const input of samples(['/', 'task', '-', ' ', 'X', '\n', 'a'], 4000, 6)) {
      const trimmed = input.trim()
      if (!trimmed.startsWith('/')) continue
      const [, rawName = '', rest = ''] = trimmed.match(/^\/([a-z-]+)([\s\S]*)$/) ?? []
      const parsed = parseSlashCommand(input)
      expect(parsed.args, JSON.stringify(input)).toBe(rest.trimStart())
      if (parsed.name === 'unknown') expect(parsed.rawName, JSON.stringify(input)).toBe(rawName)
    }
    linear(() => parseSlashCommand(`/${'a'.repeat(200_000)}!`))
  })

  it('OCR table separator rows and cell pipes', () => {
    const separator = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/u
    const old = (markdown: string) => markdown
      .split(/\r?\n/u)
      .filter((line) => !separator.test(line))
      .map((line) => markdownPlainExcerpt(line.trim().replace(/^\|/u, '').replace(/\|$/u, '').replace(/\s*\|\s*/gu, ' ')))
      .join('\n')
      .replace(/\n{3,}/gu, '\n\n')
      .trim()
    for (const input of samples(['|', '---', '-', ':', ' ', '\t', 'a', '\n'], 6000, 8)) {
      expect(ocrMarkdownPlainText(input), JSON.stringify(input)).toBe(old(input))
    }
    linear(() => ocrMarkdownPlainText(`|${' '.repeat(200_000)}x`))
    linear(() => ocrMarkdownPlainText(`---${' '.repeat(100_000)}|${' '.repeat(100_000)}x`))
  })

  it('blank-led tails', () => {
    for (const input of samples([' ', '\t', '\r', '\u2028', 'a', 'b c', '\n'], 8000, 7)) {
      expect(textAfterLeadingBlank(input), JSON.stringify(input)).toBe(/^\s+(.+)$/.exec(input)?.[1] ?? null)
      expect(trimmedTextAfterLeadingBlank(input), JSON.stringify(input)).toBe(/^\s+(.+?)\s*$/.exec(input)?.[1] ?? null)
    }
    linear(() => trimmedTextAfterLeadingBlank(` a${' '.repeat(200_000)}\rb`))
  })

  it('routine list items', () => {
    const old = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.+?)\s*$/
    for (const line of samples(['-', '*', '12.', '3)', ' ', '\t', '[x]', '[ ]', '[X]', 'a', '\r', 'b c'], 10000, 7)) {
      const match = old.exec(line)
      expect(listItemParts(line), JSON.stringify(line)).toEqual(match ? [match[1], match[2]] : null)
    }
    linear(() => listItemParts(`- a${' '.repeat(200_000)}\rb`))
  })

  it('spoken "in the <name> project" phrases', () => {
    const old = /(?<![\p{L}])in\s+(?:the\s+)?([\p{L}\p{N}'\- ]+?)\s+project(?![\p{L}])/giu
    const alphabet = ['in', 'In', ' ', '  ', '\t', 'the', 'The', 'project', 'Projects', 'x', 'é', '𝐀', '-', "'", '2', ',', 'ain']
    for (const text of samples(alphabet, 10000, 9)) {
      expect(projectInPhraseMatches(text), JSON.stringify(text)).toEqual([...text.matchAll(old)].map((match) => ({ index: match.index, length: match[0].length, name: match[1] })))
    }
    linear(() => projectInPhraseMatches(`in ${'a '.repeat(20_000)}x`))
    linear(() => projectInPhraseMatches(`in the${' '.repeat(20_000)}x`))
  })
})
