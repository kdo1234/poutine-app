import type { CommandDefinition } from '../src/app/commandDefinitions'
import type { GlobalShortcutStatus } from '../src/platform/hostIntegrationTypes'

/**
 * Main's system-wide shortcuts. Quick Entry everywhere; "Send to Inbox" on the Mac only
 * (APP-3, PORT-1): a global shortcut leaves the app the user is in frontmost, so its selection
 * is the one captured (a Poutine menu item would make Poutine frontmost first).
 */
export type GlobalShortcutDeps = {
  platform: NodeJS.Platform
  commands: readonly Pick<CommandDefinition, 'id' | 'label' | 'accelerator'>[]
  register(accelerator: string, callback: () => void): boolean
  quickEntry: () => void
  sendToInbox: () => void
  log?(event: string, details: Record<string, unknown>): void
}

/** Each global shortcut with whether it registered; main keeps it and Settings reads it. */
export function registerPoutineGlobalShortcuts(deps: GlobalShortcutDeps) {
  const accelerator = (id: CommandDefinition['id']) => deps.commands.find((command) => command.id === id)?.accelerator
  const status: GlobalShortcutStatus[] = []
  const add = (id: CommandDefinition['id'], callback: () => void) => {
    const command = deps.commands.find((candidate) => candidate.id === id)
    const keys = accelerator(id)
    if (!command || !keys) return
    const registered = deps.register(keys, callback)
    status.push({ id, label: command.label, accelerator: keys, registered })
    if (!registered) deps.log?.('app.global_shortcut_unavailable', { id, accelerator: keys })
  }
  add('quickEntry.open', deps.quickEntry)
  if (deps.platform === 'darwin') add('inbox.captureSelection', deps.sendToInbox)
  return status
}
