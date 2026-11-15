// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createSeenNoteBodies, noteBodyEditorRevision } from './noteBodyExternalRevision'

describe('noteBodyEditorRevision', () => {
  it('hands a body that changed on disk to the editor as a newer revision when the note has no draft', () => {
    const seen = createSeenNoteBodies()
    // Opened: the editor emitted the hydrated body at revision 4.
    expect(noteBodyEditorRevision({ baseBody: 'Shopping', bodyDraft: 'Shopping', hasBodyDraft: false, state: { revision: 4, markdown: 'Shopping' }, seen })).toBe(4)
    // The file changed externally and the panel reloaded it.
    const external = 'Shopping\n\n- [ ] milk'
    expect(noteBodyEditorRevision({ baseBody: external, bodyDraft: external, hasBodyDraft: false, state: { revision: 4, markdown: 'Shopping' }, seen })).toBe(5)
  })

  it('also hands over a changed body before the editor ever emitted (note opened, not typed in)', () => {
    const seen = createSeenNoteBodies()
    expect(noteBodyEditorRevision({ baseBody: 'Shopping', bodyDraft: 'Shopping', hasBodyDraft: false, state: undefined, seen })).toBe(0)
    expect(noteBodyEditorRevision({ baseBody: 'Shopping\n- [ ] milk', bodyDraft: 'Shopping\n- [ ] milk', hasBodyDraft: false, state: undefined, seen })).toBe(1)
  })

  it('never pushes a stale base over what the editor last emitted', () => {
    const seen = createSeenNoteBodies()
    noteBodyEditorRevision({ baseBody: 'v1', bodyDraft: 'v1', hasBodyDraft: false, state: { revision: 1, markdown: 'v1' }, seen })
    // The user typed; the draft holds it while the panel still shows base v1.
    noteBodyEditorRevision({ baseBody: 'v1', bodyDraft: 'v1 typed', hasBodyDraft: true, state: { revision: 2, markdown: 'v1 typed' }, seen })
    // Save cleared the draft before the panel reloaded the saved copy: base is still v1.
    expect(noteBodyEditorRevision({ baseBody: 'v1', bodyDraft: 'v1', hasBodyDraft: false, state: { revision: 2, markdown: 'v1 typed' }, seen })).toBe(0)
  })

  it('does not treat trailing-whitespace normalisation of a saved body as an external change', () => {
    const seen = createSeenNoteBodies()
    expect(noteBodyEditorRevision({ baseBody: 'line', bodyDraft: 'line', hasBodyDraft: false, state: { revision: 3, markdown: 'line\n' }, seen })).toBe(0)
  })

  it('leaves dirty drafts alone (the panel is flagged "changed on disk" instead)', () => {
    const seen = createSeenNoteBodies()
    expect(noteBodyEditorRevision({ baseBody: 'external', bodyDraft: 'mine', hasBodyDraft: true, state: { revision: 7, markdown: 'mine' }, seen })).toBe(7)
  })

  it('never pushes back a body the editor itself emitted earlier (own save read back late)', () => {
    const seen = createSeenNoteBodies()
    noteBodyEditorRevision({ baseBody: '', bodyDraft: '', hasBodyDraft: false, state: undefined, seen })
    noteBodyEditorRevision({ baseBody: '', bodyDraft: 'abc ', hasBodyDraft: true, state: { revision: 1, markdown: 'abc ' }, seen })
    noteBodyEditorRevision({ baseBody: '', bodyDraft: 'abc def', hasBodyDraft: true, state: { revision: 2, markdown: 'abc def' }, seen })
    // The save of revision 1 (trimmed on disk) is read back after the draft was cleared.
    expect(noteBodyEditorRevision({ baseBody: 'abc', bodyDraft: 'abc', hasBodyDraft: false, state: { revision: 2, markdown: 'abc def' }, seen })).toBe(0)
  })
})
