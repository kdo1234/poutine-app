// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { kindSaveFields } from '../orchestrators/kindSave'

const expected: SaveFieldSpec[] = [
  { key: 'name', type: 'text' },
  { key: 'cron', type: 'text', trim: true },
  { key: 'enabled', type: 'boolean' },
  { key: 'actionType', type: 'text' },
  { key: 'prompt', type: 'text', whenEmpty: 'absent' },
  { key: 'modelProvider', type: 'text', trim: true, whenEmpty: 'absent' },
  { key: 'model', type: 'text', trim: true, whenEmpty: 'absent' },
  { key: 'modelBaseUrl', type: 'text', trim: true, whenEmpty: 'absent' },
  { key: 'runsOnDeviceId', type: 'text', trim: true, whenEmpty: 'absent' },
  { key: 'writeApproval', type: 'text', whenEmpty: 'keep' },
  { key: 'missedRun', type: 'text', whenEmpty: 'keep' },
  { key: 'reads', type: 'list', items: 'strings' },
  { key: 'runRequestedAt', type: 'text', trim: true, whenEmpty: 'keep' },
]

// The old and new bytes are compared in ../orchestrators/kindSave.test.ts.
describe('routine save fields', () => {
  it('the generated fields are the hand list', () => expect(kindSaveFields('routine')).toEqual(expected))
})
