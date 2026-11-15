const SCREENSHOT_CAPTURE_OPTIONS = { format: 'png' }
const SCREENSHOT_FULL_MAX_EDGE = 700
const SCREENSHOT_THUMBNAIL_MAX_EDGE = 360
const SCREENSHOT_FULL_QUALITY = 0.82
const SCREENSHOT_THUMBNAIL_QUALITY = 0.76
const SCREENSHOT_MIME = 'image/webp'
const SCREENSHOT_FALLBACK_MIME = 'image/jpeg'
const { CLIP_TOO_LARGE_REASON, DEFAULT_POUTINE_PORT, EXTENSION_VERSION, MAX_CLIP_BODY_BYTES, api, sessionStorage, browserKind, extensionApiCall, normalizePort, poutineHeaders, storageGet, storageSet } = PoutineClipper

const status = document.querySelector('#status')
const markdownField = document.querySelector('#markdown')
const taskTitleField = document.querySelector('#task-title')
const urgentField = document.querySelector('#urgent')
const dueDateField = document.querySelector('#due-date')
const ownerField = document.querySelector('#owner')
const ownerOptions = document.querySelector('#owner-options')
const ownerError = document.querySelector('#owner-error')
const serverPortField = document.querySelector('#server-port')
const savePortDefaultField = document.querySelector('#save-port-default')
const brandIcon = document.querySelector('#brand-icon')
const saveButton = document.querySelector('#save')
const cancelButton = document.querySelector('#cancel')
const saveError = document.querySelector('#save-error')

let page = { title: '', url: '', excerpt: '', tabId: undefined, windowId: undefined }
let screenshot = { fullDataUrl: '', thumbnailDataUrl: '' }
// The task owner is a picked person id (KIND-3): `owner` is the pick, `ownerField` shows its
// label. Text typed and never picked stays visibly unresolved and blocks the save.
let owner = null
let ownerSearchTimer = 0
let ownerSearchSequence = 0
let poutinePort = DEFAULT_POUTINE_PORT
let saveInFlight = false

async function loadConfiguredPort() {
  const settings = await storageGet({ poutinePort: DEFAULT_POUTINE_PORT })
  poutinePort = normalizePort(settings.poutinePort)
  serverPortField.value = String(poutinePort)
  savePortDefaultField.checked = false
  applySystemTheme()
}

async function saveConfiguredPort() {
  poutinePort = normalizePort(serverPortField.value)
  serverPortField.value = String(poutinePort)
  if (savePortDefaultField.checked) await storageSet({ poutinePort })
  await loadStatus()
}

function resolvedSystemTheme() {
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applySystemTheme() {
  const resolved = resolvedSystemTheme()
  document.documentElement.dataset.theme = resolved
  brandIcon.src = resolved === 'dark' ? 'icons/icon-dark.svg' : 'icons/icon.png'
}

function poutineUrl(path) {
  return `http://127.0.0.1:${poutinePort}${path}`
}

function setStatus(message) {
  status.textContent = message
  status.hidden = !message
}

function setSaveError(message) {
  saveError.textContent = message
  saveError.hidden = !message
}

function escapeMarkdownLinkText(value) {
  return value.replace(/[[\]]/g, '\\$&')
}

function markdownForPage(input) {
  const title = input.title || 'Untitled page'
  // F11: a page without a URL gets its title, not an empty link.
  const lines = [input.url ? `[${escapeMarkdownLinkText(title)}](${input.url})` : title]
  if (input.excerpt) lines.push('', `> ${input.excerpt.replace(/\n/g, '\n> ')}`)
  return lines.join('\n')
}

function dataUrlToImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = reject
    image.src = dataUrl
  })
}

