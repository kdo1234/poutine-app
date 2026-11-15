// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { canonicalAtomOutput, composeTaskEvalTestCase, dueDatePhraseCandidates, duplicateAtomForOutput, fillerLooksContaminated, generatedAtomDueDatePlan, generatedAtomScenario, inputContainsDueDatePhrase, isValidGeneratedAtom, selectAtomsForTestCase, selectUnusedAtomsForTestCase } from './taskEvalCaseComposition'

const phraseOptions = [
  'today',
  'end of next week',
  'end of this month',
]
const dynamicPhraseTemplates = [
  'in {{days}} days',
  'on the {{ordinalDay}}',
  'by the {{ordinalDay}}',
  'on {{monthName}} {{day}}',
  'by {{monthName}} {{day}}',
]
const scenarios = [
  'making a build-versus-buy decision',
  'comparing two technical choices',
]
const domains = [
  'developer tooling',
  'data infrastructure',
  'security and compliance',
]
const categories = [
  'technical decision',
  'delivery task',
  'research task',
  'coordination task',
  'review task',
  'planning task',
  'risk follow-up',
  'vendor evaluation',
]

/** A random source that returns `values` in order, so each sampling branch is chosen exactly. */
function scripted(...values: number[]) {
  return () => {
    const value = values.shift()
    if (value === undefined) throw new Error('scripted random ran out')
    return value
  }
}

