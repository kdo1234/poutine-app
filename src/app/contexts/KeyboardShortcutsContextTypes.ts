/**
 * The KeyboardShortcutsContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
/**
 * Combined KeyboardShortcuts API exposed to consumers. The provider owns the
 * global keydown effect — its API is currently empty since it only installs
 * the listener.
 */
export type KeyboardShortcutsApi = Record<string, never>
