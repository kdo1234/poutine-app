import { describe, expect, it } from 'vitest'
import { normalizeQuickEntryInput, planSmartQuickEntry, suggestedQuickEntryKind } from './quickEntryPlanning'

describe('quickEntryPlanning', () => {
  it('honors explicit requested kind', () => {
    expect(normalizeQuickEntryInput({
      text: 'Review launch plan',
      requestedKind: 'note',
      source: 'smart-add',
    })).toMatchObject({
      text: 'Review launch plan',
      suggestedKind: 'note',
      source: 'smart-add',
    })
  })

  it('classifies images as notes', () => {
    expect(suggestedQuickEntryKind({ text: 'Call Sam', imageDataUrl: 'data:image/png;base64,YWJj' })).toBe('note')
  })

  it('classifies multiple lines as one task, not a task list', () => {
    expect(normalizeQuickEntryInput({
      text: '- Call Sam\n- Ship draft',
      source: 'mac-clipboard',
    })).toMatchObject({
      text: '- Call Sam\n- Ship draft',
      suggestedKind: 'task',
      source: 'mac-clipboard',
    })
  })

  it('classifies imperative single lines as tasks for smart add', () => {
    expect(planSmartQuickEntry({
      text: 'Email Jamie tomorrow',
      source: 'smart-add',
    })).toMatchObject({
      suggestedKind: 'task',
      source: 'smart-add',
    })
  })

  it('classifies paragraph prose as notes', () => {
    expect(planSmartQuickEntry({
      text: 'The quarterly planning conversation had several open questions about positioning and launch order.',
      source: 'smart-add',
    }).suggestedKind).toBe('note')
  })

  it('uses url as normalized text when no text is supplied', () => {
    expect(normalizeQuickEntryInput({
      url: ' https://example.com/story ',
      source: 'share',
    })).toMatchObject({
      text: 'https://example.com/story',
      suggestedKind: 'note',
      source: 'share',
    })
  })

  it('keeps both the shared text and its URL, as a note', () => {
    expect(normalizeQuickEntryInput({
      text: 'Read this later',
      url: 'https://example.com/story',
      source: 'share',
    })).toMatchObject({
      text: 'Read this later\n\nhttps://example.com/story',
      suggestedKind: 'note',
    })
    // A text that already carries the URL is not given it twice.
    expect(normalizeQuickEntryInput({ text: 'See https://example.com/story', url: 'https://example.com/story', source: 'share' }).text)
      .toBe('See https://example.com/story')
  })

  it('keeps combined text that already contains its url as a note', () => {
    expect(normalizeQuickEntryInput({
      text: 'First shared thing\n\nhttps://example.com/one edited',
      url: 'https://example.com/one',
      source: 'share',
    })).toMatchObject({
      text: 'First shared thing\n\nhttps://example.com/one edited',
      suggestedKind: 'note',
    })
  })

  it('turns shared HTML into inert readable text when there is no text (SEC-2)', () => {
    const normalized = normalizeQuickEntryInput({
      html: '<article><h1>Launch notes</h1><p>First paragraph of the shared page.</p><script>alert(1)</script><img src="https://tracker.example/p.gif" onerror="alert(2)"></article>',
      source: 'share',
    })
    expect(normalized.text).toContain('Launch notes')
    expect(normalized.text).toContain('First paragraph of the shared page.')
    expect(normalized.text).not.toMatch(/<|alert|tracker\.example/u)
  })

  it('an HTML-only share is not empty', () => {
    expect(normalizeQuickEntryInput({ html: '<p>Only rich text</p>', source: 'share' }).text).toBe('Only rich text')
  })

  it('prefers the shared text over its HTML', () => {
    expect(normalizeQuickEntryInput({ text: 'Plain', html: '<p>Rich</p>', source: 'share' }).text).toBe('Plain')
  })

  it('preserves explicit project overrides without defaulting outside persistence', () => {
    expect(normalizeQuickEntryInput({
      text: 'Call Sam',
      projectId: ' project_alpha ',
      source: 'smart-add',
    }).projectId).toBe('project_alpha')
  })
})
