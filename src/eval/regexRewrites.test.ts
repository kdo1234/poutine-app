import { describe, expect, it } from 'vitest'
import { candidateSections, parseExtractorPromptCandidates, parseTaskTitleMatchHints } from './taskEvalHelpers'
import { parseTaskEvalTomlObject } from './taskEvalToml'
import { braceLinesRemoved, doubleListMarkerParts, firstCloseBracketRemoved, inlineSequenceParts, yamlArrayFromModelText } from './taskSuggestionParsing'

function samples(alphabet: string[], count: number, maxLength: number): string[] {
  let seed = 0x1b873593
  const next = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 0x100000000
  }
  return Array.from({ length: count }, () => Array.from({ length: Math.floor(next() * maxLength) }, () => alphabet[Math.floor(next() * alphabet.length)]).join(''))
}

function linear(run: () => void) {
  const started = performance.now()
  run()
  expect(performance.now() - started).toBeLessThan(500)
}

describe('rewritten eval regexes keep their matches', () => {
  it('extractor prompt sections', () => {
    const alphabet = ['Patch:', 'Changes:', 'Prompt:', 'Full prompt:', 'Strategy:', 'Mode:', ' ', '\n', 'x', 'y z']
    for (const input of samples(alphabet, 6000, 9)) {
      const raw = input.trim()
      const promptMatch = raw.match(/(?:^|\n)\s*(?:Full prompt|Prompt)\s*:\s*([\s\S]*)$/i)
      if (!promptMatch) continue
      const patchMatch = raw.match(/(?:^|\n)\s*(?:Patch summary|Patch|Changes?)\s*:\s*([\s\S]*?)(?=\n\s*(?:Full prompt|Prompt)\s*:|$)/i)
      const strategyMatch = raw.match(/(?:^|\n)\s*(?:Strategy|Mode)\s*:\s*([^\n]+)/i)
      const [actual] = parseExtractorPromptCandidates(raw, 'FALLBACK', 1)
      expect(actual, JSON.stringify(raw)).toEqual({
        strategy: (strategyMatch?.[1] ?? 'candidate 1').trim(),
        promptPatch: (patchMatch?.[1] ?? '').trim(),
        extractorPrompt: (promptMatch[1] ?? '').trim() || 'FALLBACK',
      })
    }
    linear(() => parseExtractorPromptCandidates(`${' '.repeat(200_000)}Prompt: x`, 'F', 1))
    linear(() => parseExtractorPromptCandidates(`Patch:${'\n '.repeat(100_000)}Prompt: x`, 'F', 1))
  })

  it('title match hints inside prose', () => {
    const json = '{"titleMatches":[{"expectedIndex":0,"actualIndex":1,"score":0.5}]}'
    expect(parseTaskTitleMatchHints(`Here { you go }: ${json} thanks }`)).toEqual([])
    expect(parseTaskTitleMatchHints(`note ${json}`)).toEqual([{ expectedIndex: 0, actualIndex: 1, score: 0.5 }])
    expect(parseTaskTitleMatchHints(json)).toEqual([{ expectedIndex: 0, actualIndex: 1, score: 0.5 }])
    linear(() => parseTaskTitleMatchHints('{'.repeat(200_000)))
  })

  it('YAML syntax detection and fenced YAML', () => {
    for (const input of samples(['format', ':', ' ', '\n', 'x', '= "toml"'], 4000, 8)) {
      const trimmedStart = input.trimStart()
      if (trimmedStart.startsWith('{')) continue
      const hasFormatLine = /^\s*format\s*:/m.test(input)
      const result = parseTaskEvalTomlObject(input)
      if (hasFormatLine) expect(result.issues[0], JSON.stringify(input)).toContain('YAML syntax is not supported')
      else expect(result.issues[0] ?? '', JSON.stringify(input)).not.toContain('YAML syntax is not supported')
    }
    const old = (text: string) => (text.match(/```(?:ya?ml)?\s*([\s\S]*?)```/i)?.[1] ?? text).trim()
    for (const input of samples(['```', 'yaml', ' ', '\n', 'a: 1'], 4000, 8)) expect(yamlArrayFromModelText(input), JSON.stringify(input)).toBe(old(input))
    linear(() => parseTaskEvalTomlObject(' '.repeat(200_000)))
    linear(() => yamlArrayFromModelText(`\`\`\`${' '.repeat(200_000)}`))
  })

  it('candidate sections', () => {
    const old = /(?:^|\n)\s{0,3}#{1,6}\s*Candidate\s+(\d+)[^\n]*\n([\s\S]*?)(?=\n\s{0,3}#{1,6}\s*Candidate\s+\d+[^\n]*\n|$)/gi
    for (const input of samples(['## Candidate 1', '# candidate 22 x', '\n', ' ', '\t', '\r', '#', '####', 'body', 'Candidate', '7', '\u2028'], 20000, 10)) {
      expect(candidateSections(input), JSON.stringify(input)).toEqual([...input.matchAll(old)].map((match) => match[2] ?? ''))
    }
    linear(() => candidateSections(`## Candidate 1\n${'\n## Candidate'.repeat(40_000)}`))
    linear(() => candidateSections(`\n#${' '.repeat(100_000)}Candidate${' '.repeat(100_000)}x`))
  })

  it('YAML-ish array repairs', () => {
    const alphabet = ['{', '}', ']', ',', ' ', '\t', '\n', '\r', '\u2028', 'a', '- ', '-', 'key:', 'x y']
    for (const input of samples(alphabet, 10000, 9)) {
      const show = JSON.stringify(input)
      expect(firstCloseBracketRemoved(input), show).toBe(input.replace(/\s*\]\s*$/m, ''))
      expect(braceLinesRemoved(input, '{'), show).toBe(input.replace(/^\s*\{\s*$/gm, ''))
      expect(braceLinesRemoved(input, '}'), show).toBe(input.replace(/^\s*\}\s*,?\s*$/gm, ''))
      const doubled = /^(\s*)-\s+-\s+(.+)$/.exec(input)
      expect(doubleListMarkerParts(input), show).toEqual(doubled ? [doubled[1], doubled[2]] : null)
      const sequence = /^(\s*)([A-Za-z][\w-]*)\s*:\s*-\s+(.+)$/.exec(input)
      expect(inlineSequenceParts(input), show).toEqual(sequence ? [sequence[1], sequence[2], sequence[3]] : null)
    }
    linear(() => firstCloseBracketRemoved(`]${' '.repeat(100_000)}x]`.repeat(2)))
    linear(() => braceLinesRemoved(`\n${' '.repeat(100_000)}{${' '.repeat(100_000)}x`, '{'))
    linear(() => braceLinesRemoved(`}${' '.repeat(100_000)},${' '.repeat(100_000)}x`, '}'))
    linear(() => doubleListMarkerParts(`- - a${' '.repeat(200_000)}\r`))
  })
})
