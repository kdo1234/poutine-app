/**
 * Chat ▸ Attach Files… (⇧⌘A): the command and the composers that answer it. Each mounted chat
 * composer registers a runner; the command runs the one that holds focus, else the one last
 * registered (the newest chat panel). The app command runner reaches it from the menu, the
 * palette and the window key path.
 */
type ChatAttachRunner = { contains: (element: Element | null) => boolean; run: () => void }

const runners: ChatAttachRunner[] = []

export function registerChatAttachRunner(runner: ChatAttachRunner): () => void {
  runners.push(runner)
  return () => {
    const index = runners.indexOf(runner)
    if (index >= 0) runners.splice(index, 1)
  }
}

/** False when no chat composer is mounted, so the key goes on. */
export function runChatAttachFiles(active: Element | null = typeof document === 'undefined' ? null : document.activeElement): boolean {
  const target = runners.find((runner) => runner.contains(active)) ?? runners.at(-1)
  target?.run()
  return Boolean(target)
}
