/** Next frame, or a microtask where the host has no requestAnimationFrame (CH14: no zero-delay timer). */
export function requestFrame(callback: (time: number) => void): number {
  const request = globalThis.requestAnimationFrame
  if (typeof request === 'function') return request.call(globalThis, callback)
  queueMicrotask(() => callback(globalThis.performance?.now() ?? 0))
  return 0
}

/** Cancels a frame from requestFrame. The microtask fallback id (0) cannot be cancelled. */
export function cancelFrame(id: number): void {
  globalThis.cancelAnimationFrame?.call(globalThis, id)
}
