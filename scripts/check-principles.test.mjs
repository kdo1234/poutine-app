import { splitLines } from './lib/splitLines.mjs'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkPrinciples, classifyToken, loadRepo, principleBullets, principleFields, principlesSection, sentenceCount, wordCount } from './check-principles.mjs'

const repo = {
  topLevelEntries: new Set(['src', 'scripts', 'docs']),
  files: ['src/app/a.ts', 'src/app/b.test.ts', 'scripts/x.mjs', 'docs/technical-guide.md'],
  exists: (relative) => ['src/app/a.ts', 'src/app/b.test.ts', 'scripts/x.mjs', 'src/app', 'docs/technical-guide.md'].includes(relative),
  scripts: new Set(['lint', 'generated:check', 'kind:check']),
  ratchets: { 'raw-things': 4 },
}

function doc(body) {
  return `# Guide\n\n## Architecture Principles\n\nIntro with \`no/such/file.ts\` that is not checked.\n\n### Group\n\n${body}\n## Stack\n\n- **not a principle** after the section.\n`
}

/** A well-formed principle; `patch` replaces or (with null) removes fields. */
function principle(id, patch = {}) {
  const fields = {
    title: 'Do the thing.',
    Rule: 'Code must do the thing (`src/app/a.ts`).',
    Why: 'Not doing it breaks things.',
    'Violation example': '`skipTheThing()` in a panel.',
    'Enforced by': '`src/app/b.test.ts`.',
    ...patch,
  }
  const lines = [`- **${id} ${fields.title}**`]
  for (const name of ['Rule', 'Why', 'Violation example', 'Enforced by']) {
    if (fields[name] !== null) lines.push(`  - ${name}: ${fields[name]}`)
  }
  if (fields.gaps) lines.push(`  - Known gaps (${id}):`, ...fields.gaps.map((gap) => `    - ${gap}`))
  if (fields.extra) lines.push(...fields.extra)
  return lines.join('\n')
}

const good = [
  principle('APP-1', { 'Enforced by': '`src/app/b.test.ts` and `generated:check` in `npm run lint`.', gaps: ['`src/app/a.ts` still breaks it. Ratchet `raw-things`: 4.'] }),
  principle('APP-2', { 'Enforced by': 'review.', extra: ['  - See: [Stack](#stack).'] }),
].join('\n')