function scaledSize(width, height, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

async function compressScreenshot(dataUrl, maxEdge, quality) {
  const image = await dataUrlToImage(dataUrl)
  const size = scaledSize(image.naturalWidth || image.width, image.naturalHeight || image.height, maxEdge)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')
  context.drawImage(image, 0, 0, size.width, size.height)
  const compressed = canvas.toDataURL(SCREENSHOT_MIME, quality)
  return compressed.startsWith(`data:${SCREENSHOT_MIME};`) ? compressed : canvas.toDataURL(SCREENSHOT_FALLBACK_MIME, quality)
}

function getActiveTab() {
  return extensionApiCall(api.tabs, 'query', [{ active: true, currentWindow: true }])
    .then((tabs) => Array.isArray(tabs) ? tabs[0] : undefined)
}

async function getSelectedTextFromTab(tabId) {
  if (!tabId || !api.scripting?.executeScript) return ''
  try {
    const results = await extensionApiCall(api.scripting, 'executeScript', [{
      target: { tabId },
      func: () => String(window.getSelection?.() ?? '').trim(),
    }])
    return typeof results?.[0]?.result === 'string' ? results[0].result.trim() : ''
  } catch {
    return ''
  }
}

async function getPageHtmlFromTab(tabId) {
  if (!tabId || !api.scripting?.executeScript) return ''
  try {
    const results = await extensionApiCall(api.scripting, 'executeScript', [{
      target: { tabId },
      func: () => document.documentElement?.outerHTML || '',
    }])
    return typeof results?.[0]?.result === 'string' ? results[0].result : ''
  } catch {
    return ''
  }
}

function getPendingClip() {
  return extensionApiCall(sessionStorage, 'get', ['pendingPoutineClip']).then(async (result) => {
    const pending = result?.pendingPoutineClip
    await extensionApiCall(sessionStorage, 'remove', ['pendingPoutineClip']).catch(() => undefined)
    return pending || null
  })
}

async function captureVisibleTab(windowId) {
  const raw = await extensionApiCall(api.tabs, 'captureVisibleTab', windowId ? [windowId, SCREENSHOT_CAPTURE_OPTIONS] : [SCREENSHOT_CAPTURE_OPTIONS])
  return {
    fullDataUrl: await compressScreenshot(raw, SCREENSHOT_FULL_MAX_EDGE, SCREENSHOT_FULL_QUALITY),
    thumbnailDataUrl: await compressScreenshot(raw, SCREENSHOT_THUMBNAIL_MAX_EDGE, SCREENSHOT_THUMBNAIL_QUALITY),
  }
}

function isExtensionPopupTab(tab) {
  return Boolean(tab?.id && tab?.url?.includes(api.runtime.getURL('popup.html')))
}

function waitForTabActivation() {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 120)
  })
}

async function captureSourceScreenshot() {
  const currentTab = await getActiveTab().catch(() => undefined)
  const sourceTabId = page.tabId
  const sourceWindowId = page.windowId
  const shouldSwitchToSource = sourceTabId && currentTab?.id && currentTab.id !== sourceTabId
  if (shouldSwitchToSource) {
    if (sourceWindowId && api.windows?.update) {
      await extensionApiCall(api.windows, 'update', [sourceWindowId, { focused: true }]).catch(() => undefined)
    }
    await extensionApiCall(api.tabs, 'update', [sourceTabId, { active: true }])
    await waitForTabActivation()
  }
  try {
    return await captureVisibleTab(sourceWindowId)
  } finally {
    if (shouldSwitchToSource && isExtensionPopupTab(currentTab)) {
      await extensionApiCall(api.tabs, 'update', [currentTab.id, { active: true }]).catch(() => undefined)
      await waitForTabActivation()
    }
  }
}

async function postJson(path, payload) {
  const body = JSON.stringify(payload)
  // Over Poutine's limit the request is never sent: the reason is the app's 413 reason (D-SJ6).
  if (new TextEncoder().encode(body).length > MAX_CLIP_BODY_BYTES) throw new Error(CLIP_TOO_LARGE_REASON)
  let response
  try {
    response = await fetch(poutineUrl(path), {
      method: 'POST',
      headers: await poutineHeaders({ 'content-type': 'application/json' }),
      body,
    })
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : `Unable to connect to Poutine on port ${poutinePort}.`)
  }
  let json
  try {
    json = await response.json()
  } catch {
    json = {}
  }
  if (!response.ok || !json.ok) throw new Error(json.message || json.reason || `Poutine returned HTTP ${response.status}.`)
  return json
}

