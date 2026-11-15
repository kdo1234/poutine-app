// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { reportAppHooks, type ReportHookContext } from './report.app'
import { reportSaveHooks } from './report.save'

const factory = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('../orchestrators/reportOrchestrators', () => ({
  makeReportOrchestrators: () => ({ reportCreateFromButton: factory.create }),
}))

describe('report app hooks', () => {
  it('exposes the save hooks', () => expect(reportAppHooks.isValid).toBe(reportSaveHooks.isValid))
})

describe('report createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    reportAppHooks.createObject(options, {} as ReportHookContext)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
})
