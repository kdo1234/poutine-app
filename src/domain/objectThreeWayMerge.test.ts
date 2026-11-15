import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { compareTimestamps, kindMergePolicy, mergeObjectFields, mergeObjectRevisions, mergeText3, parseTimestampMillis } from './objectThreeWayMerge'
import type { TaskRecord } from './types'

describe('mergeText3', () => {
  it('merges edits to different lines', () => {
    expect(mergeText3('a\nb\nc', 'A\nb\nc', 'a\nb\nc\nd')).toEqual({ clean: true, text: 'A\nb\nc\nd' })
  })

  it('keeps the side that already contains the other side’s edit', () => {
    // The in-app copy picked up the external checklist, then the user typed below it.
    expect(mergeText3('Shopping', 'Shopping\n- [ ] milk\nand bread', 'Shopping\n- [ ] milk')).toEqual({ clean: true, text: 'Shopping\n- [ ] milk\nand bread' })
  })

  it('keeps an in-app copy that picked up an external append and then edited the line above it', () => {
    expect(mergeText3(
      'Shopping list S1',
      'TYPED Shopping list S1\n\n- [ ] milk\n- [ ] eggs',
      'Shopping list S1\n\n- [ ] milk\n- [ ] eggs',
    )).toEqual({ clean: true, text: 'TYPED Shopping list S1\n\n- [ ] milk\n- [ ] eggs' })
  })

  it('treats markdown bullet-marker re-serialisation (- vs *) as the same line when checking containment', () => {
    // The rich editor re-serialises "- [ ] milk" as "* [ ] milk" after adopting the external edit.
    expect(mergeText3(
      'Shopping list S1',
      'TYPED Shopping list S1\n\n* [ ] milk\n* [ ] eggs',
      'Shopping list S1\n\n- [ ] milk\n- [ ] eggs',
    )).toEqual({ clean: true, text: 'TYPED Shopping list S1\n\n* [ ] milk\n* [ ] eggs' })
  })

  it('merges non-overlapping edits even when the editor re-serialised every bullet', () => {
    expect(mergeText3(
      'Title\n- [ ] a\n- [ ] b',
      'Title edited\n* [ ] a\n* [ ] b',
      'Title\n- [ ] a\n- [ ] b\n- [ ] c',
    )).toEqual({ clean: true, text: 'Title edited\n- [ ] a\n- [ ] b\n- [ ] c' })
  })

  it('does not resurrect a line the other side deleted', () => {
    expect(mergeText3('a\nx\nb', 'a changed\nx\nb', 'a\nb')).toEqual({ clean: true, text: 'a changed\nb' })
  })

  it('reports different edits of the same line as a conflict', () => {
    expect(mergeText3('Plan: draft', 'Plan: in-app', 'Plan: external')).toEqual({ clean: false })
  })

  // Keystrokes typed inside the editor's commit debounce while an external
  // edit lands: adjacent or same-line edits that do not touch the same words
  // merge instead of going to the conflict inbox.
  it('merges typing on a line with an external line appended right after it', () => {
    expect(mergeText3('Plan\n\nfirst line', 'Plan\n\nfirst line typed', 'Plan\n\nfirst line\n- [ ] EXTERNAL'))
      .toEqual({ clean: true, text: 'Plan\n\nfirst line typed\n- [ ] EXTERNAL' })
  })

  it('keeps both sides when both append lines at the end', () => {
    expect(mergeText3('Notes', 'Notes\nlocal typed', 'Notes\n- [ ] external'))
      .toEqual({ clean: true, text: 'Notes\n- [ ] external\nlocal typed' })
  })

  it('merges edits to different words of the same line', () => {
    expect(mergeText3('Buy milk and eggs', 'Buy oat milk and eggs', 'Buy milk and eggs today'))
      .toEqual({ clean: true, text: 'Buy oat milk and eggs today' })
  })

  it('still reports a conflict when both sides change the same words', () => {
    expect(mergeText3('Meet at 3pm with Sam', 'Meet at 4pm with Sam', 'Meet at 5pm with Sam')).toEqual({ clean: false })
    expect(mergeText3('Title', 'Title typed', 'Title external')).toEqual({ clean: false })
  })
})

describe('mergeObjectRevisions', () => {
  const base: TaskRecord = recordWithDefaults('task', {
    id: 'task_abcd1234',
    name: 'Ship',
    status: 'open',
    assignees: ['person_a'],
    urgent: false,
    createdAt: '2026-05-09T00:00:00.000Z',
    updatedAt: '2026-05-09T00:00:00.000Z',
  })

  it('merges independent field edits and id-list additions from both sides', () => {
    const result = mergeObjectRevisions('task',
      base,
      { ...base, status: 'done', assignees: ['person_a', 'person_b'], updatedAt: '2026-05-10T00:00:00.000Z' },
      { ...base, urgent: true, assignees: ['person_a', 'person_c'], updatedAt: '2026-05-11T00:00:00.000Z' })
    // Set merge (merge.yaml `set`): base items, then every addition in code-point order, so
    // both devices write the same list whichever side merges.
    expect(result).toEqual({ status: 'merged', object: expect.objectContaining({ status: 'done', urgent: true, assignees: ['person_a', 'person_b', 'person_c'], updatedAt: '2026-05-11T00:00:00.000Z' }) })
  })

  it('reports fields both sides changed differently', () => {
    expect(mergeObjectRevisions('task', base, { ...base, status: 'done' }, { ...base, status: 'new' })).toEqual({ status: 'conflict', fields: ['status'] })
  })

  // Property-test regression (vaultSaveBoundary.prop.test.ts, minimized): a due date
  // edited in the app while an external edit changed it too was merged token by token
  // ("2026-05-20" vs "2026-06-20" from base "2026-05-19") and the app's date was lost.
  it('treats a date both sides changed as one value: a conflict, never a token-level mix', () => {
    const dated = { ...base, dueDate: '2026-05-19' }
    expect(mergeObjectRevisions('task', dated, { ...dated, dueDate: '2026-05-20' }, { ...dated, dueDate: '2026-06-20' })).toEqual({ status: 'conflict', fields: ['dueDate'] })
    expect(mergeObjectRevisions('task', dated, { ...dated, dueDate: '2026-06-19' }, { ...dated, dueDate: '2026-05-20' })).toEqual({ status: 'conflict', fields: ['dueDate'] })
  })

  it('still merges a title both sides edited in different words', () => {
    const titled = { ...base, name: 'Ship the release' }
    expect(mergeObjectRevisions('task', titled, { ...titled, name: 'Ship the big release' }, { ...titled, name: 'Ship the release today' }))
      .toEqual({ status: 'merged', object: expect.objectContaining({ name: 'Ship the big release today' }) })
  })
})

