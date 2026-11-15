import { describe, expect, it } from 'vitest'
import { maxTomlDepth, maxVaultObjectBytes, parseSpecToml, parseTomlValueText, scanToml, splitTomlFrontmatter, splitYamlFrontmatter, stringifySpecToml, VaultFileRefusedError, yamlNoteRefusal } from './tomlReader'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'

const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : value)

describe('shared TOML reader (spec TOML only, D6)', () => {
  it('reads bare dates and times as TOML dates, never as text', () => {
    const parsed = parseSpecToml([
      'a = 2026-10-04',
      'b = 2026-10-04T09:00:00Z',
      'd = 2026-10-04T10:00:00+02:00',
      'e = 2026-10-04T09:00:00',
      'f = 07:32:00',
      'g = 1979-05-27 07:32:00Z',
      'h = [2026-10-04, 2026-10-05]',
      'i = { at = 2026-10-04T09:00:00.123Z }',
    ].join('\n'))
    for (const key of ['a', 'b', 'd', 'e', 'f', 'g']) expect(parsed[key], key).toBeInstanceOf(Date)
    expect(Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, Array.isArray(value) ? value.map(iso) : key === 'i' ? iso((value as { at: unknown }).at) : iso(value)]))).toEqual({
      a: '2026-10-04',
      b: '2026-10-04T09:00:00.000Z',
      d: '2026-10-04T10:00:00.000+02:00',
      e: '2026-10-04T09:00:00.000',
      f: '07:32:00.000',
      g: '1979-05-27T07:32:00.000Z',
      h: ['2026-10-04', '2026-10-05'],
      i: '2026-10-04T09:00:00.123Z',
    })
  })

  it('reads multi-line strings as TOML 1.0 does: the old """ dialect is not read as it was written', () => {
    // A basic multi-line string reads its escapes and keeps the newline before its closing
    // delimiter; a literal one keeps backslashes. No dialect pass undoes either (clean break).
    expect(parseSpecToml('path = """\nC:\\\\Users\\n next\n"""\n').path).toBe('C:\\Users\n next\n')
    expect(parseSpecToml("lit = '''\nraw \\t text'''\n").lit).toBe('raw \\t text')
    expect(parseSpecToml("quote = '''\nends in a quote''''\n").quote).toBe("ends in a quote'")
    expect(() => parseSpecToml('bad = """\nC:\\Users\\robin\n"""\n')).toThrow()
  })

  it('reads spec TOML the old reader refused', () => {
    expect(parseSpecToml([
      "lit = 'single quoted'",
      'list = [',
      '  "a", # a comment inside a multi-line array',
      '  "b",',
      ']',
      'count = 5 # a comment after a value',
      'dotted.key = "x"',
      'big = 1_000',
      'nested = { a = { b = 1 } }',
      '',
      '[table.sub]',
      'k = true',
      '',
      '[[rows]]',
      'rowId = "r1"',
    ].join('\n'))).toEqual({
      lit: 'single quoted',
      list: ['a', 'b'],
      count: 5,
      dotted: { key: 'x' },
      big: 1000,
      nested: { a: { b: 1 } },
      table: { sub: { k: true } },
      rows: [{ rowId: 'r1' }],
    })
  })

  it('reads CRLF files, CR LF inside a value as LF', () => {
    expect(parseSpecToml("a = \"x\"\r\nb = '''\r\nline one\r\nline two'''\r\n")).toEqual({ a: 'x', b: 'line one\nline two' })
  })

  it('refuses invalid TOML instead of guessing', () => {
    expect(() => parseSpecToml('a = "x"\na = "y"\n')).toThrow()
    expect(() => parseSpecToml('a = """\nnever closed\n')).toThrow('unfinished')
    expect(() => scanToml("a = '''\nnever closed\n")).toThrow('not closed')
    expect(() => parseSpecToml('meta = "x"\n[meta]\nb = 1\n')).toThrow()
    expect(() => parseSpecToml('just text\n')).toThrow()
  })

  it('records root statements and headers as spans', () => {
    const { statements, source } = scanToml('a = 1\nb = [\n  1,\n  2,\n]\n# note\n[t]\nc = 3\n')
    expect(statements.map((statement) => [statement.kind, statement.head, source.slice(statement.start, statement.end)])).toEqual([
      ['key', 'a', 'a = 1'],
      ['key', 'b', 'b = [\n  1,\n  2,\n]'],
      ['header', 't', '[t]'],
      ['key', 'c', 'c = 3'],
    ])
  })

  it('records each statement\'s inline comment and the comments inside its value (SD5)', () => {
    const { statements } = scanToml('a = 1 # one\nb = [ # open\n  1, # first\n  "#x",\n] # closed\n[t] # table\nc = "# not a comment"\n')
    expect(statements.map((statement) => [statement.head, statement.comment, statement.innerComments])).toEqual([
      ['a', '# one', []],
      ['b', '# closed', ['# open', '# first']],
      ['t', '# table', []],
      ['c', null, []],
    ])
  })

  it('reads one value written as text', () => {
    expect(parseTomlValueText('"a"')).toBe('a')
    expect(iso(parseTomlValueText('2026-10-04T09:00:00Z'))).toBe('2026-10-04T09:00:00.000Z')
    expect(parseTomlValueText('["x", "y"]')).toEqual(['x', 'y'])
    expect(parseTomlValueText('not toml')).toBeUndefined()
  })

  it('splits Markdown frontmatter', () => {
    expect(splitTomlFrontmatter('+++\na = 1\n+++\nbody\n')).toEqual({ frontmatter: 'a = 1', body: 'body\n' })
    expect(splitTomlFrontmatter('no frontmatter')).toBeNull()
    expect(() => splitTomlFrontmatter('+++\na = 1\n')).toThrow('not closed')
    expect(splitTomlFrontmatter('+++\r\na = 1\r\n+++\r\nbody\r\n')).toEqual({ frontmatter: 'a = 1', body: 'body\n' })
    expect(splitTomlFrontmatter('+++\na = 1\n+++')).toEqual({ frontmatter: 'a = 1', body: '' })
    expect(splitTomlFrontmatter('+++\n+++\nbody')).toEqual({ frontmatter: '', body: 'body' })
  })

  // D11 (VF13): no YAML reader; an Obsidian `---` note is refused as one, never as broken TOML.
  it('refuses a note with a YAML header by name, and reads a body that merely holds a rule', () => {
    const refusal = (() => { try { splitTomlFrontmatter('---\ntags: [a]\n---\nbody\n') } catch (error) { return error } })()
    expect(refusal).toBeInstanceOf(VaultFileRefusedError)
    expect(refusal).toMatchObject({ code: 'yaml-header', message: expect.stringContaining(yamlNoteRefusal) })
    expect(() => parseWorkspaceObjectForKind('---\nformat: poutine-note\n---\nbody\n', 'note')).toThrow(yamlNoteRefusal)
    expect(splitTomlFrontmatter('---\nbody')).toBeNull()
  })

  // D10 (VF12): a file over the cap is refused whole, never cut short; nesting is capped.
  it('refuses a vault object over the read cap and nesting deeper than the cap', () => {
    const big = `+++\nformat = "poutine-note"\n+++\n${'x'.repeat(maxVaultObjectBytes)}`
    expect(() => splitTomlFrontmatter(big)).toThrow(expect.objectContaining({ code: 'too-large' }))
    expect(() => parseSpecToml(`a = "${'é'.repeat(maxVaultObjectBytes / 2)}"\n`)).toThrow(expect.objectContaining({ code: 'too-large' }))
    expect(splitTomlFrontmatter(`+++\na = 1\n+++\n${'x'.repeat(1024)}`)?.frontmatter).toBe('a = 1')
    const nested = (depth: number) => `a = ${'['.repeat(depth)}1${']'.repeat(depth)}\n`
    expect(() => parseSpecToml(nested(maxTomlDepth))).not.toThrow()
    expect(() => parseSpecToml(nested(maxTomlDepth + 2))).toThrow()
  })

  // CH9: the refusal splits a `---` YAML frontmatter through the same owner, no regex.
  it.each([
    ['frontmatter and body', '---\ntags: [a]\n---\nbody\n', { frontmatter: 'tags: [a]', body: 'body\n' }],
    ['CRLF', '---\r\ntags: [a]\r\n---\r\nbody', { frontmatter: 'tags: [a]', body: 'body' }],
    ['a BOM before the fence', '\uFEFF---\ntags: [a]\n---\nbody', { frontmatter: 'tags: [a]', body: 'body' }],
    ['closed at the end of the file', '---\ntags: [a]\n---', { frontmatter: 'tags: [a]', body: '' }],
    ['no fence', 'body\n---\nmore', null],
    ['an opening rule never closed', '---\nbody', null],
    ['a TOML fence', '+++\na = 1\n+++\n', null],
  ])('splits YAML frontmatter: %s', (_name, text, expected) => {
    expect(splitYamlFrontmatter(text)).toEqual(expected)
  })

  it('reads and writes spec TOML for Learn files (dates as Date)', () => {
    const parsed = parseSpecToml('day = 2026-10-04\ntext = """\nline\n"""\n')
    expect(parsed.day).toBeInstanceOf(Date)
    expect(parsed.text).toBe('line\n')
    expect(parseSpecToml(stringifySpecToml({ a: [1, 2], b: { c: 'x' } }))).toEqual({ a: [1, 2], b: { c: 'x' } })
  })
})

