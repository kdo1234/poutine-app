import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { createTranscriptIdForTime, markdownExcerptAfterTitle, markdownPlainExcerpt, normalizedSlashReferenceValue, noteDisplayTitle, paperListTitle, taskReferenceLabel, transcriptDisplayName, transcriptListTitle, transcriptReferenceLabel, transcriptTabTitle, transcriptTitle } from './references'
import { formatLocalDate } from './dateDisplay'
import type { TaskRecord, TranscriptRecord } from './types'

describe('reference helpers', () => {
  it('uses New Note as the note display title when the body is empty', () => {
    expect(noteDisplayTitle('')).toBe('New Note')
    expect(noteDisplayTitle('   \n  ')).toBe('New Note')
    expect(noteDisplayTitle('First line\nSecond line')).toBe('First line')
    expect(noteDisplayTitle('# First line\nSecond line')).toBe('First line')
    expect(noteDisplayTitle('###   First line')).toBe('First line')
    expect(noteDisplayTitle('###')).toBe('New Note')
  })

  it('strips a first line\'s markdown from the note title', () => {
    expect(noteDisplayTitle('## Plan')).toBe('Plan')
    expect(noteDisplayTitle('[] buy milk')).toBe('buy milk')
    expect(noteDisplayTitle('[ ] buy milk')).toBe('buy milk')
    expect(noteDisplayTitle('[x] done')).toBe('done')
    expect(noteDisplayTitle('- [ ] todo')).toBe('todo')
    expect(noteDisplayTitle('* [X] Done it')).toBe('Done it')
    expect(noteDisplayTitle('1. first')).toBe('first')
    expect(noteDisplayTitle('> quoted')).toBe('quoted')
    expect(noteDisplayTitle('## **Bold** and `code` [link](https://a.b)')).toBe('Bold and code link')
    expect(noteDisplayTitle('[[Page|Alias]] notes')).toBe('Alias notes')
    expect(noteDisplayTitle('C# tips')).toBe('C# tips')
    expect(noteDisplayTitle('[link](x) after')).toBe('link after')
    expect(noteDisplayTitle('snake_case_name')).toBe('snake_case_name')
    expect(noteDisplayTitle('_em_ and __strong__')).toBe('em and strong')
    expect(noteDisplayTitle('- [ ]')).toBe('New Note')
  })

  it('normalizes object and chat slash reference prefixes', () => {
    expect(normalizedSlashReferenceValue('task', 'task:task_launch123')).toBe('task_launch123')
    expect(normalizedSlashReferenceValue('paper', 'Paper: daily page')).toBe('daily page')
    expect(normalizedSlashReferenceValue('chat', 'chat:thread-1')).toBe('thread-1')
    expect(normalizedSlashReferenceValue('task', 'task_launch123')).toBe('task_launch123')
    expect(normalizedSlashReferenceValue('task', 'poutine://object/task%3Atask_launch123')).toBe('task_launch123')
  })

  it('accepts task IDs even when tasks have readable titles', () => {
    const tasks = [recordWithDefaults('task', {
      id: 'task_launch123',
      name: 'Prepare launch checklist',
      createdAt: '2026-05-10T10:00:00.000Z',
      updatedAt: '2026-05-10T10:00:00.000Z',
      status: 'open',
      assignees: [],
      urgent: false,
    })] satisfies TaskRecord[]

    expect(taskReferenceLabel('task_launch123', tasks)).toBe('Prepare launch checklist')
  })

  it('creates second-stamped transcript ids with a random part, drawing again over a taken one (W5)', () => {
    const startedAt = new Date('2026-05-20T15:45:12')
    expect(createTranscriptIdForTime(startedAt, [])).toMatch(/^transcript_260520_154512_[a-z0-9]{4}$/)
    const asked: string[] = []
    const id = createTranscriptIdForTime(startedAt, (candidate) => asked.push(candidate) < 3)
    expect(asked).toHaveLength(3)
    expect(id).toBe(asked[2])
  })

  it('labels transcript picker options with datetime and truncated name instead of objectId', () => {
    const transcript = {
      id: 'transcript_260510_1200',
      name: 'Quarterly planning sync with a deliberately long transcript name',
      date: '2026-05-10',
      participants: [],
      transcript: '',
      taskSuggestions: [],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    } satisfies TranscriptRecord

    const label = transcriptReferenceLabel(transcript.id, [transcript])

    expect(label).toContain(formatLocalDate(transcript.date, 'compactWeekdayDate'))
    expect(label).toContain('Quarterly planning sync with a deliberately lon…')
    expect(label).not.toContain(transcript.id)
  })

  it('labels untitled transcripts as Untitled in transcript lists', () => {
    const transcript = {
      id: 'transcript_260510_1200',
      name: '',
      date: '2026-05-10',
      participants: [],
      transcript: '',
      taskSuggestions: [],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    } satisfies TranscriptRecord

    expect(transcriptListTitle(transcript)).toBe(`${formatLocalDate(transcript.date, 'compactWeekdayDate')} · Untitled`)
  })

  it('uses compact dates for untitled transcript fallback labels', () => {
    const transcript = {
      id: 'transcript_260510_1200',
      name: '',
      date: '2026-05-10',
      participants: [],
      transcript: '',
      taskSuggestions: [],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    } satisfies TranscriptRecord

    const compactDate = formatLocalDate(transcript.date, 'compactWeekdayDate')
    expect(transcriptDisplayName(transcript)).toBe(compactDate)
    expect(transcriptTabTitle(transcript)).toBe(compactDate)
    expect(transcriptReferenceLabel(transcript.id, [transcript])).toBe(compactDate)
  })

  it('never uses the transcript objectId as the title fallback', () => {
    const transcript = {
      id: 'transcript_260510_1200',
      name: '',
      date: '',
      participants: [],
      transcript: '',
      taskSuggestions: [],
      createdAt: '',
      updatedAt: '',
    } satisfies TranscriptRecord

    expect(transcriptTitle(transcript)).toBe('Untitled')
    expect(transcriptDisplayName(transcript)).toBe('Untitled')
    expect(transcriptTabTitle(transcript)).toBe('New transcript')
    expect(transcriptListTitle(transcript)).toBe('Untitled')
    expect(transcriptReferenceLabel(transcript.id, [transcript])).toBe('Untitled')
  })

  it('uses the same date and name shape for page list titles', () => {
    expect(paperListTitle({
      id: 'paper_abc123',
      date: '2026-05-31',
      name: 'Planning',
      projectId: '',
      taskId: '',
      participants: [],
      rows: [],
      createdAt: '2026-05-31T10:00:00.000Z',
      updatedAt: '2026-05-31T10:00:00.000Z',
    })).toBe(`${formatLocalDate('2026-05-31', 'compactWeekdayDate')} · Planning`)
  })
})

describe('markdownPlainExcerpt', () => {
  it.each([
    ['# Plan\nThe **first** lines', 'Plan The first lines'],
    ['- [ ] call [Mira](https://x.test) about [[Roadmap|the roadmap]]', 'call Mira about the roadmap'],
    ['Intro\n```poutine-view\nkind: task\nsort: dueDate\n```\nAfter', 'Intro After'],
    ['Start\n```poutine-view\nkind: task\nfilt', 'Start'],
    ['> quote with `code` and ![alt](a.png)', 'quote with code and alt'],
  ])('markdownPlainExcerpt turns %j into plain text (N13)', (markdown, plain) => {
    expect(markdownPlainExcerpt(markdown)).toBe(plain)
  })
})

describe('markdownExcerptAfterTitle', () => {
  it.each([
    ['# Launch\n\nDraft the **plan**', 'Draft the plan'],
    ['\n\nLaunch\nline two\nline three', 'line two line three'],
    ['Only a title', ''],
    ['   ', ''],
  ])('takes the title line off %j', (excerpt, expected) => {
    expect(markdownExcerptAfterTitle(excerpt)).toBe(expected)
  })
})
