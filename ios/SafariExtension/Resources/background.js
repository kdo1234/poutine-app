// Poutine Safari Extension — background service worker
// Receives clip requests from popup.js and forwards them to the native
// handler, which writes them to Poutine's capture outbox. The reply goes back
// to the popup so it only says "Saved" when the clip really is saved.

async function sendToNative(payload) {
  const response = await browser.runtime.sendNativeMessage('app.poutine.mobile', payload)
  if (response?.error) throw new Error(response.error)
  return response
}

// Clips that could not reach the native handler are kept and retried with the next clip.
async function flushPendingClips() {
  const pending = await browser.storage.local.get('pendingClips').then((r) => r.pendingClips ?? [])
  if (!pending.length) return
  const remaining = []
  for (const clip of pending) {
    try {
      await sendToNative(clip)
    } catch (_) {
      remaining.push(clip)
    }
  }
  await browser.storage.local.set({ pendingClips: remaining })
}

browser.runtime.onMessage.addListener(async (message) => {
  if (message?.type !== 'clip') return undefined

  const payload = { ...(message.payload ?? {}), clipId: message.payload?.clipId || crypto.randomUUID() }
  await flushPendingClips().catch((err) => {
    console.error('[Poutine] Pending clips could not be flushed:', err)
  })
  try {
    await sendToNative(payload)
    return { ok: true }
  } catch (err) {
    console.error('[Poutine] Native message failed:', err)
    const pending = await browser.storage.local.get('pendingClips').then((r) => r.pendingClips ?? [])
    pending.push({ ...payload, pendingAt: new Date().toISOString() })
    await browser.storage.local.set({ pendingClips: pending })
    return { ok: false, queued: true, error: err instanceof Error ? err.message : String(err) }
  }
})
