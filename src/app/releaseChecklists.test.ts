// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { accessibilityChecklist, installerReleaseChecklist, recoveryCenterActions, visualBaselineScenarios } from './releaseChecklists'

describe('release checklists', () => {
  it('sources the app-level QA and recovery coverage expected by the Mac shell', () => {
    expect(visualBaselineScenarios).toContain('panel-width-wrapping-dark')
    expect(accessibilityChecklist.some((item) => item.includes('VoiceOver'))).toBe(true)
    expect(recoveryCenterActions.map((a) => a.label)).toContain('Export Diagnostics')
    expect(recoveryCenterActions.map((a) => a.commandId)).toContain('file.exportDiagnostics')
    expect(installerReleaseChecklist).toContain('notarization credentials available')
  })
})