// Mutation-testing gaps (npm run test:mutation -- --only merge): the line diff, the
// LCS size cap, the markdown line equivalence, the word tokens and the field rules.
describe('mergeText3 — diff and resolution rules', () => {
  const lines = (count: number, prefix = 'line') => Array.from({ length: count }, (_, index) => `${prefix} ${index}`)
  const splice = (source: readonly string[], start: number, remove: number, insert: readonly string[]) =>
    [...source.slice(0, start), ...insert, ...source.slice(start + remove)]

  it('returns the one changed side (or the shared change) without diffing', () => {
    expect(mergeText3('a', 'b', 'b')).toEqual({ clean: true, text: 'b' })
    expect(mergeText3('a', 'b', 'a')).toEqual({ clean: true, text: 'b' })
    expect(mergeText3('a', 'a', 'c')).toEqual({ clean: true, text: 'c' })
  })

  it('merges every pair of edits to separate regions of a document, whichever side edits first', () => {
    // Deterministic table of cases: unique lines, so each side's diff is unambiguous.
    let seed = 7
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % limit
    }
    for (let run = 0; run < 300; run += 1) {
      const base = lines(6 + random(20))
      const firstStart = random(base.length - 4)
      const firstRemove = random(3)
      const secondStart = firstStart + firstRemove + 1 + random(base.length - firstStart - firstRemove - 1)
      const secondRemove = Math.min(random(3), base.length - secondStart)
      const firstInsert = lines(random(3), `first ${run}`)
      const secondInsert = lines(secondRemove === 0 ? 1 + random(2) : random(3), `second ${run}`)
      if (firstRemove === 0 && firstInsert.length === 0) firstInsert.push(`first ${run} only`)
      const first = splice(base, firstStart, firstRemove, firstInsert)
      const second = splice(base, secondStart, secondRemove, secondInsert)
      const expected = splice(splice(base, secondStart, secondRemove, secondInsert), firstStart, firstRemove, firstInsert).join('\n')
      const label = `run ${run}: ${firstStart}/${firstRemove}+${firstInsert.length} and ${secondStart}/${secondRemove}+${secondInsert.length} of ${base.length}`
      expect(mergeText3(base.join('\n'), first.join('\n'), second.join('\n')), label).toEqual({ clean: true, text: expected })
      expect(mergeText3(base.join('\n'), second.join('\n'), first.join('\n')), label).toEqual({ clean: true, text: expected })
    }
  })

  it('merges edits at the two ends of a long note (the common prefix and suffix never reach the LCS table)', () => {
    const base = lines(3000)
    const local = splice(base, 0, 1, ['edited first line'])
    const remote = splice(base, 2999, 1, ['edited last line'])
    expect(mergeText3(base.join('\n'), local.join('\n'), remote.join('\n'))).toEqual({
      clean: true,
      text: ['edited first line', ...base.slice(1, 2999), 'edited last line'].join('\n'),
    })
  })

  it('diffs a rewritten region up to the LCS cap (4M cells) and reports a larger one as a conflict', () => {
    const tail = ['', 'tail']
    const atCap = [...lines(2000), ...tail]
    const atCapLocal = [...lines(2000, 'rewritten'), ...tail]
    const appended = [...atCap, 'appended']
    expect(mergeText3(atCap.join('\n'), atCapLocal.join('\n'), appended.join('\n')))
      .toEqual({ clean: true, text: [...atCapLocal, 'appended'].join('\n') })

    const overCap = [...lines(2001), ...tail]
    const overCapLocal = [...lines(2001, 'rewritten'), ...tail]
    expect(mergeText3(overCap.join('\n'), overCapLocal.join('\n'), [...overCap, 'appended'].join('\n'))).toEqual({ clean: false })
    // Over the cap on the side that did not change it at all: the other side's text as is.
    expect(mergeText3(overCap.join('\n'), overCap.join('\n'), overCapLocal.join('\n'))).toEqual({ clean: true, text: overCapLocal.join('\n') })
    expect(mergeText3(overCap.join('\n'), overCapLocal.join('\n'), overCap.join('\n'))).toEqual({ clean: true, text: overCapLocal.join('\n') })
    // Both sides made the same large rewrite.
    expect(mergeText3(overCap.join('\n'), overCapLocal.join('\n'), overCapLocal.join('\n'))).toEqual({ clean: true, text: overCapLocal.join('\n') })
  })

  // DoS bounds (the Swift sync resolver runs this engine too): a value over 1 MiB is not
  // diffed, and one merge fills at most 16M LCS cells over all its regions.
  it('reports a value over the size cap as a conflict, even for edits that would merge', () => {
    const big = 'lorem '.repeat(180_000)
    expect(mergeText3(`first\n${big}\nlast`, `first, edited\n${big}\nlast`, `first\n${big}\nlast, edited`)).toEqual({ clean: false, reason: 'text-too-large' })
    // The field merge carries the reason to the conflict record (L2013); a plain both-changed conflict has none.
    const fieldMerge = mergeObjectFields(kindMergePolicy('note'), { body: `first\n${big}\nlast`, title: 'a' }, { body: `first, edited\n${big}\nlast`, title: 'b' }, { body: `first\n${big}\nlast, edited`, title: 'c' })
    expect(fieldMerge.conflicts).toEqual(['body', 'title'])
    expect(fieldMerge.reasons).toEqual({ body: 'text-too-large' })
    // Only one side changed it: no merge is needed, the change is kept.
    expect(mergeText3(`first\n${big}`, `first, edited\n${big}`, `first\n${big}`)).toEqual({ clean: true, text: `first, edited\n${big}` })
  })

  it('reports a merge whose regions together exceed the LCS budget as a conflict', () => {
    // Each line: both sides edited different words at both ends, so the word diff covers the
    // whole line (~1,900 tokens, ~3.6M cells per side: under the per-region cap).
    const words = Array.from({ length: 950 }, (_, index) => `w${index}`)
    const line = (edit: (list: string[]) => void) => {
      const copy = [...words]
      edit(copy)
      return copy.join(' ')
    }
    const base = line(() => undefined)
    const local = line((list) => { list[0] = 'L0'; list[949] = 'L949' })
    const remote = line((list) => { list[1] = 'R1'; list[948] = 'R948' })
    const merged = line((list) => { list[0] = 'L0'; list[1] = 'R1'; list[948] = 'R948'; list[949] = 'L949' })
    const text = (lineText: string, count: number) => Array.from({ length: count }, () => lineText).join('\nsep\n')
    expect(mergeText3(text(base, 2), text(local, 2), text(remote, 2))).toEqual({ clean: true, text: text(merged, 2) })
    expect(mergeText3(text(base, 3), text(local, 3), text(remote, 3))).toEqual({ clean: false })
  })

  it('applies a deletion and an insertion next to it in document order', () => {
    expect(mergeText3('- a\na', '- a', '- a\n- a\na')).toEqual({ clean: true, text: '- a\n- a' })
  })

  it('keeps a deletion of one of two identical lines', () => {
    expect(mergeText3('y\ny\nz', 'y\nz', 'y\ny\nz changed')).toEqual({ clean: true, text: 'y\nz changed' })
    expect(mergeText3('head\nx\nx', 'head\nx', 'head changed\nx\nx')).toEqual({ clean: true, text: 'head changed\nx' })
  })

  it('does not count a bullet-marker or trailing-space re-serialisation as an edit', () => {
    expect(mergeText3('T\n- a\n- b', 'T\n* a\n* b', 'T2\n- a\n- b')).toEqual({ clean: true, text: 'T2\n- a\n- b' })
    expect(mergeText3('T\n  - a\n  - b', 'T\n  * a\n  * b', 'T\n  - a\n  - b changed')).toEqual({ clean: true, text: 'T\n  - a\n  - b changed' })
    expect(mergeText3('head\nitem', 'head\nitem  ', 'head\nitem changed')).toEqual({ clean: true, text: 'head\nitem changed' })
  })

  it('still counts a real edit that only looks like a marker or spacing change', () => {
    // A dash inside a line, a new list marker, a space inside a word: all real edits.
    expect(mergeText3('x - y\nend', 'x * y\nend', 'x - y\nend changed')).toEqual({ clean: true, text: 'x * y\nend changed' })
    expect(mergeText3('milk\nend', '- milk\nend', 'milk\nend changed')).toEqual({ clean: true, text: '- milk\nend changed' })
    expect(mergeText3('ab\nend', 'a b\nend', 'ab\nend changed')).toEqual({ clean: true, text: 'a b\nend changed' })
    expect(mergeText3('-a\nend', '*a\nend', '-a\nend changed')).toEqual({ clean: true, text: '*a\nend changed' })
  })

  it('keeps one form, whichever side is local, when both sides added the same line in different bullet styles', () => {
    expect(mergeText3('T\nx', 'T\n* [ ] milk\nx', 'T\n- [ ] milk\nx')).toEqual({ clean: true, text: 'T\n* [ ] milk\nx' })
    expect(mergeText3('T\nx', 'T\n- [ ] milk\nx', 'T\n* [ ] milk\nx')).toEqual({ clean: true, text: 'T\n* [ ] milk\nx' })
  })

  // Both blocks are kept in code-point order of their text (not "remote first"), so two
  // devices merging the same pair write the same text (merge.yaml `text`).
  it('keeps both insertions at the same point when their lines differ, even if their text joins up the same', () => {
    expect(mergeText3('T\nx', 'T\nab\nc\nx', 'T\na\nbc\nx')).toEqual({ clean: true, text: 'T\na\nbc\nab\nc\nx' })
    expect(mergeText3('T\nx', 'T\na\nb\nx', 'T\nab\nx')).toEqual({ clean: true, text: 'T\na\nb\nab\nx' })
    expect(mergeText3('T\nx', 'T\nab\nx', 'T\na\nb\nx')).toEqual({ clean: true, text: 'T\na\nb\nab\nx' })
  })

  it('keeps the external copy when it already contains the in-app edit', () => {
    expect(mergeText3('Shopping', 'Shopping\n- [ ] milk', 'Shopping\n- [ ] milk\nand bread')).toEqual({ clean: true, text: 'Shopping\n- [ ] milk\nand bread' })
  })

  it('keeps the side that deleted one of two identical lines and edited next to it', () => {
    expect(mergeText3('T\nb\nb', 'T\nb\nX', 'T\nb')).toEqual({ clean: true, text: 'T\nb\nX' })
  })

  it('does not take a side whose added lines are only out of order', () => {
    expect(mergeText3('A\nz', 'A\ny\nx\nw\nz', 'A\nx\ny\nz')).toEqual({ clean: true, text: 'A\nx\ny\ny\nx\nw\nz' })
  })

  it('applies an insertion and a replacement that start at the same line, insertion first', () => {
    expect(mergeText3('a\nb\nc', 'a\nNEW\nb\nc', 'a\nB\nc')).toEqual({ clean: true, text: 'a\nNEW\nB\nc' })
    expect(mergeText3('a\nb\nc', 'a\nB\nc', 'a\nNEW\nb\nc')).toEqual({ clean: true, text: 'a\nNEW\nB\nc' })
  })

  it('keeps same-point insertions in one region while merging an edit elsewhere', () => {
    expect(mergeText3('Title\nbody', 'Title typed\nbody\nlocal line', 'Title\nbody\nexternal line'))
      .toEqual({ clean: true, text: 'Title typed\nbody\nexternal line\nlocal line' })
  })

  it('word-merges an overlapping region in the middle of a note using only that region', () => {
    expect(mergeText3('intro\nBuy milk and eggs\noutro', 'intro\nBuy oat milk and eggs\noutro', 'intro\nBuy milk and eggs today\noutro'))
      .toEqual({ clean: true, text: 'intro\nBuy oat milk and eggs today\noutro' })
    expect(mergeText3('one two\nthree four', 'ONE two\nTHREE four', 'one two\nthree FOUR'))
      .toEqual({ clean: true, text: 'ONE two\nTHREE FOUR' })
  })

  it('word-merges with punctuation and runs of spaces kept as they are', () => {
    expect(mergeText3('Plan: buy milk, eggs', 'Plan: buy oat milk, eggs', 'Plan: buy milk, eggs today'))
      .toEqual({ clean: true, text: 'Plan: buy oat milk, eggs today' })
    expect(mergeText3('a  b c', 'a  B c', 'a  b c d')).toEqual({ clean: true, text: 'a  B c d' })
    expect(mergeText3('a b c', 'a   b c', 'a b C')).toEqual({ clean: true, text: 'a   b C' })
  })

  it('treats a word as one token: two different edits of the same word conflict', () => {
    expect(mergeText3('Buy milk', 'Buy silk', 'Buy mild')).toEqual({ clean: false })
    expect(mergeText3('Hi, Sam', 'Hi! Sam', 'Hi? Sam')).toEqual({ clean: false })
  })

  it('keeps an in-app copy that already dropped the duplicate line the other side deleted', () => {
    // External edit deleted one of two identical lines; the in-app copy picked that up, then typed above it.
    expect(mergeText3('T\nb\nb\nE', 'T\nX\nb\nE', 'T\nb\nE')).toEqual({ clean: true, text: 'T\nX\nb\nE' })
  })

  it('aligns an inserted line with the lines after it, so an edit of those lines still merges', () => {
    expect(mergeText3('x\ny\nm', 'z\nx\ny\nn', 'X\ny\nm')).toEqual({ clean: true, text: 'z\nX\ny\nn' })
    expect(mergeText3('p\nx\ny', 'p\nx\nq\ny', 'P\nx\ny')).toEqual({ clean: true, text: 'P\nx\nq\ny' })
    expect(mergeText3('a\nb\nc\nd', 'a\nc\nd\nb', 'a\nb\nc\nD')).toEqual({ clean: true, text: 'a\nc\nD\nb' })
  })

  it('reports two different changes to the same run of spaces as a conflict', () => {
    expect(mergeText3('a  b', 'a   b', 'a b')).toEqual({ clean: false })
  })

  it('word-merges a line both sides changed the same way in one word and differently elsewhere', () => {
    expect(mergeText3('a b c d', 'a X c d!', 'a X c D')).toEqual({ clean: true, text: 'a X c D!' })
  })
})