describe('scripts/check-principles.mjs', () => {
  it('accepts a well-formed section', () => {
    expect(checkPrinciples(doc(good), repo)).toEqual([])
  })

  it('reads only the Architecture Principles section, bullet by bullet and field by field', () => {
    const bullets = principleBullets(principlesSection(doc(good)))
    expect(bullets.map((bullet) => bullet.head.slice(0, 12))).toEqual(['- **APP-1 Do', '- **APP-2 Do'])
    const { fields, stray } = principleFields(bullets[0])
    expect(stray).toEqual([])
    expect(fields.map((field) => field.name)).toEqual(['Rule', 'Why', 'Violation example', 'Enforced by', 'Known gaps (APP-1)'])
    expect(fields.at(-1).items).toEqual(['`src/app/a.ts` still breaks it. Ratchet `raw-things`: 4.'])
  })

  it('fails a principle without an ID and a duplicated ID', () => {
    const problems = checkPrinciples(doc(`${good}\n- **No id here.** Text.\n${principle('APP-1')}`), repo)
    expect(problems).toEqual([
      expect.stringMatching(/Principle without an ID/),
      'Duplicate principle ID APP-1.',
    ])
  })

  it('requires the head line to be only the ID and a short title sentence', () => {
    expect(checkPrinciples(doc(`- **APP-1 Do the thing.** And more text.\n${splitLines(principle('APP-1')).slice(1).join('\n')}`), { ...repo, ratchets: {} }))
      .toEqual([expect.stringMatching(/^APP-1: the head line must be only/), expect.stringMatching(/^APP-1: the title must be a short sentence/)])
    expect(checkPrinciples(doc(principle('APP-1', { title: 'Do the thing in every single place it could ever matter.' })), { ...repo, ratchets: {} }))
      .toEqual(['APP-1: the title has 11 words (at most 9); move detail into the Rule.'])
  })

  it('fails a missing, empty, unknown, repeated or out-of-order field', () => {
    expect(checkPrinciples(doc(principle('APP-1', { Why: null, 'Violation example': null, 'Enforced by': null })), { ...repo, ratchets: {} })).toEqual([
      'APP-1: no "Why:" line.',
      'APP-1: no "Violation example:" line.',
      expect.stringMatching(/^APP-1: no "Enforced by:" line \(write "Enforced by: review\."/),
    ])
    expect(checkPrinciples(doc(principle('APP-1', { 'Enforced by': '' })), { ...repo, ratchets: {} })).toEqual(['APP-1: empty "Enforced by:" line.'])
    expect(checkPrinciples(doc(principle('APP-1', { extra: ['  - Note: an aside.', '  - Why: again.', '  stray continuation'] })), { ...repo, ratchets: {} })).toEqual([
      'APP-1: unknown field "Note:" (fields: Rule, Why, Violation example, Enforced by, Known gaps, See).',
      'APP-1: "Why:" appears twice.',
      'APP-1: fields out of order (Rule, Why, Violation example, Enforced by, Known gaps, See).',
    ])
    const swapped = principle('APP-1').replace('  - Rule: Code must do the thing (`src/app/a.ts`).\n  - Why: Not doing it breaks things.', '  - Why: Not doing it breaks things.\n  - Rule: Code must do the thing (`src/app/a.ts`).')
    expect(checkPrinciples(doc(swapped), { ...repo, ratchets: {} })).toEqual([expect.stringMatching(/^APP-1: fields out of order/)])
  })

  it('requires the Rule to be one sentence that says must or never, and Why and Violation example to be one line', () => {
    expect(checkPrinciples(doc(principle('APP-1', { Rule: 'Code should do the thing.' })), { ...repo, ratchets: {} }))
      .toEqual(['APP-1: the Rule must say "must" or "never".'])
    expect(checkPrinciples(doc(principle('APP-1', { Rule: 'Code must do the thing. It must also do the other thing.' })), { ...repo, ratchets: {} }))
      .toEqual(['APP-1: the Rule must be exactly one sentence (split a second rule into its own principle).'])
    expect(checkPrinciples(doc(principle('APP-1', { Rule: 'Code must call `a.b()` from [the doc](x.md), never `c.d()`.' })), { ...repo, ratchets: {} })).toEqual([])
    expect(checkPrinciples(doc(principle('APP-1', { Why: 'x'.repeat(201), 'Violation example': '' })), { ...repo, ratchets: {} })).toEqual([
      'APP-1: "Why:" must be one line of at most 200 characters.',
      'APP-1: empty "Violation example:" line.',
    ])
  })

  it('keeps Known gaps labelled, bulleted and short', () => {
    const unlabelled = principle('APP-1', { extra: ['  - Known gaps: something.'] })
    expect(checkPrinciples(doc(unlabelled), { ...repo, ratchets: {} })).toEqual([
      'APP-1: Known gaps must be labelled "Known gaps (APP-1):".',
      'APP-1: list Known gaps as bullets under "Known gaps (APP-1):", not on the label line.',
      'APP-1: "Known gaps (APP-1):" has no bullets (remove it when the last gap closes).',
    ])
    const many = principle('APP-1', { gaps: ['one', 'two', 'three', 'four', 'five'] })
    expect(checkPrinciples(doc(many), { ...repo, ratchets: {} })).toEqual([])
    const long = principle('APP-1', { gaps: ['one', 'two', 'three', `four ${'word '.repeat(60)}`] })
    expect(checkPrinciples(doc(long), { ...repo, ratchets: {} })).toEqual([
      'APP-1: Known gaps run 64 words (at most 60); move history and detail to the linked section.',
    ])
  })

  it('counts words and sentences the way the limits mean', () => {
    expect(wordCount('`src/app/a.ts` and [the doc](x.md) break it. Ratchet `raw-things`: 4.')).toBe(6)
    expect(sentenceCount('Call `a.b()`, e.g once.')).toBe(1)
    expect(sentenceCount('One. Two.')).toBe(2)
  })

  it('fails missing paths, globs, file names and npm scripts named in Enforced by and Known gaps', () => {
    const problems = checkPrinciples(doc(principle('APP-1', {
      Rule: 'Code must not name `src/app/gone.ts` outside the checked lines.',
      'Enforced by': '`src/app/gone.test.ts`, `src/app/*.spec.ts`, `missing.test.ts`, `rules:check` and `npm run nope`.',
      gaps: ['`scripts/old.mjs`; `.poutine/index.sqlite` is a vault path; `kinds/<kind>.kind.toml` is a pattern. Ratchet `raw-things`: 4.'],
    })), repo)
    expect(problems).toEqual([
      'APP-1: npm script "nope" does not exist.',
      'APP-1: path `src/app/gone.test.ts` does not exist.',
      'APP-1: path `src/app/*.spec.ts` does not exist.',
      'APP-1: file `missing.test.ts` does not exist in the repo.',
      'APP-1: npm script `rules:check` does not exist.',
      'APP-1: path `scripts/old.mjs` does not exist.',
    ])
  })

  it('fails a ratchet that does not match its cap, has no cap, or is not listed', () => {
    const mismatch = checkPrinciples(doc(principle('APP-1', { gaps: ['x. Ratchet `raw-things`: 5. Ratchet `other`: 1.'] })), repo)
    expect(mismatch).toEqual([
      'APP-1: ratchet `raw-things` is 5 in the doc but 4 in config/principle-ratchets.json (its guard).',
      'APP-1: ratchet `other` has no cap in config/principle-ratchets.json.',
    ])
    expect(checkPrinciples(doc(principle('APP-1')), repo))
      .toEqual([expect.stringMatching(/Ratchet `raw-things` in config\/principle-ratchets.json is not listed/)])
  })

  it('classifies tokens: repo paths, bare file names, script names, and things it skips', () => {
    expect(classifyToken('src/app/a.ts', repo)).toEqual({ type: 'path', path: 'src/app/a.ts' })
    expect(classifyToken('src/app/', repo)).toEqual({ type: 'path', path: 'src/app' })
    expect(classifyToken('a.ts', repo)).toEqual({ type: 'basename', name: 'a.ts' })
    expect(classifyToken('kind:check', repo)).toEqual({ type: 'script', name: 'kind:check' })
    for (const skipped of ['@sentry/*', '.poutine/index.sqlite', '<input>', '…ListSql', 'workspaceObjects', 'if (kind === ...)']) {
      expect(classifyToken(skipped, repo)).toBeNull()
    }
    expect(classifyToken('electron/../../../../../../etc/passwd', repo)).toEqual({ type: 'path', path: 'electron/../../../../../../etc/passwd', outside: true })
  })

  it('rejects a principles token that contains .. or whose real path leaves the repo', () => {
    const escaped = checkPrinciples(doc(principle('APP-1', {
      'Enforced by': '`electron/../../../../../../etc/passwd` and `src/app/b.test.ts`.',
    })), { ...repo, ratchets: {}, contained: () => true })
    expect(escaped).toEqual(['APP-1: path `electron/../../../../../../etc/passwd` is outside the repo.'])
    const linked = checkPrinciples(doc(principle('APP-1')), { ...repo, ratchets: {}, contained: () => false })
    expect(linked).toEqual(['APP-1: path `src/app/b.test.ts` is outside the repo.'])
    const loaded = loadRepo(process.cwd())
    expect(loaded.contained('package.json')).toBe(true)
    expect(loaded.contained('electron/../../../../../../etc/passwd')).toBe(false)
  })

  it('fails when a registered principle disappears, an unregistered one appears, or a retirement has no reason', () => {
    const registry = (ids, retired = {}) => ({ ...repo, ratchets: {}, principleIds: { ids, retired } })
    const two = [principle('APP-1'), principle('APP-2')].join('\n')
    expect(checkPrinciples(doc(two), registry(['APP-1', 'APP-2']))).toEqual([])
    // Deleting a whole principle from the doc fails while its ID is still registered.
    expect(checkPrinciples(doc(principle('APP-1')), registry(['APP-1', 'APP-2']))).toEqual([
      expect.stringMatching(/^APP-2: principle is listed in config\/principle-ids.json but missing from the doc/),
    ])
    // A new principle must be registered.
    expect(checkPrinciples(doc(two), registry(['APP-1']))).toEqual([
      expect.stringMatching(/^APP-2: principle is not listed in config\/principle-ids.json/),
    ])
    // Removing it deliberately: move the ID to "retired" with a reason.
    expect(checkPrinciples(doc(principle('APP-1')), registry(['APP-1'], { 'APP-2': 'Merged into APP-1.' }))).toEqual([])
    expect(checkPrinciples(doc(principle('APP-1')), registry(['APP-1'], { 'APP-2': ' ' }))).toEqual([
      expect.stringMatching(/^APP-2: retired in config\/principle-ids.json without a reason/),
    ])
    // A retired ID is never reused, and an ID is listed once.
    expect(checkPrinciples(doc(two), registry(['APP-1', 'APP-1', 'APP-2'], { 'APP-2': 'Merged.' }))).toEqual([
      'APP-1: listed twice in config/principle-ids.json.',
      expect.stringMatching(/^APP-2: retired in config\/principle-ids.json but still/),
    ])
  })

  it('loads the committed principle ID registry with the repo', () => {
    const loaded = loadRepo(process.cwd())
    expect(loaded.principleIds.ids).toContain('STORE-1')
    const markdown = readFileSync('docs/technical-guide.md', 'utf8')
    // SEC-5 lists no ratchet, so removing it leaves only the missing-principle finding.
    const withoutSec5 = markdown.replace(/^- \*\*SEC-5 [\s\S]*?(?=^- \*\*)/mu, '')
    expect(withoutSec5).not.toContain('**SEC-5 ')
    expect(checkPrinciples(withoutSec5, loaded)).toEqual([expect.stringMatching(/^SEC-5: principle is listed in config\/principle-ids.json but missing/)])
  })

  it('passes on the real docs/technical-guide.md', () => {
    expect(checkPrinciples(readFileSync('docs/technical-guide.md', 'utf8'), loadRepo(process.cwd()))).toEqual([])
  })
})
