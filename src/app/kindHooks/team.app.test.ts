// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { teamAppHooks } from './team.app'
import { teamSaveHooks } from './team.save'

describe('team app hooks', () => {
  it('exposes the save hooks', () => expect(teamAppHooks.isValid).toBe(teamSaveHooks.isValid))
})