describe('mergeObjectRevisions — field rules', () => {
  const base: TaskRecord = recordWithDefaults('task', {
    id: 'task_abcd1234',
    name: 'Ship',
    status: 'open',
    assignees: ['person_a', 'person_b'],
    urgent: false,
    createdAt: '2026-05-09T00:00:00.000Z',
    updatedAt: '2026-05-09T00:00:00.000Z',
  })

  it('keeps the later updatedAt, whichever side has it', () => {
    const result = mergeObjectRevisions('task', base,
      { ...base, status: 'done', updatedAt: '2026-05-12T00:00:00.000Z' },
      { ...base, urgent: true, updatedAt: '2026-05-11T00:00:00.000Z' })
    expect(result).toEqual({ status: 'merged', object: expect.objectContaining({ status: 'done', urgent: true, updatedAt: '2026-05-12T00:00:00.000Z' }) })
  })

  it('applies an in-app removal from an id list the other side added to', () => {
    const result = mergeObjectRevisions('task', base, { ...base, assignees: ['person_a'] }, { ...base, assignees: ['person_a', 'person_b', 'person_c'] })
    expect(result).toEqual({ status: 'merged', object: expect.objectContaining({ assignees: ['person_a', 'person_c'] }) })
  })

  it('adds an id both sides added only once', () => {
    const result = mergeObjectRevisions('task', base, { ...base, assignees: ['person_a', 'person_b', 'person_x'] }, { ...base, assignees: ['person_a', 'person_b', 'person_x', 'person_y'] })
    expect(result).toEqual({ status: 'merged', object: expect.objectContaining({ assignees: ['person_a', 'person_b', 'person_x', 'person_y'] }) })
  })

  it('unions an id list the base did not have yet', () => {
    const result = mergeObjectRevisions('task', base, { ...base, assigneeTeams: ['team_local'] }, { ...base, assigneeTeams: ['team_remote'] })
    expect(result).toEqual({ status: 'merged', object: expect.objectContaining({ assigneeTeams: ['team_local', 'team_remote'] }) })
  })

  it('merges an array of tables row by row and conflicts on a row both sides changed differently', () => {
    const transcript = { id: 'transcript_abcd1234', name: 'Sync', transcript: 'hello', participants: [], createdAt: base.createdAt, updatedAt: base.updatedAt }
    const suggestion = (title: string, urgent = false) => ({ title, assignees: [], urgent })
    const merged = mergeObjectRevisions('transcript',
      transcript as never,
      { ...transcript, taskSuggestions: [suggestion('Local')] } as never,
      { ...transcript, taskSuggestions: [suggestion('Remote')] } as never)
    expect(merged).toEqual({ status: 'merged', object: expect.objectContaining({ taskSuggestions: [suggestion('Local'), suggestion('Remote')] }) })
    const withOne = { ...transcript, taskSuggestions: [suggestion('Shared')] }
    const insideRow = mergeObjectRevisions('transcript',
      withOne as never,
      { ...withOne, taskSuggestions: [{ ...suggestion('Shared', true), assignees: ['person_robin'] }] } as never,
      { ...withOne, taskSuggestions: [{ ...suggestion('Shared'), assignees: ['person_sam'], dueDate: '2026-10-02' }, suggestion('Other')] } as never)
    expect(insideRow).toEqual({ status: 'merged', object: expect.objectContaining({
      taskSuggestions: [{ title: 'Shared', assignees: ['person_robin', 'person_sam'], urgent: true, dueDate: '2026-10-02' }, suggestion('Other')],
    }) })
    const same = mergeObjectRevisions('transcript',
      withOne as never,
      { ...withOne, taskSuggestions: [{ ...suggestion('Shared'), dueDate: '2026-10-02' }] } as never,
      { ...withOne, taskSuggestions: [{ ...suggestion('Shared'), dueDate: '2026-10-03' }] } as never)
    expect(same).toEqual({ status: 'conflict', fields: ['taskSuggestions'] })
  })

  it('merges free text line by line, also into a field the base did not have', () => {
    const quoted = { ...base, sourceQuoteText: 'first\nsecond' }
    expect(mergeObjectRevisions('task', quoted, { ...quoted, sourceQuoteText: 'first edited\nsecond' }, { ...quoted, sourceQuoteText: 'first\nsecond edited' }))
      .toEqual({ status: 'merged', object: expect.objectContaining({ sourceQuoteText: 'first edited\nsecond edited' }) })
    expect(mergeObjectRevisions('task', base, { ...base, sourceQuoteText: 'typed\nmore' }, { ...base, sourceQuoteText: 'typed' }))
      .toEqual({ status: 'merged', object: expect.objectContaining({ sourceQuoteText: 'typed\nmore' }) })
  })

  it('reports a text field one side cleared and the other edited as a conflict', () => {
    const withMessage = { ...base, sourceChatMessageId: 'message one' }
    const { sourceChatMessageId: _cleared, ...cleared } = withMessage
    expect(mergeObjectRevisions('task', withMessage, cleared, { ...withMessage, sourceChatMessageId: 'message two' }))
      .toEqual({ status: 'conflict', fields: ['sourceChatMessageId'] })
    expect(mergeObjectRevisions('task', withMessage, { ...withMessage, sourceChatMessageId: 'message two' }, cleared))
      .toEqual({ status: 'conflict', fields: ['sourceChatMessageId'] })
  })

  it('reports an id list one side removed entirely and the other edited as a conflict', () => {
    const withTeams = { ...base, assigneeTeams: ['team_one'] }
    const { assigneeTeams: _cleared, ...cleared } = withTeams
    expect(mergeObjectRevisions('task', withTeams, cleared, { ...withTeams, assigneeTeams: ['team_one', 'team_two'] }))
      .toEqual({ status: 'conflict', fields: ['assigneeTeams'] })
  })

  it('merges text into a field the base did not have as if it had been empty', () => {
    expect(mergeObjectRevisions('task', base, { ...base, sourceQuoteText: 'above\n' }, { ...base, sourceQuoteText: '\nbelow' }))
      .toEqual({ status: 'merged', object: expect.objectContaining({ sourceQuoteText: 'above\n\nbelow' }) })
  })

  it('leaves a field out of the merged object when neither side has it', () => {
    const result = mergeObjectRevisions('task', base, { ...base, status: 'done' }, { ...base, urgent: true })
    expect(result.status).toBe('merged')
    if (result.status === 'merged') {
      expect(Object.keys(result.object)).not.toContain('dueDate')
      expect(Object.keys(result.object)).not.toContain('projectId')
    }
  })

  it('takes the in-app value for a clashing field when asked to prefer it', () => {
    expect(mergeObjectRevisions('task', base, { ...base, status: 'done' }, { ...base, status: 'new', urgent: true }, { preferLocalOnConflict: true }))
      .toEqual({ status: 'merged', object: expect.objectContaining({ status: 'done', urgent: true }) })
  })
})

