import { expect, it } from 'vitest'
import { readSetting } from '../src/domain/settings/readSetting'
import { renderTextPng } from '../src/test/renderTextPng'
import { allowSocketDial } from '../src/test/socketGuard'
import { describeOptIn } from '../src/test/skipPolicy'
import { ollamaPageReader } from './ollamaPageOcr'

/**
 * A live Ollama reading of a rendered page (CAM-5, D7): it runs only when this Mac's Ollama has the
 * configured model (`ocrOllamaModel`, default qwen2.5vl:7b) and it takes images; else it skips and
 * says why. Slow (a 7B vision model): scripts/lib/slowTests.mjs.
 */
const model = readSetting(null, 'ocrOllamaModel')
// The probe and the reading dial this Mac's Ollama; without the opt-in the socket guard refused the
// probe, so the test always skipped even with the model installed.
const ollamaAddresses = ['localhost:11434', '127.0.0.1:11434']
for (const address of ollamaAddresses) allowSocketDial(address)
const reader = await ollamaPageReader({}).catch(() => null)

describeOptIn(reader !== null, `live Ollama OCR runs when this Mac's Ollama has ${model} with vision (ollama pull ${model})`)('live Ollama OCR of a rendered page', () => {
  it('the configured model reads the words on the page', async () => {
    for (const address of ollamaAddresses) allowSocketDial(address)
    const page = await reader?.recognize(renderTextPng(['INVOICE 42', 'PURPLE FOX JUMPS', 'TOTAL DUE 58']))
    expect(page?.engine).toBe(`ollama:${model}`)
    const text = (page?.text ?? '').toLowerCase()
    for (const word of ['invoice', '42', 'purple', 'fox', 'jumps', 'total', 'due', '58']) expect(text).toContain(word)
  })
})
