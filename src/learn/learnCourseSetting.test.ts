// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { saveLearnCourseChoice } from './learnCourseSetting'

const { patchVaultSettings, logRuntimeError } = vi.hoisted(() => ({ patchVaultSettings: vi.fn(), logRuntimeError: vi.fn() }))
vi.mock('../services/vaultSettingsWrite', () => ({ patchVaultSettings }))
vi.mock('../services/logger', () => ({ logRuntimeError }))

const choice = '2026-11-01T10:00:00.000Z hardware'

describe('saveLearnCourseChoice', () => {
  beforeEach(() => {
    patchVaultSettings.mockReset().mockResolvedValue({})
    logRuntimeError.mockReset()
  })

  it.each([
    ['a vault gets only that field', '/vault', [['/vault', { learnCourseChoice: choice }]]],
    ['no root writes to no vault', '', []],
    ['the no-vault label is not a path', noVaultSelectedLabel, []],
  ])('%s', async (_name, root, calls) => {
    await saveLearnCourseChoice(root, choice)
    expect(patchVaultSettings.mock.calls).toEqual(calls)
  })

  it('a failed save leaves a trace and does not throw', async () => {
    const failure = new Error('disk full')
    patchVaultSettings.mockRejectedValueOnce(failure)
    await expect(saveLearnCourseChoice('/vault', choice)).resolves.toBeUndefined()
    expect(logRuntimeError).toHaveBeenCalledWith('learn.course_choice_save_failed', failure)
  })
})
