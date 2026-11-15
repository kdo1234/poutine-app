/** Dispatched on `window` after the vault commits an object change, so the LAN sync
 *  status shows pending changes at once (the native drivers push the commit themselves). */
export const VAULT_OBJECT_COMMITTED_EVENT = 'poutine:vault-object-committed'
/** Dispatched on `window` when the LAN auto-sync switch changes (`detail.enabled`
 *  carries the new value), so always-mounted listeners re-read it without polling. */
export const LAN_AUTO_SYNC_SETTINGS_CHANGED_EVENT = 'poutine:lan-auto-sync-settings-changed'
