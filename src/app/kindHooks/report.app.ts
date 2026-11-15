// Report's app-layer hooks. Names only report (KIND-2).
import type { LayerHooks } from './kindHooks'
import { reportSaveHooks, type ReportSaveHookContext } from './report.save'
import { makeReportOrchestrators, type ReportOrchestratorContext } from '../orchestrators/reportOrchestrators'

export type ReportHookContext = ReportOrchestratorContext & ReportSaveHookContext

export const reportAppHooks = {
  ...reportSaveHooks,
  createObject: (options, ctx) => makeReportOrchestrators(ctx).reportCreateFromButton(options),
} satisfies LayerHooks<'app', 'report'>