describe('unknown fields survive a read and a write (STORE-4)', () => {
  const task = (extra: string[]) => [
    'format = "poutine.task.v1"',
    'id = "task_m1"',
    'name = "Plan"',
    'status = "open"',
    'createdAt = 2026-10-01T09:00:00.000Z',
    'updatedAt = 2026-10-01T09:00:00.000Z',
    ...extra,
    '',
  ].join('\n')

  it('keeps a multi-line unknown array whole', () => {
    const raw = task(['weights = [', '  1,', '  2,', ']'])
    const saved = serializeWorkspaceObject('task', parseWorkspaceObjectForKind(raw, 'task'), { preserveUnknownFrom: raw })
    expect(saved).toContain('weights = [\n  1,\n  2,\n]')
    expect((parseSpecToml(saved) as { weights?: unknown }).weights).toEqual([1, 2])
  })

  it('keeps unknown tables, nested tables and arrays of tables', () => {
    const raw = task(['', '[meta]', 'color = "red"', '', '[meta.deep]', 'x = 1', '', '[[log]]', 'at = 2026-10-01', '', '[[log]]', 'at = 2026-10-02'])
    const saved = serializeWorkspaceObject('task', parseWorkspaceObjectForKind(raw, 'task'), { preserveUnknownFrom: raw })
    const read = parseSpecToml(saved)
    expect(read.meta).toEqual({ color: 'red', deep: { x: 1 } })
    // An unknown TOML date stays a TOML date (written bare again), never turned into text.
    expect((read.log as Array<{ at: unknown }>).map((row) => iso(row.at))).toEqual(['2026-10-01', '2026-10-02'])
    expect(saved).toContain('[[log]]\nat = 2026-10-01')
  })

  it('refuses a declared field holding a shape the writer cannot write back', () => {
    expect(() => parseWorkspaceObjectForKind(task(['assigneeTeams = [{ a = 1 }]']), 'task')).toThrow('unsupported TOML value for assigneeTeams')
  })
})
