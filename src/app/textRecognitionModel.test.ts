import { describe, expect, it } from 'vitest'
import type { OllamaModelInventory } from '../services/aiCore'
import { agreementThresholdLabel, ocrModelState, ocrModelStateText, snapAgreementThreshold } from './textRecognitionModel'

const inventory = (names: string[], baseUrl = 'http://localhost:11434'): OllamaModelInventory => ({ baseUrl, installed: names.map((name) => ({ name, model: name })), loaded: [], checkedAt: '2026-06-01T12:00:00.000Z' })
const base = { model: 'qwen2.5vl:7b', baseUrl: 'http://localhost:11434', inventory: inventory(['qwen2.5vl:7b']), inventoryError: '' }

describe('ocrModelState', () => {
  it.each([
    ['installed', base, 'installed'],
    ['not installed', { ...base, inventory: inventory(['llama3.2:3b']) }, 'not-installed'],
    ['a :latest tag matches the bare name', { ...base, model: 'minicpm-v', inventory: inventory(['minicpm-v:latest']) }, 'installed'],
    ['Ollama did not answer', { ...base, inventory: null, inventoryError: 'connect ECONNREFUSED' }, 'not-running'],
    ['no answer yet', { ...base, inventory: null }, 'checking'],
    ['an inventory of another Ollama host', { ...base, inventory: inventory(['qwen2.5vl:7b'], 'http://192.168.1.9:11434') }, 'checking'],
    ['an empty model name', { ...base, model: ' ' }, 'no-model'],
  ])('%s', (_name, input, expected) => {
    expect(ocrModelState(input)).toBe(expected)
  })

  it('says each state in a sentence', () => {
    expect(ocrModelStateText('not-running', 'm')).toMatch(/not running/u)
    expect(ocrModelStateText('installed', 'm')).toBe('m is installed.')
  })
})

describe('snapAgreementThreshold', () => {
  it.each([[0.3, 0.5], [0.97, 0.95], [0.72, 0.7], [Number.NaN, 0.7]])('%s -> %s', (value, expected) => {
    expect(snapAgreementThreshold(value)).toBe(expected)
  })
})

describe('agreementThresholdLabel', () => {
  it('shows two decimals', () => {
    expect(agreementThresholdLabel(0.7)).toBe('0.70')
  })
})
