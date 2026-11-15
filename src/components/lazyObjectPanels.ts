import type { WorkspacePanel } from '../app/types'
import type { GenericSchemaPanelKind } from './GenericSchemaObjectPanel'
import { preloadableLazy, type PreloadableComponent } from './preloadableLazy'

/**
 * Object kind panels as separate chunks (U5 startup bundle budget). The registry in
 * `src/app/kindPanels.generated.ts, from [code] panel` maps kinds to these; `WorkspacePanelOutlet`
 * renders every object panel inside a Suspense boundary, and `preloadCommonObjectPanels`
 * warms the everyday kinds once the app is idle, after which they mount synchronously.
 */
export const CardObjectPanel = preloadableLazy('CardObjectPanel', async () => (await import('./CardObjectPanel')).CardObjectPanel)
export const ReportObjectPanel = preloadableLazy('ReportObjectPanel', async () => (await import('./ReportObjectPanel')).ReportObjectPanel)
export const RoutineObjectPanel = preloadableLazy('RoutineObjectPanel', async () => (await import('./RoutineObjectPanel')).RoutineObjectPanel)
export const SourceObjectPanel = preloadableLazy('SourceObjectPanel', async () => (await import('./SourceObjectPanel')).SourceObjectPanel)
export const NoteObjectPanel = preloadableLazy('NoteObjectPanel', async () => (await import('./NoteObjectPanel')).NoteObjectPanel)
export const PaperObjectPanel = preloadableLazy('PaperObjectPanel', async () => (await import('./PaperObjectPanel')).PaperObjectPanel)
export const PersonObjectPanel = preloadableLazy('PersonObjectPanel', async () => (await import('./PersonObjectPanel')).PersonObjectPanel)
export const ProjectObjectPanel = preloadableLazy('ProjectObjectPanel', async () => (await import('./ProjectObjectPanel')).ProjectObjectPanel)
export const TeamObjectPanel = preloadableLazy('TeamObjectPanel', async () => (await import('./TeamObjectPanel')).TeamObjectPanel)
export const TaskObjectPanel = preloadableLazy('TaskObjectPanel', async () => (await import('./TaskObjectPanel')).TaskObjectPanel)
export const TranscriptObjectPanel = preloadableLazy('TranscriptObjectPanel', async () => (await import('./TranscriptObjectPanel')).TranscriptObjectPanel)

const genericSchemaPanels: PreloadableComponent<never>[] = []

/**
 * The generic schema form for a generated kind, as its own chunk: a static
 * `makeGenericSchemaObjectPanel` import put the form, SchemaFieldInput and the pickers into the
 * startup bundle. Named GenericSchemaObjectPanel like the eager component it loads.
 */
export function lazyGenericSchemaObjectPanel<K extends GenericSchemaPanelKind>(kind: K) {
  const panel = preloadableLazy<{ panel: Extract<WorkspacePanel, { type: K }> }>('GenericSchemaObjectPanel', async () => (await import('./GenericSchemaObjectPanel')).makeGenericSchemaObjectPanel(kind))
  genericSchemaPanels.push(panel as PreloadableComponent<never>)
  return panel
}

export function preloadCommonObjectPanels() {
  // best-effort: object panels still load on first open
  for (const panel of [TaskObjectPanel, NoteObjectPanel, ProjectObjectPanel, PersonObjectPanel]) void panel.preload().catch(() => undefined)
}

/** Every lazy object panel (tests render the app synchronously after this). */
export function preloadAllObjectPanels() {
  return Promise.all([CardObjectPanel, ReportObjectPanel, RoutineObjectPanel, SourceObjectPanel, NoteObjectPanel, PaperObjectPanel, PersonObjectPanel, ProjectObjectPanel, TaskObjectPanel, TeamObjectPanel, TranscriptObjectPanel, ...genericSchemaPanels].map((panel) => panel.preload()))
}
