import { describe, expect, it } from 'vitest'
import { mentionsCorpus, repoSharedCorpusProblems, sharedCorpusProblems } from './check-shared-corpus.mjs'

const corpus = {
  'shared/contracts/demo/cases.json': JSON.stringify({
    cases: [
      { name: 'both' },
      { name: 'phone only', platforms: ['ios'] },
    ],
  }),
}

function tree(extra) {
  return { ...corpus, ...extra }
}

describe('shared corpus gate (RULE-1, L4)', () => {
  it('mentions a corpus by its shared path or by its folder plus file name', () => {
    expect(mentionsCorpus('load shared/contracts/demo/cases.json', 'demo/cases.json')).toBe(true)
    expect(mentionsCorpus('shared/contracts/person and email-normalization.json', 'person/email-normalization.json')).toBe(true)
    expect(mentionsCorpus('appendingPathComponent("fixtures/vault-format-open-cases.json")', 'fixtures/vault-format-open-cases.json')).toBe(true)
    expect(mentionsCorpus('email-normalization.json only', 'person/email-normalization.json')).toBe(false)
  })

  it('accepts a case both suites run, and an ios-only case the Mac side filters by platforms', () => {
    const problems = sharedCorpusProblems(tree({
      'src/demo.test.ts': 'shared/contracts/demo/cases.json\ncases.filter((c) => !c.platforms || c.platforms.includes("mac"))',
      'ios/DemoTests.swift': 'shared/contracts/demo/cases.json\n.cases.filter { $0.platforms?.contains("ios") ?? true }',
    }))
    expect(problems).toEqual([])
  })

  it('fails when a Swift test drops a case the corpus does not mark as the other side', () => {
    const problems = sharedCorpusProblems(tree({
      'src/demo.test.ts': 'for (const vector of cases) shared/contracts/demo/cases.json',
      'ios/DemoTests.swift': 'shared/contracts/demo/cases.json\nfor vector in cases.filter({ $0.name != "both" })',
    }))
    expect(problems).toEqual(['shared/contracts/demo/cases.json case "both" is not run by a Swift test'])
  })

  it('fails when a test only names the corpus file and never the case array (SEC-R8)', () => {
    const problems = sharedCorpusProblems(tree({
      'src/demo.test.ts': 'expect(fs.existsSync("shared/contracts/demo/cases.json")).toBe(true)',
      'ios/DemoTests.swift': 'shared/contracts/demo/cases.json\nfor vector in cases.filter { $0.platforms?.contains("ios") ?? true }',
    }))
    expect(problems).toContain('shared/contracts/demo/cases.json case "both" is not run by a TypeScript test')
  })

  it('fails when no Swift test loads the corpus', () => {
    const problems = sharedCorpusProblems(tree({
      'src/demo.test.ts': 'shared/contracts/demo/cases.json for (const vector of cases)',
    }))
    expect(problems).toContain('shared/contracts/demo/cases.json case "both" is not run by a Swift test')
  })

  it('rejects a win32 platform tag', () => {
    const problems = sharedCorpusProblems({
      'shared/contracts/demo/cases.json': JSON.stringify({ cases: [{ name: 'win', platforms: ['win32'] }] }),
      'src/demo.test.ts': 'shared/contracts/demo/cases.json',
      'ios/DemoTests.swift': 'shared/contracts/demo/cases.json',
    })
    expect(problems[0]).toContain('unknown platform "win32"')
  })

  it('ignores a cases array that is not keyed by name', () => {
    const problems = sharedCorpusProblems({
      'shared/contracts/demo/cases.json': JSON.stringify({ cases: [{ path: 'a', excluded: true }] }),
    })
    expect(problems).toEqual([])
  })

  it('the repo corpora are two-sided', () => {
    expect(repoSharedCorpusProblems()).toEqual([])
  })
})
