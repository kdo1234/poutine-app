/** One registry action as a surface module (src/menu/<surface>.gen.ts) lists it (M1, HUB4). */
export type MenuActionDefinition = {
  readonly id: string
  readonly label: string
  /** The label while the action's state is on (an expanded panel shows "Restore panel size"). */
  readonly activeLabel?: string
  readonly icon?: string
  readonly activeIcon?: string
  readonly group: string
  /** The shortcut hint, an Electron accelerator: the generator copies the command's key from the shortcuts registry. */
  readonly shortcut?: string
  /** The app command (src/app/commandDefinitions.ts) that runs the same action. */
  readonly command?: string
  readonly platform: 'all' | 'desktop' | 'phone'
  readonly disabledReason?: string
}

/** One key of the shortcuts registry (S1) as a scope module (src/menu/<family>Shortcuts.gen.ts) lists it. */
export type ShortcutDefinition = {
  readonly id: string
  /** Electron accelerators; the first is the one menus and hints show. */
  readonly keys: readonly string[]
  readonly scope: 'app' | 'global' | 'menu' | 'editor:note' | 'editor:code' | 'panel:browser' | 'panel:flashcards' | 'panel:chat' | 'system'
  /** A note editor key the editor library runs (the tooltip only shows it). */
  readonly handler?: 'editor'
  /** Who owns a system key. */
  readonly owner?: 'role' | 'os' | 'services' | 'developer'
  /** A system key that still runs while a modal holds the app's keys (KF1). */
  readonly whileModal?: boolean
}