// The shared merge policy (shared/poutine-rules/rules/merge.yaml); the vectors in
// shared/contracts/merge/cases.json cover each strategy in TS and through the Swift bridge.
describe('mergeText3 — symmetry', () => {
  it('gives the same text whichever side is local (two devices write the same bytes)', () => {
    let seed = 11
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % limit
    }
    // 'a  ' and 'c ': whitespace-only line edits, kept on either side (a trailing-space hard break).
    const words = ['a', 'b', 'c', '- [ ] d', '* [ ] d', '', 'e f', 'e g', 'a  ', 'c ']
    const text = () => Array.from({ length: random(5) }, () => words[random(words.length)]).join('\n')
    // Regressions: a region one side emptied ([]) and the other blanked (['']) join the same.
    expect(mergeText3('c\n- [ ] d\na', 'e f\ne g\n* [ ] d\n', '- [ ] d')).toEqual({ clean: true, text: 'e f\ne g\n- [ ] d' })
    expect(mergeText3('c\n- [ ] d\na', '- [ ] d', 'e f\ne g\n* [ ] d\n')).toEqual({ clean: true, text: 'e f\ne g\n- [ ] d' })
    for (let run = 0; run < 5000; run += 1) {
      const base = text()
      const local = text()
      const remote = text()
      expect(mergeText3(base, local, remote), `${JSON.stringify(base)} ${JSON.stringify(local)} ${JSON.stringify(remote)}`).toEqual(mergeText3(base, remote, local))
    }
  })
})

