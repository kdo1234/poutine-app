import { preloadableLazy } from './preloadableLazy'

/**
 * Workspace panels that are not needed for first paint load as separate chunks (U5 startup
 * bundle budget, `tests/perf/bundleBudget.perf.test.ts`): chat (assistant-ui + markdown
 * pipeline), utility panels (Settings, Sync, Learn + KaTeX, Guides, …), the browser, eval
 * and raw-file panels, the first-run welcome panel, the study (Learn) object panel, and the day (date) panel with
 * its calendar. `WorkspacePanelOutlet` renders
 * them inside `<Suspense>` with the shared `ProgressIndicator`; `preloadCommonWorkspacePanels`
 * warms chat and utility panels once the app is idle, after which they mount synchronously.
 */
export const ChatPanel = preloadableLazy('ChatPanel', async () => (await import('./panels/ChatPanel')).ChatPanel)
export const UtilityPanel = preloadableLazy('UtilityPanel', async () => (await import('./panels/UtilityPanel')).UtilityPanel)
export const BrowserPanel = preloadableLazy('BrowserPanel', async () => (await import('./panels/BrowserPanel')).BrowserPanel)
export const EvalPanel = preloadableLazy('EvalPanel', async () => (await import('./panels/EvalPanel')).EvalPanel)
export const ReportComparePanel = preloadableLazy('ReportComparePanel', async () => (await import('./panels/ReportComparePanel')).ReportComparePanel)
export const RawPanel = preloadableLazy('RawPanel', async () => (await import('./panels/RawPanel')).RawPanel)
/** First-run setup: shown once per vault, not on a normal launch. */
export const WelcomePanel = preloadableLazy('WelcomePanel', async () => (await import('./panels/WelcomePanel')).WelcomePanel)
/** A day's agenda (opened from the calendar or a date link; carries the calendar model). */
export const DatePanel = preloadableLazy('DatePanel', async () => (await import('./panels/DatePanel')).DatePanel)
/** The study kind's Learn concept page (Learn components + KaTeX). */
export const StudyObjectPanel = preloadableLazy('StudyObjectPanel', async () => (await import('./StudyObjectPanel')).StudyObjectPanel)

export function preloadCommonWorkspacePanels() {
  // best-effort: workspace panels still load on first open
  for (const panel of [ChatPanel, UtilityPanel, DatePanel]) void panel.preload().catch(() => undefined)
}

/** Every lazy workspace panel (tests render the app synchronously after this). */
export function preloadAllWorkspacePanels() {
  return Promise.all([ChatPanel, UtilityPanel, BrowserPanel, EvalPanel, RawPanel, WelcomePanel, DatePanel, StudyObjectPanel].map((panel) => panel.preload()))
}
