import { afterEach, describe, expect, it } from 'vitest'
import { defaultMobileMlxModelId } from '../config/appConfig'
import {
  aiTitlesNeedModelHint,
  deviceEditorModelId,
  deviceModelHereLabel,
  macHarnessDeviceOffer,
  macHarnessGenerationHint,
  noteDeviceModelStates,
  subscribeDeviceModelStates,
  deviceModelStatesSnapshot,
  resetDeviceEditorModelForTests,
} from './deviceEditorModel'
import type { ModelConfig } from './types'

const fourB = 'mlx-community/Qwen3.5-4B-4bit'
const twoB = defaultMobileMlxModelId
const harness: ModelConfig = { provider: 'claude-code', model: 'claude-code' }
const selectedTwoB: ModelConfig = { provider: 'mlx', model: twoB }
const selectedOther: ModelConfig = { provider: 'ollama', model: 'gemma4:12b' }

afterEach(() => {
  resetDeviceEditorModelForTests()
})

describe('deviceEditorModelId', () => {
  it('uses the resident model, else an installed one with the default first, and never a hidden download', () => {
    expect(deviceEditorModelId({ [fourB]: 'loaded', [twoB]: 'installed' })).toBe(fourB)
    expect(deviceEditorModelId({ [fourB]: 'installed', [twoB]: 'installed' })).toBe(twoB)
    expect(deviceEditorModelId({ [fourB]: 'installed' })).toBe(fourB)
    expect(deviceEditorModelId({ [twoB]: 'loading', [fourB]: 'installed' })).toBe(twoB)
    expect(deviceEditorModelId({ [twoB]: 'downloading', [fourB]: 'notInstalled' })).toBeNull()
    expect(deviceEditorModelId({})).toBeNull()
  })

  it('prefers the selected id when it is resident or installed', () => {
    expect(deviceEditorModelId({ [fourB]: 'installed', [twoB]: 'loaded' }, fourB)).toBe(fourB)
    expect(deviceEditorModelId({ [fourB]: 'downloading', [twoB]: 'installed' }, fourB)).toBe(twoB)
    expect(deviceEditorModelId({ [twoB]: 'installed' }, 'ollama-model')).toBe(twoB)
  })

  it('sorts two resident models by id', () => {
    expect(deviceEditorModelId({ [fourB]: 'loaded', [twoB]: 'loading' })).toBe(twoB)
  })
})

describe('mac harness device offer', () => {
  it('names the device model the editors use, and does not offer one while the list is loading', () => {
    noteDeviceModelStates([{ id: fourB, state: 'loaded' }, { id: twoB, state: 'installed' }])
    expect(macHarnessDeviceOffer(harness, selectedTwoB, true, 'ready')).toEqual({
      kind: 'switch',
      modelId: twoB,
      label: deviceModelHereLabel(twoB),
    })
    expect(deviceModelHereLabel(twoB)).toBe('Use Qwen3.5-2B-4bit here')
    const residentOffer = macHarnessDeviceOffer(harness, selectedOther, true, 'ready')
    expect(residentOffer).toEqual({ kind: 'switch', modelId: fourB, label: deviceModelHereLabel(fourB) })
    expect(macHarnessDeviceOffer(harness, selectedTwoB, true, 'loading')).toBeNull()
  })

  it('is the no-model hint when nothing is installed, and stays quiet off iOS and for a hosted model', () => {
    noteDeviceModelStates([])
    expect(macHarnessDeviceOffer(harness, selectedOther, true, 'unavailable')).toEqual({ kind: 'missing', hint: aiTitlesNeedModelHint })
    expect(macHarnessGenerationHint(harness, true)).toBe(aiTitlesNeedModelHint)
    expect(macHarnessGenerationHint({ provider: 'agent', model: 'poutine-agent-python' }, true)).toBe(aiTitlesNeedModelHint)
    expect(macHarnessDeviceOffer(harness, selectedOther, false, 'unavailable')).toBeNull()
    expect(macHarnessGenerationHint(harness, false)).toBe('')
    expect(macHarnessDeviceOffer({ provider: 'anthropic', model: 'claude-sonnet' }, selectedOther, true, 'unavailable')).toBeNull()
    expect(macHarnessGenerationHint({ provider: 'mlx', model: twoB }, true)).toBe('')
  })

  it('shows the hint on a send while the list is still loading and nothing is installed', () => {
    noteDeviceModelStates([])
    expect(macHarnessGenerationHint(harness, true)).toBe(aiTitlesNeedModelHint)
  })

  it('tells subscribers when the list changes and hands them a new snapshot', () => {
    const seen: number[] = []
    const unsubscribe = subscribeDeviceModelStates(() => seen.push(deviceModelStatesSnapshot().size))
    const before = deviceModelStatesSnapshot()
    noteDeviceModelStates([{ id: twoB, state: 'installed' }])
    expect(deviceModelStatesSnapshot()).not.toBe(before)
    unsubscribe()
    noteDeviceModelStates([])
    expect(seen).toEqual([1])
  })

  it('does not replace a send when a device model is installed', () => {
    noteDeviceModelStates([{ id: twoB, state: 'installed' }])
    expect(macHarnessGenerationHint(harness, true)).toBe('')
  })
})
