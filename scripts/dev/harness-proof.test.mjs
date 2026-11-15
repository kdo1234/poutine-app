import { describe, expect, it } from 'vitest'
import { claudeRulesLoads, grokInspectChecks, grokModels, lastLine, namedModels, refusals } from './harness-proof.mjs'

const dir = '/Users/example/spare/clone'

describe('harness-proof parsers', () => {
  it('reads the last non-empty line of a rules file', () => {
    expect(lastLine('# Rules\n\nfirst\nthe last line\n\n')).toBe('the last line')
  })

  it.each([
    ['one AGENTS.md load and no CLAUDE.md', [
      '[DEBUG] $.fs.ancestors (cc-plugin-agents-md): CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md found 0 of 6 directories',
      `[DEBUG] [cc-plugin-agents-md] $.ui.log (to debug): no CLAUDE.md found; AGENTS.md loaded: ${dir}/AGENTS.md`,
    ], { loads: 1, claudeMd: false }],
    ['a CLAUDE.md beside it', [
      '[DEBUG] $.fs.ancestors (cc-plugin-agents-md): CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md found 1 of 6 directories',
    ], { loads: 0, claudeMd: true }],
  ])('reads Claude Code\'s debug log: %s', (_name, lines, want) => {
    expect(claudeRulesLoads(lines.join('\n'), dir)).toEqual(want)
  })

  const inspect = (over) => ({
    projectTrusted: true,
    projectInstructions: [{ path: `${dir}/AGENTS.md` }, { path: '/Users/example/.claude/Claude.md' }],
    hooks: [{ event: 'PreToolUse', command: 'node "$CLAUDE_PROJECT_DIR/scripts/dev/wait-loop-guard.mjs"' }],
    agents: ['task-medium', 'task-high', 'merge'].map((name) => ({ name, source: { type: 'project', path: `${dir}/.grok/agents/${name}.md` } })),
    ...over,
  })
  const read = (texts) => (p) => texts[p] ?? ''
  const failed = (checks) => checks.filter(([, ok]) => !ok).map(([name]) => name.replace(/ \(.*/, ''))

  it('passes a trusted slot that loads AGENTS.md, the guard and the agents once', () => {
    expect(failed(grokInspectChecks(inspect({}), dir, 'last', read({ [`${dir}/AGENTS.md`]: 'x\nlast' })))).toEqual([])
  })

  it('counts a case-different path as AGENTS.md when it is the same file', () => {
    const over = { projectInstructions: [{ path: `${dir}/Agents.md` }, { path: '/Users/example/.claude/Claude.md' }] }
    const same = (a, b) => a.toLowerCase() === b.toLowerCase()
    expect(failed(grokInspectChecks(inspect(over), dir, 'last', read({ [`${dir}/Agents.md`]: 'x\nlast' }), same))).toEqual([])
  })

  it.each([
    ['an untrusted slot', { projectTrusted: false, projectInstructions: [], hooks: [], agents: [] }, {},
      ['the slot is trusted', 'AGENTS.md loads once', 'the guard hook loads once', 'task-medium, task-high and merge load from the slot']],
    ['AGENTS.md also loaded through a global file', {}, { '/Users/example/.claude/Claude.md': 'x\nlast' }, ['no other rules file carries AGENTS.md']],
    ['the same file reported as Agents.md', { projectInstructions: [{ path: `${dir}/Agents.md` }] }, { [`${dir}/Agents.md`]: 'x\nlast' }, ['AGENTS.md loads once', 'no other rules file carries AGENTS.md']],
    ['the guard loaded twice', { hooks: [{ command: 'wait-loop-guard.mjs' }, { command: 'wait-loop-guard.mjs' }] }, {}, ['the guard hook loads once']],
  ])('fails %s', (_name, over, texts, want) => {
    expect(failed(grokInspectChecks(inspect(over), dir, 'last', read(texts)))).toEqual(want)
  })

  it('reads grok models output', () => {
    expect(grokModels('Default model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.7-build-fast\n  - grok-4.6\n'))
      .toEqual(['grok-4.7', 'grok-4.7-build-fast', 'grok-4.6'])
  })

  it('names the models of the .grok agents and the small tier', () => {
    expect(namedModels().sort()).toEqual(['grok-4.7', 'grok-4.7-build-fast'])
  })

  it('counts hook refusals in tool results', () => {
    const result = (text) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: text }] } })
    expect(refusals([result('Refused: hand-written until/while sleep loops'), result('ok'), 'not json', result('Refused: git push')].join('\n'))).toBe(2)
  })
})

describe('grokModels bullets', () => {
  it('reads indented and unindented bullets and skips other lines', () => {
    expect(grokModels('- a\n\t* b c\n -\nx - d\n\n   *   e')).toEqual(['a', 'b', 'x', 'e'])
    expect(grokModels(`${'\n'.repeat(100_000)}x`)).toEqual([])
  })
})
