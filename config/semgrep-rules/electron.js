// Fixture for config/semgrep-rules/electron.yml (`semgrep --test config/semgrep-rules`); not app code,
// and .semgrepignore keeps it out of the repository scan. Plain JavaScript (the rules cover both):
// BrowserWindow, shell, externalOpener and appEntryUrl are the names the rules look for.
/* global BrowserWindow, shell, externalOpener, appEntryUrl */

const windows = []

// ruleid: poutine.electron.insecure-web-preferences
const withNode = new BrowserWindow({ webPreferences: { nodeIntegration: true } })
// ruleid: poutine.electron.insecure-web-preferences
windows.push(new BrowserWindow({ webPreferences: { contextIsolation: false, sandbox: true } }))
// ruleid: poutine.electron.insecure-web-preferences
windows.push(new BrowserWindow({ webPreferences: { sandbox: false } }))
// ruleid: poutine.electron.insecure-web-preferences
windows.push(new BrowserWindow({ webPreferences: { webSecurity: false } }))
// ruleid: poutine.electron.insecure-web-preferences
windows.push(new BrowserWindow({ webPreferences: { webviewTag: true } }))
// ruleid: poutine.electron.insecure-web-preferences
windows.push(new BrowserWindow({ webPreferences: { enableBlinkFeatures: 'CSSPseudoHas' } }))
// ok: poutine.electron.insecure-web-preferences
const safe = new BrowserWindow({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })

// ruleid: poutine.electron.shell-open-external
void shell.openExternal('https://example.com')
// ok: poutine.electron.shell-open-external
void externalOpener.openExternal('https://example.com')

// ruleid: poutine.electron.remote-load-url
void withNode.loadURL('https://example.com/app')
// ok: poutine.electron.remote-load-url
void safe.loadURL(appEntryUrl)
