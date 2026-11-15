import { describe, expect, it } from 'vitest'
import { auditText, buildRules, hashTerm } from './audit-fixture-names.mjs'

// TEST-3: the audit's three modes, against a synthetic config. "Zebulon" stands in for a
// private name that must never be spelled out in a committed file, so it is listed only
// by hash, exactly as config/allowed-fixture-terms.json lists the owner's names.
const salt = 'test-salt'
const config = {
  allowedFixtureNames: ['Alex', 'Morgan', 'Riley', 'Example'],
  allowedPersonNameValues: ['Rivera', 'New', 'Person'],
  repoSpecificDenylist: ['Jordan'],
  commonRealNames: ['Sarah', 'Gregory'],
  hashedDenyTerms: { salt, hashes: [hashTerm('zebulon', salt)] },
  allowedHomeDirNames: ['example', 'test', 'runner'],
  deviceIdPrefixes: ['iphone'],
}
const rules = buildRules(config)

function terms(file, text) {
  return auditText(file, text, rules).map((finding) => `${finding.line}:${finding.reason}:${finding.term}`)
}

describe('scripts/audit-fixture-names.mjs', () => {
  it('flags plain denylisted names but not citations', () => {
    expect(terms('src/a.test.ts', "const owner = 'Jordan'\n// Jordan et al. 2024")).toEqual([
      '1:unapproved fixture/person-like name:Jordan',
    ])
  })

  it('skips only the BCP 47 calendar id in a locale tag, so a "Gregory" fixture name is still flagged', () => {
    expect(terms('src/a.test.ts', [
      "const locale = 'en-US-u-ca-gregory-nu-latn'",
      "const PINNED_EXTENSIONS = 'u-nu-latn-ca-gregory'",
      "const owner = 'Gregory'",
      "const both = ['en-GB-u-ca-gregory', 'Gregory']",
      "const notATag = 'ca-gregory'",
    ].join('\n'))).toEqual([
      '3:unapproved fixture/person-like name:Gregory',
      '4:unapproved fixture/person-like name:Gregory',
      '5:unapproved fixture/person-like name:Gregory',
    ])
  })

  it('flags hashed private names in any spelling or casing, even inside identifiers and citations', () => {
    expect(terms('src/a.test.ts', [
      "const assignee = 'Alex Zebulon'",
      'username: "kzebulon"',
      'let alexZebulonRow = 1',
      'by = "Zebulon, 2024"',
      'const fine = "Zebulonia"',
    ].join('\n'))).toEqual([
      '1:private name (hashed denylist):[hashed term]',
      '3:private name (hashed denylist):[hashed term]',
      '4:private name (hashed denylist):[hashed term]',
    ])
  })

  it('never prints the hashed term itself', () => {
    const [finding] = auditText('src/a.test.ts', "const assignee = 'Alex Zebulon'", rules)
    expect(JSON.stringify(finding)).not.toMatch(/zebulon/iu)
  })

  it('flags real home directories but allows the fake ones', () => {
    expect(terms('electron/a.test.ts', [
      "const root = '/Users/example/Vault'",
      "const runner = '/Users/runner/work'",
      "const real = '/Users/q/Vault'",
      "const bare = '/Users/someone'",
      "const shared = '/Users/Shared/x'",
    ].join('\n'))).toEqual([
      '3:real home directory:/Users/q',
      '4:real home directory:/Users/someone',
      '5:real home directory:/Users/Shared',
    ])
  })

  it('requires person-name fields to use the allowed fake names', () => {
    expect(terms('src/a.test.ts', [
      "createPerson({ firstName: 'Alex', lastName: 'Rivera' })",
      "createPerson({ firstName: 'Quentin', lastName: 'Rivera' })",
      '{ "lastName": "Hargreaves" }',
      'first_name = "New"',
      "{ id: 'person_alex', displayName: 'Morgan Ziggurat' }",
      "{ id: 'person_alex', name: 'Riley Person' }",
      "{ id: 'model_x', displayName: 'Qwen3-4B-4bit' }",
      "{ firstName: '', lastName: `${prefix}` }",
    ].join('\n'))).toEqual([
      '2:person-name field outside the allowed fake names:Quentin',
      '3:person-name field outside the allowed fake names:Hargreaves',
      '5:person-name field outside the allowed fake names:Ziggurat',
    ])
  })

  it('scans home paths and hashed names even in paths the name denylist ignores', () => {
    const ignoring = buildRules({ ...config, ignoredPathPrefixes: ['packs/'] })
    expect(auditText('packs/x.md', "Jordan wrote it\n/Users/q/x\nby Zebulon", ignoring).map((finding) => finding.line)).toEqual([2, 3])
  })
})
