> **Status: built (Electron only).** Main-process host `electron/browserHost.ts`
> (wired in `electron/main.ts`), session policy `electron/browserSessionPolicy.ts`,
> history `electron/browserHistoryStore.ts`, renderer panel
> `src/components/panels/BrowserPanel.tsx`.

# In-App Browser, History, And First-Party Clipping (Phase 11.3)

Theme 13 of the product roadmap: an in-app browser panel with device-local
history (not vault data; see below) and a first-party clip path that produces strictly richer `source`
objects than the browser-extension clipper.

## View Hosting: `WebContentsView` In The Main Process

The embedded page is rendered by an Electron `WebContentsView` (not the
deprecated `<webview>` tag) owned by the **main process**
(`electron/browserHost.ts`). The renderer never touches the page's DOM
directly.

- One view per browser panel, keyed by `panelId` (the `WorkspacePanel.id` of
  the `browser` panel). `main.ts` keeps one host per window
  (`browserHostsByWindowId`); each host tracks `panelId -> view`.
- The renderer's `BrowserPanel` component renders normal panel chrome (address
  bar, back/forward/reload, Clip, History) plus an empty body element. It
  measures that element's bounding rect (ResizeObserver, window resize, and
  capture-phase scroll, batched per animation frame) and sends rect updates
  over IPC (`browser:set-bounds`; the host rounds and clamps them to >= 0). The main process
  positions the view over that rect. Rects are in window CSS coordinates,
  which is what `WebContentsView.setBounds` expects.
- **Visibility:** the component lifecycle is the main visibility signal:
  - mount → `browser:ensure` (create if needed) and a `browser:event`
    subscription;
  - unmount (tab switch, panel hidden, expand of another panel) →
    `browser:set-visible false`. The view (and page state) stays alive.
  - while mounted, `browserViewShouldBeVisible` (`src/app/browserPanelModel.ts`)
    also hides the view when the History view is open, a native overlay
    (menu/popover, `useNativeOverlayOpen`) is open, there is no url yet, or
    the last navigation was blocked, because the always-on-top view would
    cover that DOM content. Becoming visible sends `browser:set-visible true`
    and the first bounds update.
- **Destruction:** panel close removes the panel id from `workspacePanels`.
  A small reconciler (`removedBrowserPanelIds` in
  `src/app/browserPanelLifecycle.ts`, wired in `src/app/AppShellInner.tsx`) diffs the previous/current panel lists and sends
  `browser:destroy` for browser panel ids that disappeared. Window close
  tears down every view owned by that window.

## Security Posture

The embedded page is **untrusted web content**:

- `browserViewWebPreferences()`: `nodeIntegration: false`,
  `contextIsolation: true`, Chromium `sandbox: true`, and **no preload script**
  in the embedded page.
- No IPC surface is exposed to the page. The only injection ever performed is
  a one-shot clip probe (`browserClipProbeScript`). The host calls the
  adapter's `executeJavaScript`, which `main.ts` implements as
  `webContents.executeJavaScriptInIsolatedWorld(browserClipProbeWorldId, …, false)`
  (a dedicated isolated world, no user gesture). The probe reads `document.documentElement.outerHTML`,
  the current selection, and title. Running it outside the page's main world
  means the page cannot override globals the probe depends on. The clipped
  url always comes from `webContents.getURL()`, never from the page — a page
  could otherwise make the probe report an arbitrary url. Clipped HTML is
  capped at `browserClipMaxHtmlLength` (2,000,000 chars). Nothing persistent
  is installed into the page.
- **Scheme enforcement:** only `http:`/`https:` navigations are allowed
  (`file:`, `javascript:`, `data:`, `about:`, custom schemes are blocked), all
  through the shared `sanitizeBrowserNavigationUrl`
  (`src/domain/browserAddress.ts`). Enforced at address-bar resolution in the
  renderer, in the host's `ensure`/`navigate` (behind the `browser:ensure` /
  `browser:navigate` IPC handlers), and by a `will-navigate` guard on the
  view's webContents. `installBrowserWindowOpenPolicy` always returns
  `deny` from `setWindowOpenHandler`: allowed http(s) URLs load in the same
  view instead, anything else is reported as blocked (no popup windows).
- **Session:** views use the dedicated persistent partition
  `persist:browser` (`browserSessionPartition`), never the app renderer's
  default session. Cookies persist like a normal browser, on this device only.
  `installBrowserSessionPolicy` (installed once, on the first view) denies
  every permission request/check except camera/microphone, which prompts once
  per origin (answer remembered until the app quits); device (USB/HID/serial)
  access is always denied; `will-download` saves straight into Downloads under
  a sanitized, unique filename with no save dialog, then shows a notification.
- `hardenCreatedWebContents` (app-wide, in `main.ts`) refuses every
  `will-attach-webview`, so no web contents can attach a `<webview>`.

## History Storage: Device-Local, NOT In The Vault

Browsing history is written to a **device-local SQLite database** (Node's
built-in `node:sqlite`, not the device index — a separate owner) in
Electron's app-support directory
(`app.getPath('userData')/poutine-browser-history.sqlite3`), via
`electron/browserHistoryStore.ts`. It is not vault data and is not in the
read model.

Rationale — this is a privacy decision, deliberately:

