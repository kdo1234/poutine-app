const PoutineClipper = (() => {
  const DEFAULT_POUTINE_PORT = 48735
  const EXTENSION_VERSION = '0.1.17'
  // Poutine answers only requests that carry the pairing code it shows in Settings ▸ Browser Clipper.
  const PAIRING_HEADER = 'x-poutine-pairing-code'
  // Poutine takes clip requests up to 15 MB (electron/security.ts maxBrowserClipBodyBytes); a larger
  // clip is refused here, before it is sent, with the reason the app's 413 gives (D-SJ6).
  const MAX_CLIP_BODY_BYTES = 15 * 1000 * 1000
  const CLIP_TOO_LARGE_REASON = 'This clip is too large: Poutine takes clips up to 15 MB. Clip a selection or a smaller page.'
  const api = globalThis.browser ?? globalThis.chrome
  const sessionStorage = api.storage.session ?? api.storage.local
  const usesPromiseApi = Boolean(globalThis.browser && api === globalThis.browser)

  function extensionApiCall(target, method, args = []) {
    if (usesPromiseApi) return Promise.resolve(target[method](...args))
    return new Promise((resolve, reject) => {
      target[method](...args, (value) => {
        const message = api.runtime?.lastError?.message
        if (message) reject(new Error(message))
        else resolve(value)
      })
    })
  }

  function storageGet(keys) {
    return extensionApiCall(api.storage.local, 'get', [keys]).then((result) => result || {})
  }

  function storageSet(values) {
    return extensionApiCall(api.storage.local, 'set', [values]).then(() => undefined)
  }

  function normalizePort(value) {
    const port = Number(value)
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_POUTINE_PORT
  }

  function normalizePairingCode(value) {
    return typeof value === 'string' ? value.trim() : ''
  }

  /** Request headers for the local Poutine app: the stored pairing code plus `extra`. */
  async function poutineHeaders(extra = {}) {
    const settings = await storageGet({ poutinePairingCode: '' })
    const code = normalizePairingCode(settings.poutinePairingCode)
    return code ? { ...extra, [PAIRING_HEADER]: code } : { ...extra }
  }

  function browserKind() {
    return /Safari/i.test(navigator.userAgent) && !/Chrome|Chromium|Edg/i.test(navigator.userAgent) ? 'safari' : 'chrome'
  }

  function applyBrandIcon(brandIcon, theme = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') {
    brandIcon.src = theme === 'dark' ? 'icons/icon-dark.svg' : 'icons/icon.png'
  }

  return {
    DEFAULT_POUTINE_PORT,
    EXTENSION_VERSION,
    MAX_CLIP_BODY_BYTES,
    CLIP_TOO_LARGE_REASON,
    api,
    sessionStorage,
    extensionApiCall,
    storageGet,
    storageSet,
    normalizePort,
    normalizePairingCode,
    poutineHeaders,
    browserKind,
    applyBrandIcon,
  }
})()