async function getJson(path) {
  return fetch(poutineUrl(path), { headers: await poutineHeaders() }).then(async (response) => {
    const json = await response.json().catch(() => ({}))
    if (!response.ok || json.ok === false) throw new Error(json.message || json.reason || `Poutine returned HTTP ${response.status}.`)
    return json
  })
}

function setOwnerError(message) {
  ownerError.textContent = message
  ownerError.hidden = !message
  ownerField.setAttribute('aria-invalid', message ? 'true' : 'false')
}

function pickOwner(person) {
  owner = person ? { id: person.id, label: person.label || person.id } : null
  ownerField.value = owner ? owner.label : ''
  ownerField.dataset.ownerId = owner ? owner.id : ''
  ownerField.classList.toggle('is-unresolved', false)
  setOwnerError('')
  showOwnerOptions([])
}

function showOwnerOptions(people) {
  ownerOptions.replaceChildren(...people.map((person) => {
    const option = document.createElement('li')
    option.setAttribute('role', 'option')
    option.dataset.id = person.id
    option.textContent = person.label || person.id
    option.addEventListener('mousedown', (event) => {
      event.preventDefault()
      pickOwner(person)
    })
    return option
  }))
  ownerOptions.hidden = people.length === 0
  ownerField.setAttribute('aria-expanded', people.length ? 'true' : 'false')
}

async function searchPeople(query) {
  const json = await getJson(`/api/people?q=${encodeURIComponent(query)}`)
  return Array.isArray(json.people) ? json.people.filter((person) => person && typeof person.id === 'string') : []
}

function ownerTextIsUnresolved() {
  const text = ownerField.value.trim()
  return Boolean(text) && !(owner && owner.label === ownerField.value)
}

/**
 * The owner id to save, or null when the save must wait: typed text that matches exactly one
 * person resolves to that person (shown in the field); none or several keep it unresolved.
 */
async function ownerIdForSave() {
  if (!ownerField.value.trim()) return ''
  if (!ownerTextIsUnresolved()) return owner.id
  let matches = []
  try {
    matches = await searchPeople(ownerField.value.trim())
  } catch {
    matches = []
  }
  if (matches.length === 1) {
    pickOwner(matches[0])
    return owner.id
  }
  ownerField.classList.toggle('is-unresolved', true)
  showOwnerOptions(matches)
  setOwnerError(matches.length ? 'Several people match: pick the owner from the list.' : 'No person matches: pick the owner from the list, or clear Owner.')
  return null
}

async function returnToSourceTab() {
  if (!page.tabId) return
  if (page.windowId && api.windows?.update) {
    await extensionApiCall(api.windows, 'update', [page.windowId, { focused: true }]).catch(() => undefined)
  }
  await extensionApiCall(api.tabs, 'update', [page.tabId, { active: true }]).catch(() => undefined)
}

async function closePopup() {
  const popupTab = await getActiveTab().catch(() => undefined)
  await returnToSourceTab()
  if (popupTab?.url?.includes(api.runtime.getURL('popup.html')) && popupTab.id) {
    await extensionApiCall(api.tabs, 'remove', [popupTab.id]).catch(() => undefined)
  }
  window.close()
}

async function loadStatus() {
  try {
    const json = await getJson('/api/status')
    // The current user is the default owner, as a pick (its id and label).
    const currentUser = json.currentUser && typeof json.currentUser.id === 'string' ? json.currentUser : null
    ownerField.placeholder = 'Search people'
    if (currentUser && !ownerField.value.trim()) pickOwner(currentUser)
    applySystemTheme()
  } catch {
    // The save path will show the actionable connection error.
  }
  try {
    await postJson('/api/extension/heartbeat', { browser: browserKind(), version: EXTENSION_VERSION })
  } catch {
    // Poutine may not be open yet.
  }
}