- Vault content syncs across devices and is committed to git history. The
  user has never been asked whether their browsing history should sync, so it
  must not be placed in the vault. History is vault-agnostic (not keyed by
  vaultId) and never leaves the device.
- **Promoting a page to a `source` object (the Clip button) is the explicit,
  user-initiated act that moves web content into the synced vault.** Until
  then, everything the browser records stays local.
- **The `query_browser_history` chat tool requires explicit consent** (app-settings
  key `browserHistoryToolConsent`, off by default, kind `browser-history` of
  the consent owner `src/domain/consents.ts` and `src/services/consentStore.ts`,
  toggled in Settings by `src/components/BrowserHistoryToolSettings.tsx`). The check does not depend
  on the provider: without consent, `createWorkspaceQueryTools`
  (`src/app/workspaceQueryTools.ts`) refuses before calling the history
  search, so browsing history never reaches any model silently. With consent,
  matching rows go to whichever provider is selected.

Every **committed** main-frame navigation (`did-navigate`, plus main-frame
`did-navigate-in-page`) with an http(s) url is a real `INSERT` (`{ url, title, visitedAt }`); the
title is back-filled by the following `page-title-updated` with an `UPDATE`
to the latest matching row (no corrective duplicate rows). Search reads one
row per url (most recent visit, computed in SQL) and ranks it in
`searchBrowserHistoryEntries`: prefix, word-prefix, and substring matching
over url + title, ranked by match quality then recency. The store prunes with
hysteresis — once the log reaches 25,000 rows, it drops back to the most
recent 20,000 — instead of rewriting
the whole log on every navigation once it's full.

History surfaces:

1. the History view inside the browser panel (list + search input, and a
   two-step **Clear browsing data** / **Clear History** action that erases every row (secure_delete + VACUUM), the `persist:browser` storage and its cache
   on this device via `browser:history-clear`),
2. a "History" command-palette section (results open/navigate the browser
   panel), via `commandPaletteBrowserHistoryItems` on the async palette
   augmentation channel in `src/app/commandPaletteSearch.ts`,
3. the `query_browser_history` chat tool (read-only, consent-gated as above).

## Clipping

The Clip button invokes `browser:clip` with the vault id it has already
resolved — the chosen ready vault, otherwise the primary even when that
vault is still booting and cannot be picked, otherwise the single ready
vault, otherwise the panel's own vault — so a vault switch before main
reads settings cannot retarget the clip. Main honours that id only when
the vault is mounted in the sending window. The clip then runs the
first-party pipeline:

1. The isolated-world probe (see Security Posture) grabs
   `{ html, selection, title }`; the url comes from `webContents.getURL()`.
2. `webContents.capturePage()` captures a screenshot; main encodes the full
   image and a thumbnail (resized to 480px wide when larger) as JPEG data URLs.
3. The payload feeds `handleBrowserClip` in `electron/main.ts`, the **same
   path the extension clipper uses**: `planBrowserClipImport`
   (`src/domain/browserClipImport.ts`, which applies the
   `src/domain/readableHtml.ts` readability heuristic to the raw HTML) and
   `persistBrowserClipImportPlan` (`electron/browserClipPersistence.ts`) →
   `source` + inbox `note` objects, assets committed to the vault.
4. When the page has a selection, the selection text is passed as the excerpt
   (selection-clip), quoted in the note body and stored as
   `sourceQuoteText` — richer than the extension path, which depends on
   content-script permissions for selection/screenshot.

Re-clipping. A source's id is derived from the page's canonical URL, so
clipping a page again finds its existing source. The clip refreshes that
source's clipped copy (readable text, readable HTML and Markdown paths,
screenshot and content hash, `updatedAt`) and keeps everything else on it —
its name, project, pin and archive state, `createdAt` and any field this build
doesn't know (`mergeReclippedSource` in `src/domain/browserClipImport.ts`,
STORE-4). The companion note's id comes from the source id
(`companionNoteIdForSource`). A re-clip appends the new text to that note
under a heading `## Clipped again <date>`, and only when that text is not
already there (`mergeReclippedNote`). A note at that id that belongs to
another source is left alone, and that clip gets a fresh note. A clip with
no URL does not invent one: the source id comes from the clip text. A source
file that exists but
can't be read or parsed stops the clip before anything is written (READ-2),
and the whole clip runs as one job of the vault's main-process write queue
(`electron/vaultWriteQueue.ts`, STORE-9), whose next commit takes the files it
wrote.

This produces strictly richer sources than the extension path: full page
HTML + readable markdown + full/thumbnail screenshots + selection excerpt are
always available because the page is hosted in-process.

## Renderer Panel

`WorkspacePanel` (`src/app/types.ts`) has a
`{ id, vaultId, type: 'browser', url?, title? }` variant —
utility-style, not an object kind; nothing is written to the vault by
browsing. The last committed url/title are patched back into the panel record
(`updateBrowserPanel`) so tab titles and the persisted tab layout restore
across restarts (the view itself is recreated on demand). Address input is resolved by
`src/domain/browserAddress.ts`: URLs (scheme or domain-shaped input) navigate
directly; anything else goes to the DuckDuckGo search URL
(`https://duckduckgo.com/?q={query}`; there is no search-engine setting). Where the platform API has no
`browserEnsure` (iOS, web), the panel renders an unavailable notice.