describe('mergeObjectRevisions — shared policy', () => {
  const base: TaskRecord = recordWithDefaults('task', {
    id: 'task_abcd1234', name: 'Ship', status: 'open', assignees: [], urgent: false,
    createdAt: '2026-05-09T00:00:00.000Z', updatedAt: '2026-05-09T00:00:00.000Z',
  })

  it('keeps the earliest createdAt instead of reporting a conflict', () => {
    expect(mergeObjectRevisions('task', base, { ...base, createdAt: '2026-05-08T00:00:00Z' }, { ...base, createdAt: '2026-05-07T00:00:00.000Z' }))
      .toEqual({ status: 'merged', object: expect.objectContaining({ createdAt: '2026-05-07T00:00:00.000Z' }) })
  })

  it('compares updatedAt as instants, not as text', () => {
    expect(mergeObjectRevisions('task', base, { ...base, updatedAt: '2026-05-10T00:00:01Z' }, { ...base, updatedAt: '2026-05-10T00:00:00.999Z' }))
      .toEqual({ status: 'merged', object: expect.objectContaining({ updatedAt: '2026-05-10T00:00:01.000Z' }) })
  })

  it('reports a machine string (an id kept as text) both sides changed as a conflict, never splicing it', () => {
    const withMessage = { ...base, sourceChatMessageId: 'message one' }
    expect(mergeObjectRevisions('task', withMessage, { ...withMessage, sourceChatMessageId: 'message one two' }, { ...withMessage, sourceChatMessageId: 'zero message one' }))
      .toEqual({ status: 'conflict', fields: ['sourceChatMessageId'] })
  })

  it('merges a fields map with keys the schema does not declare, keeping them', () => {
    const fields = { format: 'poutine.task.v1', id: 'task_x', status: 'open', color: 'red' }
    expect(mergeObjectFields(kindMergePolicy('task'), fields, { ...fields, status: 'done' }, { ...fields, color: 'blue', estimate: 3 }))
      .toEqual({ merged: { ...fields, status: 'done', color: 'blue', estimate: 3 }, conflicts: [] })
  })

  it('takes a change between a TOML date and a quoted string of the same text, in each direction and either merge order', () => {
    const date = new Date('2026-10-05T10:00:00.000Z')
    const text = '2026-10-05T10:00:00.000Z'
    const fields = { format: 'poutine.task.v1', id: 'task_x', status: 'open' }
    for (const [base, changed] of [[date, text], [text, date]] as const) {
      const before = { ...fields, color: base }
      const after = { ...fields, color: changed }
      expect(mergeObjectFields(kindMergePolicy('task'), before, after, before)).toEqual({ merged: after, conflicts: [] })
      expect(mergeObjectFields(kindMergePolicy('task'), before, before, after)).toEqual({ merged: after, conflicts: [] })
    }
  })

  it('breaks a same-instant clock tie between a TOML date and a quoted string alike on both devices', () => {
    const fields = { format: 'poutine.person.v1', id: 'person_x', name: 'Sam' }
    const base = { ...fields, external: { fetchedAt: '2026-10-01T09:00:00.000Z' } }
    const bare = { ...fields, external: { fetchedAt: new Date('2026-10-03T00:00:00.000Z') } }
    const quoted = { ...fields, external: { fetchedAt: '2026-10-03T00:00:00.000Z' } }
    const policy = kindMergePolicy('person')
    const oneWay = mergeObjectFields(policy, base, bare, quoted)
    expect(oneWay.conflicts).toEqual([])
    expect(oneWay.merged.external).toEqual(bare.external)
    expect(mergeObjectFields(policy, base, quoted, bare)).toEqual(oneWay)
  })

  it('parses only real RFC 3339 times and dates, and orders them by instant', () => {
    expect(parseTimestampMillis('2026-10-01T09:00:00Z')).toBe(Date.parse('2026-10-01T09:00:00Z'))
    expect(parseTimestampMillis('2026-10-01T11:00:00.5+02:00')).toBe(Date.parse('2026-10-01T09:00:00.500Z'))
    expect(parseTimestampMillis('2026-10-01')).toBe(Date.parse('2026-10-01T00:00:00Z'))
    for (const invalid of ['2026-06-31', '2026-02-29T00:00:00Z', '2026-10-01T24:00:00Z', '2026-10-01 09:00:00Z', 'soon', '']) {
      expect(parseTimestampMillis(invalid), invalid).toBeNull()
    }
    expect(parseTimestampMillis('2024-02-29T00:00:00Z')).toBe(Date.parse('2024-02-29T00:00:00Z'))
    expect(parseTimestampMillis('2000-02-29T00:00:00Z')).toBe(Date.parse('2000-02-29T00:00:00Z'))
    expect(parseTimestampMillis('2026-10-01T07:00:00-02:00')).toBe(Date.parse('2026-10-01T09:00:00Z'))
    expect(parseTimestampMillis('2026-10-01T10:30:00+01:30')).toBe(Date.parse('2026-10-01T09:00:00Z'))
    expect(parseTimestampMillis('2026-10-01T00:00:00+23:00')).toBe(Date.parse('2026-09-30T01:00:00Z'))
    expect(parseTimestampMillis('2026-10-01T00:59:00+00:59')).toBe(Date.parse('2026-10-01T00:00:00Z'))
    expect(parseTimestampMillis('2026-10-01T23:59:59Z')).toBe(Date.parse('2026-10-01T23:59:59Z'))
    expect(parseTimestampMillis('2026-10-01T09:00:00.123456Z')).toBe(Date.parse('2026-10-01T09:00:00.123Z'))
    expect(parseTimestampMillis('2026-01-01')).toBe(Date.parse('2026-01-01T00:00:00Z'))
    expect(parseTimestampMillis('2026-12-31')).toBe(Date.parse('2026-12-31T00:00:00Z'))
    for (const invalid of ['1900-02-29', '2100-02-29', '2026-00-01', '2026-13-01', '2026-01-00', '2026-10-01T00:00:00+24:00', '2026-10-01T00:00:00+00:60', '2026-10-01T00:60:00Z', '2026-10-01T00:00:60Z']) {
      expect(parseTimestampMillis(invalid), invalid).toBeNull()
    }
    expect(compareTimestamps('2026-10-01T09:00:01Z', '2026-10-01T09:00:00.999Z')).toBe(1)
    expect(compareTimestamps('soon', '2026-10-01')).toBe(-1)
    expect(compareTimestamps('2026-10-01T09:00:00Z', '2026-10-01T09:00:00.000Z')).toBe(1)
  })
})

