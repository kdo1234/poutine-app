const { DEFAULT_POUTINE_PORT, applyBrandIcon, normalizePairingCode, normalizePort, storageGet, storageSet } = PoutineClipper

const serverPortField = document.querySelector('#server-port')
const pairingCodeField = document.querySelector('#pairing-code')
const saveButton = document.querySelector('#save')
const status = document.querySelector('#status')
const brandIcon = document.querySelector('#brand-icon')

function setStatus(message) {
  status.textContent = message
  status.hidden = !message
}

function applyIcon() {
  applyBrandIcon(brandIcon)
}

async function loadOptions() {
  const settings = await storageGet({ poutinePort: DEFAULT_POUTINE_PORT, poutinePairingCode: '' })
  serverPortField.value = String(normalizePort(settings.poutinePort))
  pairingCodeField.value = normalizePairingCode(settings.poutinePairingCode)
  applyIcon()
}

async function saveOptions() {
  const poutinePort = normalizePort(serverPortField.value)
  const poutinePairingCode = normalizePairingCode(pairingCodeField.value)
  serverPortField.value = String(poutinePort)
  pairingCodeField.value = poutinePairingCode
  await storageSet({ poutinePort, poutinePairingCode })
  setStatus('Saved')
  window.setTimeout(() => setStatus(''), 1800)
}

saveButton.addEventListener('click', () => {
  void saveOptions()
})

for (const field of [serverPortField, pairingCodeField]) {
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void saveOptions()
    }
  })
}

const systemThemeQuery = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
systemThemeQuery?.addEventListener?.('change', applyIcon)

void loadOptions()
