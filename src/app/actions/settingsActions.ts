import { type ActionRegistry, type ActionTarget } from './actionRegistry'

export interface SettingsActionHandlers {
  /** `settings.refresh-ollama`: re-reads the Ollama model inventory. */
  refreshOllama: () => Promise<void> | void
  /** `settings.reload-official-extractor`: re-reads the official task extractor setting. */
  reloadOfficialExtractor: () => Promise<void> | void
}

const noTarget: ActionTarget = { kind: 'none' }

/** Registers the one owner of every `settings.*` id (UI-2). */
export function registerSettingsActions(actions: ActionRegistry, handlers: SettingsActionHandlers): void {
  actions.register('settings.refresh-ollama', async () => { await handlers.refreshOllama() })
  actions.register('settings.reload-official-extractor', async () => { await handlers.reloadOfficialExtractor() })
}

/** Refreshes the Ollama model inventory through `settings.refresh-ollama`. A failure notifies once (UI-4). */
export async function refreshOllamaAction(actions: ActionRegistry): Promise<void> {
  await actions.run('settings.refresh-ollama', noTarget)
}

/** Reloads the official task extractor setting through `settings.reload-official-extractor`. A failure notifies once (UI-4). */
export async function reloadOfficialExtractorAction(actions: ActionRegistry): Promise<void> {
  await actions.run('settings.reload-official-extractor', noTarget)
}
