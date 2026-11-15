importScripts('shared.js')

const { DEFAULT_POUTINE_PORT, EXTENSION_VERSION, api, sessionStorage, browserKind, extensionApiCall, normalizePort, poutineHeaders, storageGet } = PoutineClipper

async function configuredPort() {
  const settings = await storageGet({ poutinePort: DEFAULT_POUTINE_PORT })
  return normalizePort(settings.poutinePort)
}

async function postJson(path, payload) {
  try {
    const port = await configuredPort()
    await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: await poutineHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(payload),
    })
  } catch {
    // Poutine may not be running yet. The popup reports connection failures to the user.
  }
}

api.runtime.onInstalled.addListener(() => {
  api.contextMenus.create({
    id: 'clip-selection-to-poutine',
    title: 'Create Poutine note from selection',
    contexts: ['selection'],
  })
  void postJson('/api/extension/heartbeat', { browser: browserKind(), version: EXTENSION_VERSION })
})

api.runtime.onStartup?.addListener(() => {
  void postJson('/api/extension/heartbeat', { browser: browserKind(), version: EXTENSION_VERSION })
})

api.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'clip-selection-to-poutine') return
  const excerpt = info.selectionText ?? ''
  void extensionApiCall(sessionStorage, 'set', [{
    pendingPoutineClip: {
      excerpt,
      tabId: tab?.id,
      windowId: tab?.windowId,
      title: tab?.title ?? '',
      url: tab?.url ?? '',
    },
  }])
    .then(() => extensionApiCall(api.tabs, 'create', [{ url: api.runtime.getURL('popup.html?context=selection') }]))
    .catch(() => undefined)
})
