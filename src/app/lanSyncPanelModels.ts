/**
 * LAN sync panel models — sibling to {@link ./syncPanelModels}.
 *
 * The event-formatting, device-merging, reachability, and diagnostics helpers
 * are transport-neutral, so the LAN panel reuses them directly. Re-exported
 * here so LAN UI code imports from a LAN-named module.
 */
export * from './syncPanelModels'
