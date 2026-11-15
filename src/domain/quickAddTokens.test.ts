import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseQuickAdd, quickAddTokenKey, withoutResolvedMentions } from './quickAddTokens'
import { at } from '../test/at';

type Fixture = {
  text: string
  today: string
  ignore?: string[]
  note?: string
  expected: { title: string; dueDate?: string; urgent: boolean; mentions: string[]; projects: string[]; tags: string[] }
}

// The table the Swift capture parser reads too (docs/quick-add-design.md, unit 7).
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, '../../shared/poutine-rules/fixtures/quick-add-tokens.json'), 'utf8')) as Fixture[]

function localDay(key: string): Date {
  const monthSource = key.split('-').map(Number)
  const [, , day] = monthSource
  const year = at(monthSource, 0)
  const month = at(monthSource, 1)
  return new Date(year, month - 1, day)
}

describe('parseQuickAdd', () => {
  it.each(fixtures.map((fixture) => [fixture.note ? `${fixture.text} (${fixture.note})` : fixture.text, fixture] as const))('reads %s', (_name, fixture) => {
    const { tokens: _tokens, ...parsed } = parseQuickAdd(fixture.text, { today: localDay(fixture.today), ignore: fixture.ignore })
    expect(parsed).toEqual(fixture.expected)
  })

  it('gives each token its span, its text and the key that ignores it', () => {
    const today = localDay('2026-10-27')
    const { tokens } = parseQuickAdd('Call @Ava ^garden Friday ! #home', { today })
    expect(tokens.map((token) => [token.kind, token.text, token.value])).toEqual([
      ['person', '@Ava', 'Ava'],
      ['project', '^garden', 'garden'],
      ['date', 'Friday', '2026-10-30'],
      ['urgency', '!', 'true'],
      ['tag', '#home', 'home'],
    ])
    const date = at(tokens, 2)
    expect('Call @Ava ^garden Friday ! #home'.slice(date.start, date.end)).toBe(' Friday')
    expect(quickAddTokenKey(date)).toBe('date:friday')
  })

  it('takes the first date as the due date and cuts every date from the title', () => {
    expect(parseQuickAdd('Call Friday, not tomorrow', { today: localDay('2026-10-27') })).toMatchObject({ dueDate: '2026-10-30', title: 'Call not' })
  })
})

describe('parseQuickAdd cutTags', () => {
  it('cuts #tags from the title only for a record with a tags field', () => {
    expect(parseQuickAdd('Buy milk #Shop', { cutTags: true })).toMatchObject({ title: 'Buy milk', tags: ['shop'] })
    expect(parseQuickAdd('Buy milk #Shop')).toMatchObject({ title: 'Buy milk #Shop', tags: ['shop'] })
  })
})

describe('withoutResolvedMentions', () => {
  it('removes only @mentions that resolved', () => {
    expect(withoutResolvedMentions('Buy milk @Ava and @Bea', ['Ava'])).toBe('Buy milk and @Bea')
    expect(withoutResolvedMentions('email foo@bar.com', ['bar'])).toBe('email foo@bar.com')
  })
})
