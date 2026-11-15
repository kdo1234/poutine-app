import { corePlatformApi, platformMethod } from '../platform/platformApi'
import type { VaultSettings } from '../services/vaultSettings'
import { patchVaultSettings } from '../services/vaultSettingsWrite'

/** Shown while a vault is marked shared (docs/shared-vaults-design.md "Chats"). */
export const sharedVaultChatsNotice = 'Chats in this vault stay on the device that started them.'

const historyUnreadableMessage = "This vault's history couldn't be checked for chats, so it was not shared."
const historyHoldsChatsMessage = "This vault's history holds chats, and they would go to everyone with access. Use a new vault for sharing."

/** A vault marked shared keeps `chat/` out of this device's git (its own `.git/info/exclude`): called wherever vault settings load, so a flag synced in applies at once. A host without the call (no git of its own) has nothing to apply. */
export async function applySharedVaultChatPolicy(root: string, settings: Pick<VaultSettings, 'sharedVault'>): Promise<void> {
  if (settings.sharedVault !== true) return
  await corePlatformApi()?.keepChatsLocal(root)
}

/** Marks the vault shared at Connect. Refused when its history holds any chat file (that history would be pushed), and when that can't be told. Sets nothing on a refusal. */
export async function markVaultShared(root: string): Promise<{ marked: true } | { marked: false; message: string }> {
  const hasChats = platformMethod('vaultHistoryHasChats')
  if (!hasChats) return { marked: false, message: 'Sharing a vault with others is not available here.' }
  const [checked] = await Promise.allSettled([hasChats(root)])
  // A history that can't be read is refused like one that holds chats: nothing is set.
  if (checked.status === 'rejected') return { marked: false, message: historyUnreadableMessage }
  if (checked.value) return { marked: false, message: historyHoldsChatsMessage }
  await patchVaultSettings(root, { sharedVault: true })
  await applySharedVaultChatPolicy(root, { sharedVault: true })
  return { marked: true }
}