async function init() {
  setStatus('Preparing')
  await loadConfiguredPort()
  const pending = await getPendingClip()
  const tab = pending || await getActiveTab()
  const selectedText = pending?.excerpt || await getSelectedTextFromTab(tab?.id)
  const pageHtml = await getPageHtmlFromTab(tab?.id)
  page = {
    title: tab?.title || '',
    url: tab?.url || '',
    excerpt: selectedText || '',
    html: pageHtml,
    tabId: pending?.tabId || tab?.id,
    windowId: pending?.windowId || tab?.windowId,
  }
  markdownField.value = markdownForPage(page)
  try {
    screenshot = await captureSourceScreenshot()
  } catch {
    screenshot = { fullDataUrl: '', thumbnailDataUrl: '' }
  }
  await loadStatus()
  setStatus('')
}

serverPortField.addEventListener('change', () => {
  void saveConfiguredPort()
})

serverPortField.addEventListener('input', () => {
  poutinePort = normalizePort(serverPortField.value)
})

savePortDefaultField.addEventListener('change', () => {
  if (savePortDefaultField.checked) void saveConfiguredPort()
})

ownerField.addEventListener('input', () => {
  // Typing replaces the pick: the text is unresolved until a person is picked.
  owner = null
  ownerField.dataset.ownerId = ''
  setOwnerError('')
  window.clearTimeout(ownerSearchTimer)
  const query = ownerField.value.trim()
  if (!query) {
    showOwnerOptions([])
    return
  }
  const sequence = ++ownerSearchSequence
  ownerSearchTimer = window.setTimeout(() => {
    void searchPeople(query).then((people) => {
      if (sequence === ownerSearchSequence) showOwnerOptions(people)
    }).catch(() => {
      if (sequence === ownerSearchSequence) showOwnerOptions([])
    })
  }, 150)
})

ownerField.addEventListener('blur', () => {
  window.setTimeout(() => showOwnerOptions([]), 150)
  if (ownerTextIsUnresolved()) ownerField.classList.toggle('is-unresolved', true)
})

ownerField.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !ownerOptions.hidden && ownerOptions.children.length === 1) {
    event.preventDefault()
    const only = ownerOptions.children[0]
    pickOwner({ id: only.dataset.id, label: only.textContent })
  }
  if (event.key === 'Escape' && !ownerOptions.hidden) {
    event.preventDefault()
    showOwnerOptions([])
  }
})

cancelButton.addEventListener('click', () => {
  void closePopup()
})

const systemThemeQuery = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
systemThemeQuery?.addEventListener?.('change', applySystemTheme)

saveButton.addEventListener('click', async () => {
  if (saveInFlight) return
  saveInFlight = true
  saveButton.disabled = true
  setSaveError('')
  setStatus('Saving')
  try {
    const taskTitle = taskTitleField.value.trim()
    const ownerId = taskTitle ? await ownerIdForSave() : ''
    if (ownerId === null) {
      setStatus('')
      saveInFlight = false
      saveButton.disabled = false
      ownerField.focus()
      return
    }
    const result = await postJson('/api/clip', {
      version: EXTENSION_VERSION,
      browser: browserKind(),
      title: page.title,
      url: page.url,
      excerpt: page.excerpt,
      pageHtml: page.html,
      noteMarkdown: markdownField.value,
      screenshot,
      task: taskTitle ? {
        title: taskTitleField.value,
        status: 'default',
        urgent: urgentField.checked,
        dueDate: dueDateField.value,
        ownerId,
      } : undefined,
    })
    setStatus(result.taskId ? 'Created source, note, and task' : 'Created source and note')
    window.setTimeout(() => void closePopup(), 900)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to save'
    setStatus('Unable to save')
    setSaveError(message)
    saveInFlight = false
    saveButton.disabled = false
  }
})

void init()
