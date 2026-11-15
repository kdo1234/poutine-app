// The renderer cancels every unload in its beforeunload listener (it flushes unsaved data,
// src/app/useAppShellSideEffects.ts). For an Electron window a cancelled unload means
// "don't close", so a quit (Cmd-Q, Dock/menu-bar Quit, logout, SIGTERM) stopped after
// main's own flush with the window open and the app still running. Main flushes every
// window before it quits (before-quit → flushAllRendererUnsavedData), so while quitting
// the renderer's veto is ignored and the window closes.
type UnloadGuardContents = {
  on(event: 'will-prevent-unload', listener: (event: { preventDefault(): void }) => void): unknown
}

export function allowUnloadWhileQuitting(contents: UnloadGuardContents, isQuitting: () => boolean) {
  contents.on('will-prevent-unload', (event) => {
    // preventDefault here means "ignore the page's beforeunload veto and unload anyway".
    if (isQuitting()) event.preventDefault()
  })
}