describe('task eval case composition', () => {
  it('sometimes omits generated due dates and sometimes returns one', () => {
    expect(generatedAtomDueDatePlan('2026-05-15', phraseOptions, dynamicPhraseTemplates, scripted(0.1))).toBeUndefined()

    expect(generatedAtomDueDatePlan('2026-05-15', phraseOptions, dynamicPhraseTemplates, scripted(0.8, 0))).toEqual({ phrase: 'today', dueDate: '2026-05-15' })
  })

  it('generates due dates only from deterministic phrase candidates', () => {
    const candidates = dueDatePhraseCandidates('2026-05-15', phraseOptions, dynamicPhraseTemplates)

    expect(candidates.find((candidate) => candidate.phrase === 'end of next week')?.dueDate).toBe('2026-05-22')
    expect(candidates.find((candidate) => candidate.phrase === 'end of this month')?.dueDate).toBe('2026-05-31')
    expect(candidates.find((candidate) => candidate.phrase === 'in 2 days')?.dueDate).toBe('2026-05-17')
    expect(candidates.find((candidate) => candidate.phrase === 'on the 18th')?.dueDate).toBe('2026-05-18')
    expect(candidates.find((candidate) => candidate.phrase === 'by the 20th')?.dueDate).toBe('2026-05-20')
    expect(candidates.find((candidate) => candidate.phrase === 'by May 20')?.dueDate).toBe('2026-05-20')
    expect(candidates.some((candidate) => candidate.phrase === 'end of next week' && candidate.dueDate === '2026-06-03')).toBe(false)
    expect(candidates.some((candidate) => candidate.phrase === 'end of this month' && candidate.dueDate === '2026-05-27')).toBe(false)
    expect(candidates.some((candidate) => candidate.phrase === 'on the 3rd')).toBe(false)
  })

  it('generates a scenario, domain, and category for atom output prompts', () => {
    expect(generatedAtomScenario(scenarios, domains, categories, scripted(0, 0.2, 0.5))).toEqual({
      scenario: 'making a build-versus-buy decision',
      domain: 'developer tooling',
      category: 'review task',
    })
  })

  it('checks generated input for the exact selected due date phrase', () => {
    expect(inputContainsDueDatePhrase('Alex can finish this by end of next week.', 'end of next week')).toBe(true)
    expect(inputContainsDueDatePhrase('Alex can finish this by June 3.', 'end of next week')).toBe(false)
  })

  it('validates that atom output contains exactly one task and the requested due date', () => {
    expect(isValidGeneratedAtom([
      'title: Decide database',
      'assignees: []',
      'dueDate: "2026-05-20"',
      'urgent: false',
    ].join('\n'), '2026-05-20')).toBe(true)
    expect(isValidGeneratedAtom('[]', '2026-05-20')).toBe(false)
  })

  it('canonicalizes fenced YAML-ish atom arrays into a single object', () => {
    const output = canonicalAtomOutput([
      '```yaml',
      '[',
      '  {',
      '    title: "Evaluate Cloud Providers for New Project",',
      '    assignees:',
      '      - person_susie,',
      '    dueDate: "2026-05-27",',
      '    urgent: false',
      '  }',
      ']',
      '```',
    ].join('\n'))

    expect(output).toContain('title: Evaluate Cloud Providers for New Project')
    expect(output).not.toMatch(/^- /)
    expect(output).not.toContain('[')
    expect(isValidGeneratedAtom(output, '2026-05-27')).toBe(true)
  })

  it('preserves the model due date so validation can catch mismatches', () => {
    const output = canonicalAtomOutput([
      'title: Evaluate Cloud Providers for New Project',
      'assignees:',
      '  - person_susie',
      'dueDate: "2026-05-19"',
      'urgent: false',
    ].join('\n'))

    expect(output).toContain("dueDate: '2026-05-19'")
    expect(output).not.toContain("dueDate: '2026-05-24'")
    expect(isValidGeneratedAtom(output, '2026-05-24')).toBe(false)
  })

  it('preserves model-generated due dates when code did not override one', () => {
    const output = canonicalAtomOutput([
      'title: Evaluate Cloud Providers for New Project',
      'assignees:',
      '  - person_susie',
      'dueDate: "2026-05-19"',
      'urgent: false',
    ].join('\n'))

    expect(output).toContain("dueDate: '2026-05-19'")
    expect(isValidGeneratedAtom(output, undefined)).toBe(false)
  })

  it('detects duplicate completed atom outputs after canonicalization', () => {
    const atoms = [{
      id: 1,
      status: 'complete' as const,
      output: [
        '- title: Evaluate Cloud Providers for New Project',
        '  assignees:',
        '    - person_susie',
        '  dueDate: 2026-05-27',
        '  urgent: false',
      ].join('\n'),
      input: 'Susie should evaluate cloud providers by May 27.',
    }]
    const duplicateOutput = [
      'title: Evaluate Cloud Providers for New Project',
      'assignees:',
      '  - person_susie',
      'dueDate: 2026-05-27',
      'urgent: false',
    ].join('\n')

    expect(duplicateAtomForOutput(atoms, duplicateOutput)?.id).toBe(1)
    expect(duplicateAtomForOutput(atoms, duplicateOutput, 1)).toBeUndefined()
  })

  it('composes selected atoms into one eval test case', () => {
    const testCase = composeTaskEvalTestCase(1, [{
      id: 7,
      output: '- title: Decide database\n  assignees: []\n  dueDate: 2026-05-20\n  urgent: false',
      input: 'Alex should decide the database next week.',
    }], ['We talked about lunch.', 'The room was quiet.'])

    expect(testCase.atomIds).toEqual([7])
    expect(testCase.output).toContain('Decide database')
    expect(testCase.input).toContain('We talked about lunch.')
    expect(testCase.input).toContain('Alex should decide')
  })

  it('limits empty test case selection to an explicit low-probability branch', () => {
    const atoms = [
      { id: 1, output: 'title: One\nassignees: []\nurgent: false', input: 'One' },
      { id: 2, output: 'title: Two\nassignees: []\nurgent: false', input: 'Two' },
      { id: 3, output: 'title: Three\nassignees: []\nurgent: false', input: 'Three' },
    ]
    expect(selectAtomsForTestCase(atoms, scripted(0.09), 3, true)).toHaveLength(0)

    expect(selectAtomsForTestCase(atoms, scripted(0.09, 0), 3, false)).toHaveLength(1)

    expect(selectAtomsForTestCase(atoms, scripted(0.65, 0, 0), 3, true)).toHaveLength(2)

  })

  it('selects unused atoms before reusing atoms for test cases', () => {
    const atoms = [
      { id: 1, output: 'title: One\nassignees: []\nurgent: false', input: 'One' },
      { id: 2, output: 'title: Two\nassignees: []\nurgent: false', input: 'Two' },
      { id: 3, output: 'title: Three\nassignees: []\nurgent: false', input: 'Three' },
    ]
    const usedAtomIds = new Set<number>([1, 2])

    expect(selectUnusedAtomsForTestCase(atoms, usedAtomIds, scripted(0.1, 0), 3, false).map((atom) => atom.id)).toEqual([3])
    expect(usedAtomIds).toEqual(new Set([1, 2, 3]))

    expect(selectUnusedAtomsForTestCase(atoms, usedAtomIds, scripted(0.1, 0), 3, false)).toHaveLength(1)

  })

  it('flags filler with task or deadline evidence', () => {
    expect(fillerLooksContaminated('Alex should review it by Friday.')).toBe(true)
    expect(fillerLooksContaminated('The coffee tasted unusually good.')).toBe(false)
  })
})
