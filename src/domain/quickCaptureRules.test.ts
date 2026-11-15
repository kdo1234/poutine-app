import { describe, expect, it } from 'vitest'

import { quickCaptureRules, type QuickCaptureMode, type QuickCaptureObjectKind } from './quickCaptureRules.generated'

describe('quickCaptureRules', () => {
  it('gives every note and task a title fallback for each capture mode (text, voice)', () => {
    const objectKinds = Object.keys(quickCaptureRules.objectKinds) as QuickCaptureObjectKind[]
    const modes = Object.keys(quickCaptureRules.modes) as QuickCaptureMode[]

    expect(objectKinds).toEqual(expect.arrayContaining(['note', 'task']))
    expect(modes).toEqual(['text', 'voice'])
    for (const objectKind of objectKinds) {
      for (const mode of modes) {
        expect(quickCaptureRules.objectKinds[objectKind].titleFallbacks[mode]).toBeTruthy()
      }
    }
    // No test-only photo mode or action matrix: the intents and widgets are Swift App Intents.
    expect(quickCaptureRules).not.toHaveProperty('actions')
  })

  it('keeps shared app-group and inbox project defaults in the rule package', () => {
    expect(quickCaptureRules.appGroupId).toBe('group.app.poutine.mobile')
    expect(quickCaptureRules).not.toHaveProperty('metadataDirectory')
    expect(quickCaptureRules).not.toHaveProperty('metadataFormat')
    expect(quickCaptureRules).not.toHaveProperty('statuses')
    expect(quickCaptureRules.objectKinds.note.defaults.projectId).toBe('project_inbox')
    expect(quickCaptureRules.objectKinds.task.defaults.projectId).toBe('project_inbox')
  })

  it('makes a voice or typed capture a task by default', () => {
    expect(quickCaptureRules.defaultObjectKind).toBe('task')
    expect(Object.keys(quickCaptureRules.objectKinds)).toContain(quickCaptureRules.defaultObjectKind)
  })
})
