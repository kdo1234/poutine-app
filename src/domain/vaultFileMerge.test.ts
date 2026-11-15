import { describe, expect, it } from 'vitest'
import { mergeTomlFieldMaps, mergeVaultFile, readVaultObjectFields, unknownVirtualBaseValue } from './vaultFileMerge'

const task = (fields: Record<string, string>) => `${Object.entries({
  format: '"poutine.task.v1"',
  id: '"task_m1"',
  name: '"Plan the trip"',
  status: '"open"',
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-10-01T09:00:00.000Z',
  ...fields,
}).filter(([, value]) => value !== '').map(([key, value]) => `${key} = ${value}`).join('\n')}\n`

const note = (frontmatter: Record<string, string>, body: string) => `+++\n${Object.entries({
  format: '"poutine.note.v1"',
  id: '"note_m1"',
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-10-01T09:00:00.000Z',
  ...frontmatter,
}).map(([key, value]) => `${key} = ${value}`).join('\n')}\n+++\n${body}\n`

/** Fields as they cross to Swift (JSON): a TOML date is its RFC 3339 text. */
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown

describe('mergeVaultFile comments (SD5)', () => {
  const withComment = (text: string, comment: string | null) => (comment ? text.replace('status =', `${comment}\nstatus =`) : text)
  const merge = (ours: string, theirs: string) => mergeVaultFile({ path: 'task/task_m1.toml', base: task({}), ours, theirs })

  it.each([
    ['ours added a comment on a known key', '# why open', null, '# why open'],
    ['theirs added a comment on a known key', null, '# their note', '# their note'],
    ['both added different comments: the one that sorts first, on both devices', '# b', '# a', '# a'],
  ])('keeps the comment when %s', (_name, oursComment, theirsComment, kept) => {
    const ours = withComment(task({ name: '"Plan it"' }), oursComment)
    const theirs = withComment(task({ updatedAt: '2026-10-02T09:00:00.000Z' }), theirsComment)
    for (const result of [merge(ours, theirs), merge(theirs, ours)]) {
      expect(result).toMatchObject({ status: 'merged' })
      expect((result as { text: string }).text).toContain(`${kept}\nstatus = "open"`)
    }
  })
})

