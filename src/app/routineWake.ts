/**
 * Routine catch-up on wake: calls `onWake` when the Mac resumes from sleep
 * (desktop power event) or the app returns to the foreground (mobile, where
 * the web view is suspended in the background). The routine then ticks at
 * once instead of waiting for its next 60-second interval.
 */
export function subscribeRoutineWake(onWake: () => void): () => void {
  const unsubscribePower = window.poutine?.onPowerEvent?.((event) => {
    if (event.type === 'resume') onWake()
  })
  const onVisibility = () => {
    if (document.visibilityState === 'visible') onWake()
  }
  document.addEventListener('visibilitychange', onVisibility)
  return () => {
    unsubscribePower?.()
    document.removeEventListener('visibilitychange', onVisibility)
  }
}
