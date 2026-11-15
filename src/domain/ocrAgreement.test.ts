import { describe, expect, it } from 'vitest'
import { choosePageReading, enginesDisagreeReason, ocrMarkdownPlainText, ocrTextSimilarity } from './ocrAgreement'
import type { OcrRun } from './ocrTypes'

const visionText = 'Invoice 42\nThe quick brown fox jumps over the lazy dog.\nTotal due: 120 EUR'

describe('ocrTextSimilarity', () => {
  it.each([
    ['identical texts', visionText, visionText, 1],
    ['the same words with Markdown, case and punctuation', visionText, '# Invoice 42\n\n**The quick brown fox** jumps over the *lazy* dog\n\n- Total due 120 eur', 1],
    ['two empty texts', '', '  \n', 1],
    ['one empty text', visionText, '', 0],
  ])('%s', (_name, left, right, expected) => {
    expect(ocrTextSimilarity(left, right)).toBe(expected)
  })

  it('a one-word typo stays close', () => {
    const typo = visionText.replace('brown', 'brovn')
    expect(ocrTextSimilarity(visionText, typo)).toBeCloseTo(1 - 1 / 15, 5)
  })

  it('reordered lines lose agreement by the words moved', () => {
    const reordered = 'Total due: 120 EUR\nInvoice 42\nThe quick brown fox jumps over the lazy dog.'
    const similarity = ocrTextSimilarity(visionText, reordered)
    expect(similarity).toBeGreaterThan(0.4)
    expect(similarity).toBeLessThan(1)
  })

  it('unrelated texts are far apart', () => {
    expect(ocrTextSimilarity(visionText, 'Meeting notes from Tuesday about the garden fence')).toBeLessThan(0.2)
  })
})

describe('ocrTextSimilarity input cap', () => {
  it('compares at most the first ocrComparisonWordCap words of each reading, so a crafted runs file cannot freeze main', () => {
    const words = (count: number, word: string) => Array.from({ length: count }, (_, index) => `${word}${index}`).join(' ')
    const same = words(20_000, 'w')
    // Differ only after the first 20 000 words: past the cap, so the readings agree.
    expect(ocrTextSimilarity(`${same} ${words(20_000, 'a')}`, `${same} ${words(20_000, 'b')}`)).toBe(1)
  })
})

describe('ocrMarkdownPlainText', () => {
  it('keeps the lines and drops the syntax and table rules', () => {
    expect(ocrMarkdownPlainText('# Title\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n- **one**\n1. [two](https://x.test)')).toBe('Title\n\na b\n1 2\n\none\ntwo')
  })
})

const run = (engine: OcrRun['engine'], text: string): OcrRun => ({ engine, text, markdown: text, blocks: [], at: '2026-11-12T10:00:00.000Z' })

describe('choosePageReading', () => {
  it.each([
    ['no runs', [], null],
    ['Vision only', [run('apple-vision', visionText)], { runIndex: 0 }],
    ['Ollama only', [run('ollama:qwen2.5vl:7b', visionText)], { runIndex: 0 }],
    ['Ollama agrees', [run('apple-vision', visionText), run('ollama:qwen2.5vl:7b', visionText.replace('brown', 'brovn'))], { runIndex: 1 }],
    ['Ollama disagrees', [run('apple-vision', visionText), run('ollama:qwen2.5vl:7b', 'Something else entirely')], { runIndex: 0, review: enginesDisagreeReason }],
    ['the newest of each engine', [run('apple-vision', 'old'), run('ollama:m', visionText), run('apple-vision', visionText)], { runIndex: 1 }],
  ])('%s', (_name, runs, expected) => {
    expect(choosePageReading(runs, 0.7)).toEqual(expected)
  })

  it('the threshold decides', () => {
    const runs = [run('apple-vision', 'a b c d'), run('ollama:m', 'a b c x')]
    expect(choosePageReading(runs, 0.75)).toEqual({ runIndex: 1 })
    expect(choosePageReading(runs, 0.8)?.review).toBe(enginesDisagreeReason)
  })
})