describe('mergeVaultFile', () => {
  it('reports each conflicting field with every side as TOML text, and the partial working copy', () => {
    const result = mergeVaultFile({
      path: 'task/task_m1.toml',
      base: task({}),
      ours: task({ status: '"done"', dueDate: '2026-10-05' }),
      theirs: task({ status: '"blocked"', updatedAt: '2026-10-02T09:00:00.000Z' }),
    })
    expect(result).toMatchObject({
      status: 'conflict',
      wholeFile: false,
      fields: [{ field: 'status', body: false, base: '"open"', ours: '"done"', theirs: '"blocked"' }],
      oursUpdatedAt: '2026-10-01T09:00:00.000Z',
      theirsUpdatedAt: '2026-10-02T09:00:00.000Z',
    })
    // Every merged field at its merged value, the conflicting one at ours.
    expect(result.status === 'conflict' && asJson(readVaultObjectFields('task/task_m1.toml', result.partial ?? ''))).toMatchObject({
      status: 'done', dueDate: '2026-10-05', updatedAt: '2026-10-02T09:00:00.000Z',
    })
  })

  it('reports a Markdown body conflict last, as the body texts', () => {
    const result = mergeVaultFile({
      path: 'note/note_m1.md',
      base: note({ projectId: '"project_a"' }, 'body'),
      ours: note({ projectId: '"project_b"' }, 'local body'),
      theirs: note({ projectId: '"project_c"' }, 'remote body'),
    })
    expect(result.status === 'conflict' && result.fields.map((field) => [field.field, field.body, field.ours])).toEqual([
      ['projectId', false, '"project_b"'],
      ['body', true, 'local body\n'],
    ])
  })

  it('applies a recorded manual resolution of the exact value pair (B1), given and returned as TOML text', () => {
    const asked: Array<[string, string | null, string | null]> = []
    const result = mergeVaultFile({
      path: 'task/task_m1.toml',
      base: task({}),
      ours: task({ status: '"done"' }),
      theirs: task({ status: '"blocked"' }),
      resolve: (field, ours, theirs) => {
        asked.push([field, ours, theirs])
        return field === 'status' ? '"blocked"' : null
      },
    })
    expect(asked).toEqual([['status', '"done"', '"blocked"']])
    expect(result.status === 'merged' && readVaultObjectFields('task/task_m1.toml', result.text).status).toBe('blocked')
  })

  it('marks a field the bases disagree on as unknown in a virtual base, and refuses a body they disagree on', () => {
    const virtual = mergeVaultFile({ path: 'task/task_m1.toml', base: task({}), ours: task({ status: '"done"' }), theirs: task({ status: '"blocked"' }), virtualBase: true })
    expect(virtual.status === 'merged' && readVaultObjectFields('task/task_m1.toml', virtual.text).status).toBe(unknownVirtualBaseValue)
    const body = mergeVaultFile({ path: 'note/note_m1.md', base: note({}, 'body'), ours: note({}, 'local body'), theirs: note({}, 'remote body'), virtualBase: true })
    expect(body).toMatchObject({ status: 'conflict', wholeFile: true })
  })

  it('turns an unreadable side into a whole-file conflict, never a guess (STORE-4)', () => {
    expect(mergeVaultFile({ path: 'task/task_m1.toml', base: task({}), ours: 'not = [toml', theirs: task({}) })).toMatchObject({ status: 'conflict', wholeFile: true, partial: null })
    expect(mergeVaultFile({ path: 'note/note_m1.md', base: note({}, 'a'), ours: 'no frontmatter', theirs: note({}, 'b') })).toMatchObject({ status: 'conflict', wholeFile: true })
    expect(mergeVaultFile({ path: 'attachments/x.png', base: 'a', ours: 'b', theirs: 'c' })).toMatchObject({ status: 'conflict', wholeFile: true })
  })

  it('makes a conflicting array of tables a whole-file conflict (the inbox applies one field value)', () => {
    const paper = (height: number) => `format = "poutine.paper.v1"\nid = "paper_m1"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\ndate = 2026-10-01\n\n[[rows]]\nrowId = "row_1"\ntype = "task"\nheight = ${height}\n`
    expect(mergeVaultFile({ path: 'paper/paper_m1.toml', base: paper(72), ours: paper(88), theirs: paper(96) }))
      .toMatchObject({ status: 'conflict', wholeFile: true, fields: [{ field: 'rows' }], partial: null })
  })

  it('merges a file of a kind this build does not know by the object-base clocks, keeping every key', () => {
    const newer = (fields: string) => `format = "poutine.gadget.v3"\nid = "gadget_1"\nupdatedAt = 2026-10-01T09:00:00.000Z\n${fields}`
    const result = mergeVaultFile({
      path: 'gadget/gadget_1.toml',
      base: newer('size = 1\n'),
      ours: newer('size = 2\n'),
      theirs: newer('size = 1\nextra = { deep = [1, 2] }\n').replace('09:00:00.000Z', '10:00:00.000Z'),
    })
    expect(result.status === 'merged' && asJson(readVaultObjectFields('gadget/gadget_1.toml', result.text))).toEqual({
      format: 'poutine.gadget.v3', id: 'gadget_1', updatedAt: '2026-10-01T10:00:00.000Z', size: 2, 'extra.deep': [1, 2],
    })
  })
})

describe('mergeTomlFieldMaps (the Swift mergeStructuredFields shape)', () => {
  it('merges raw TOML value texts; a value is returned as the writer writes it', () => {
    expect(mergeTomlFieldMaps({
      path: 'task/task_1.toml',
      base: { title: 'A', status: 'New', tags: '["a"]' },
      ours: { title: 'B', status: 'New', tags: "['a', 'b']" },
      theirs: { title: 'A', status: 'Done', tags: '["a", "c"]' },
    })).toEqual({ merged: { title: 'B', status: 'Done', tags: '["a", "b", "c"]' }, conflicts: [] })
    for (const [ours, theirs] of [['5.0', '5.00'], ['5.00', '5.0']] as const) {
      expect(mergeTomlFieldMaps({ path: 'task/t.toml', base: { count: '5' }, ours: { count: ours }, theirs: { count: theirs } }).merged).toEqual({ count: '5' })
    }
  })

  it('reports a conflict with the raw texts', () => {
    expect(mergeTomlFieldMaps({ path: 'task/task_1.toml', base: { title: 'A' }, ours: { title: 'B' }, theirs: { title: 'C' } }).conflicts)
      .toEqual([{ field: 'title', body: false, base: 'A', ours: 'B', theirs: 'C' }])
  })

  it('names the reason on a body conflict over the text size cap and on none other (L2013)', () => {
    const big = 'lorem '.repeat(180_000)
    const result = mergeVaultFile({ path: 'note/note_m1.md', base: note({}, `a\n${big}\nz`), ours: note({}, `a, edited\n${big}\nz`), theirs: note({}, `a\n${big}\nz, edited`) })
    expect(result).toMatchObject({ status: 'conflict', fields: [{ body: true, reason: 'text-too-large' }] })
    const small = mergeVaultFile({ path: 'note/note_m1.md', base: note({}, 'body'), ours: note({}, 'local body'), theirs: note({}, 'remote body') })
    expect(small).toMatchObject({ status: 'conflict' })
    expect(JSON.stringify(small)).not.toContain('reason":"text-too-large')
  })
})