describe('mergeObjectFields — values the field rules must tell apart', () => {
  it('keeps a dotted key and a backslash key as one field, including under a table', () => {
    const policy = kindMergePolicy('task')
    const base = { id: 'task_x', status: 'open' }
    const dotted = '127.0.0.1'
    const slashed = 'a\\b'
    const result = mergeObjectFields(policy, base, { ...base, [dotted]: 'local', [slashed]: 'slash', external: { [dotted]: 'in' } }, { ...base, status: 'done' })
    expect(result.conflicts).toEqual([])
    expect(result.merged[dotted]).toBe('local')
    expect(result.merged[slashed]).toBe('slash')
    expect(result.merged.external).toEqual({ [dotted]: 'in' })
    expect(result.merged.status).toBe('done')
    expect(Object.keys(result.merged)).not.toContain('127')
  })

  it('unions review-log entries and treats a missing, empty or broken side as the rule says', () => {
    const policy = kindMergePolicy('card')
    const id = { id: 'card_x' }
    const good = JSON.stringify([{ at: '2026-10-01T00:00:00Z', grade: 'good' }])
    const again = JSON.stringify([{ at: '2026-10-01T00:00:00Z', grade: 'again' }])
    const baseLog = JSON.stringify([{ at: '2026-09-01T00:00:00Z', grade: 'good' }])
    const union = mergeObjectFields(policy, id, { ...id, reviewLog: good }, { ...id, reviewLog: again })
    expect(union.conflicts).toEqual([])
    expect(JSON.parse(String(union.merged.reviewLog))).toEqual([
      { at: '2026-10-01T00:00:00Z', grade: 'again' },
      { at: '2026-10-01T00:00:00Z', grade: 'good' },
    ])
    for (const empty of [undefined, null, '']) {
      const merged = mergeObjectFields(policy, { ...id, reviewLog: baseLog }, { ...id, reviewLog: empty }, { ...id, reviewLog: good })
      expect(merged.conflicts, JSON.stringify(empty)).toEqual([])
      expect(JSON.parse(String(merged.merged.reviewLog))).toEqual([{ at: '2026-10-01T00:00:00Z', grade: 'good' }])
    }
    expect(mergeObjectFields(policy, { ...id, reviewLog: baseLog }, { ...id, reviewLog: 'not-json' }, { ...id, reviewLog: good }).conflicts).toEqual(['reviewLog'])
    const order = mergeObjectFields(policy, id, { ...id, reviewLog: JSON.stringify([{ note: 'no-at' }]) }, { ...id, reviewLog: JSON.stringify([{ at: 'zzz', grade: 'good' }]) })
    expect(JSON.parse(String(order.merged.reviewLog))).toEqual([{ at: 'zzz', grade: 'good' }, { note: 'no-at' }])
  })

  it('drops a string set both sides removed, even when the other side only reorders it', () => {
    const policy = kindMergePolicy('card')
    const base = { id: 'card_x', tags: ['b', 'a'] }
    const removed = mergeObjectFields(policy, base, { id: 'card_x' }, { id: 'card_x', tags: ['a', 'b'] })
    expect(removed.conflicts).toEqual([])
    expect(removed.merged.tags).toBeUndefined()
    const bothGone = mergeObjectFields(policy, base, { id: 'card_x' }, { id: 'card_x' })
    expect(bothGone.conflicts).toEqual([])
    expect(bothGone.merged.tags).toBeUndefined()
  })

  it('conflicts when one side makes a key a value and the other a table, and keeps our value', () => {
    const policy = kindMergePolicy('task')
    const base = { id: 'task_x' }
    const result = mergeObjectFields(policy, base, { ...base, meta: 'plain' }, { ...base, meta: { b: 1 } })
    expect(result.merged.meta).toBe('plain')
    expect(result.conflicts).toEqual(expect.arrayContaining(['meta']))
    expect(result.merged).not.toHaveProperty('b')
  })

  it('marks a virtual-base conflict with the unresolved value instead of a conflict list', () => {
    const policy = kindMergePolicy('task')
    const base = { id: 'task_x', status: 'open' }
    const result = mergeObjectFields(policy, base, { ...base, status: 'done' }, { ...base, status: 'new' }, { unresolvedValue: null })
    expect(result.conflicts).toEqual([])
    expect(result.unresolved).toEqual(['status'])
    expect(result.merged.status).toBeNull()
    const shape = mergeObjectFields(policy, { id: 'task_x' }, { id: 'task_x', meta: 'plain' }, { id: 'task_x', meta: { b: 1 } }, { unresolvedValue: null })
    expect(shape.conflicts).toEqual([])
    expect(shape.unresolved).toEqual([])
    // The plain key holds the marker; the nested key is dropped, so the table cannot replace it.
    expect(shape.merged).toEqual({ id: 'task_x', meta: null })
  })

  it('breaks a same-instant clock tie by the canonical text of the other group fields', () => {
    const policy = {
      bodyField: null,
      fields: {},
      defaults: {},
      rows: {},
      clockGroups: [{ name: 'g', clock: 'at', members: ['at', 'flag', 'n', 'items'] }],
    }
    const at = '2026-10-01T00:00:00.000Z'
    const base = { at: '2026-09-01T00:00:00.000Z', flag: false, n: 1, items: ['a'] }
    const ours = { at, flag: false, n: 1, items: ['a'] }
    const byFlag = mergeObjectFields(policy, base, ours, { ...ours, flag: true })
    expect(byFlag.conflicts).toEqual([])
    expect(byFlag.merged.flag).toBe(true)
    expect(mergeObjectFields(policy, base, { ...ours, n: 10 }, { ...ours, n: 2 }).merged.n).toBe(2)
    expect(mergeObjectFields(policy, base, { ...ours, items: ['a'] }, { ...ours, items: ['c'] }).merged.items).toEqual(['c'])
  })

  it('merges paper rows by key when both sides move them, and conflicts on a repeated key', () => {
    const policy = kindMergePolicy('paper')
    const row = (rowId: string) => ({ rowId, title: rowId })
    const base = { id: 'paper_x', rows: [row('a'), row('b'), row('c')] }
    const moved = mergeObjectFields(policy, base, { ...base, rows: [row('c'), row('a'), row('b')] }, { ...base, rows: [row('b'), row('c'), row('a')] })
    expect(moved.conflicts).toEqual([])
    // Crossed moves of the same three rows: both devices write c, then b, then a.
    expect((moved.merged.rows as { rowId: string }[]).map((item) => item.rowId)).toEqual(['c', 'b', 'a'])
    const repeated = mergeObjectFields(policy, base, { ...base, rows: [row('a'), row('a')] }, { ...base, rows: [row('c'), row('b'), row('a')] })
    expect(repeated.conflicts).toEqual(['rows'])
  })

  describe('source pages (SYNC-1, SYNC-2)', () => {
    const policy = kindMergePolicy('source')
    const page = (id: string, patch: Record<string, unknown> = {}) => ({ id, width: 100, height: 200, ocrStatus: 'pending', ...patch })
    const base = { id: 'source_x', pages: [page('pg_aaaa'), page('pg_bbbb')] }
    // Both orders of the two sides give the same pages: every device converges.
    const merged = (ours: Record<string, unknown>, theirs: Record<string, unknown>) => {
      const one = mergeObjectFields(policy, base, ours, theirs)
      const other = mergeObjectFields(policy, base, theirs, ours)
      expect(one.conflicts).toEqual([])
      expect(other.merged.pages).toEqual(one.merged.pages)
      return one.merged.pages
    }

    it('keeps a page deleted on one side deleted when the other side read it', () => {
      const deleted = { ...base, pages: [page('pg_bbbb')] }
      const reread = { ...base, pages: [page('pg_aaaa', { ocrStatus: 'done', ocrEngine: 'apple-vision', ocrAt: '2026-11-12T10:00:00.000Z' }), page('pg_bbbb')] }
      expect(merged(deleted, reread)).toEqual([page('pg_bbbb')])
    })

    it('takes the OCR fields of the later ocrAt together when both sides wrote one page', () => {
      const earlier = { ...base, pages: [page('pg_aaaa', { ocrStatus: 'failed', ocrReason: 'Timed out.', ocrAt: '2026-11-12T10:00:00.000Z' }), page('pg_bbbb')] }
      const later = { ...base, pages: [page('pg_aaaa', { ocrStatus: 'done', ocrEngine: 'apple-vision', ocrAt: '2026-11-12T10:00:05.000Z' }), page('pg_bbbb')] }
      expect(merged(earlier, later)).toEqual(later.pages)
    })

    it('merges pages added on both sides and a reorder', () => {
      const added = { ...base, pages: [...base.pages, page('pg_cccc')] }
      const reordered = { ...base, pages: [page('pg_bbbb'), page('pg_aaaa'), page('pg_dddd')] }
      const pages = merged(added, reordered) as { id: string }[]
      expect(pages.map((entry) => entry.id).sort()).toEqual(['pg_aaaa', 'pg_bbbb', 'pg_cccc', 'pg_dddd'])
      expect(pages.findIndex((entry) => entry.id === 'pg_bbbb')).toBeLessThan(pages.findIndex((entry) => entry.id === 'pg_aaaa'))
    })
  })
})
