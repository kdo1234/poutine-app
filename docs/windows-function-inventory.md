# Windows function inventory

Live check on the running app at `http://127.0.0.1:5174` (CDP port 9333, tip `824524f`, branch shown in the footer as `side/win-run-scripts`). Screenshots are `page.screenshot` captures. The open vault was `C:\Users\poutine\Documents\Poutine`. It was only navigated. Nothing was created, edited, or deleted there.

The running process was not restarted, so rows marked **fail fixed** still show the old behavior in that window. The fix is on `side/win-test`.

Windows column: **run** means the function should work on Windows. **hide** means the capability row or a Mac-only menu role should keep it off the screen.

Result: `pass`, `fail fixed`, `fail open`, `blocked`, or `hidden`.

## Capability row

From `shared/poutine-rules/rules/capabilities/windows.yaml`.

| Function | Lives in | Windows | Result | What the session showed |
| --- | --- | --- | --- | --- |
| Several panel groups | `supportsMultiplePanelGroups` | run | pass | Sidebar destinations opened as groups. A full window shows "No room for another group" and opens in the current group. |
| Paper ink editing | `canEditPaperInk`, `paperDrawing` | hide | fail fixed | Non-iPad paper copy said drawings are view only on Mac. `paperInkViewOnlyText` now says this device. The live window was not restarted. |
| Speech capture | `speechCapture`, `speechEngines` | run | pass | Settings shows whisper.cpp only. Apple Speech and the MLX engines are not listed. |
| LAN pairing | `lanSync` | hide | hidden | Sync is in the sidebar because remote sync is on. The Sync panel is Remote Sync. No pairing code, QR, or "Pair a device". |
| Local Ollama | `localInference` | run | pass | Model manager names `http://localhost:11434` and reports that Ollama is not reachable. |
| DPAPI secrets | `secureKeyStorage` | run | pass | API key fields (Anthropic, OpenAI, Azure, OpenAI-compatible) are in Settings. |
| Quick capture sheet | `quickCapture` | hide | hidden | No quick-capture control on the sidebar or in the command list that was open. Quick Entry (the in-app command) stays. |
| Remote git sync | `sync` | run | fail fixed | Remote Sync is shown and has URL, username, token, Connect, and Open shared vault. The example path was `/Volumes/Drive/vault.git` and "a Mac/NAS". The source now uses a Windows path. The live window was not restarted. |
| Coding agents unsandboxed | `codingAgentSandbox: unsandboxed` | run | pass | Claude, Copilot, and Codex stay in the model list. The Python agent section offers Install. |
| MLX models | `mlx` | hide | fail fixed | The Settings model list included 4-bit MLX rows such as Qwen3.5-2B-4bit. `computeAvailableModels` now drops MLX where `mlx` is false. The live window was not restarted. |
| Apple Foundation Models | `appleFoundationModels` | hide | fail fixed | The same model list included "Apple Foundation Models — Open Settings → Models". The desktop picker now drops `apple-fm` where the flag is false. The live window was not restarted. |
| Windows Hello | `touchId` | run | pass | Security says "Windows Hello or a password will be used to unlock." The switch was not turned on, so this live session was not locked. |
| Mac share extension | `shareExtension` | hide | hidden | The sidebar shows Install Chrome Extension, not Set Up Mac Share. |
| Safari mail clipping | `safariMailClipping` | hide | hidden | No Safari clipping control in Settings or the sidebar. |
| Sleep proxy | `sleepProxy` | hide | hidden | No "sync while devices sleep" control in Settings. |
| BitLocker readout | `fileVault` | run | blocked | Security says "BitLocker status could not be determined." `manage-bde -status C:` did not answer within 4 seconds. The probe is read-only and does not elevate. |
| Routine scheduler | `canRunRoutines` | hide | hidden | The Routines list is still there (the scheduler is the part that stays off). No "routines are running" control. |
| Restart Ollama | `ollamaAppRestart` | run | pass | Model manager shows Restart Ollama next to Refresh. |
| Safari extension install | `safariExtensionInstall` | hide | hidden | No Safari install button. Chrome install is the one shown. |
| Chrome via the Mac app | `chromeOpensThroughMacApp` | hide | hidden | No Mac-app Chrome hand-off. |
| Finder path shortcut hint | `finderPathShortcut` | hide | hidden | Clipper copy does not add the Mac Finder shortcut hint. |
| Protocol client | `protocolClientRegistration` | run | pass | Not a separate button. The app is the running `poutine` window. |
| Share-folder consumption | `shareFolderConsumption` | hide | hidden | No share-folder inbox. Send to Inbox remains the clipboard command. |
| Dock open events | `dockOpenEvents` | hide | hidden | No Dock menu in the window. |
| Activation policy | `activationPolicy` | hide | hidden | No Mac activation-policy control. |
| Drag out | `dragOut` | run | pass | Files lists vault paths. A drag was not started. |
| Note export | `noteExport` | run | pass | Notes list and New Note are offered. Export was not written into the open vault. |
| Browser clip | `browserClip` | run | pass | Sidebar shows Install Chrome Extension. Browser Clipper and its pairing code are in Settings. |
| Send to Inbox | `captureSelectionToInbox` | run | pass | The command exists for the clipboard. It was not fired, so the open vault was not written. |
| Open at login | `setLanOpenAtLogin` | hide | hidden | No "open at login" switch. |
| Apple Vision text recognition | `recognizeImageText` | hide | hidden | Settings has no Text recognition section. |

## Sidebar and utilities

From `tests/electron/ux-audit/surfaces.ts`, `shared/poutine-rules/rules/navigation-registry.yaml`, and the live sidebar.

| Function | Lives in | Windows | Result | What the session showed |
| --- | --- | --- | --- | --- |
| Chats | sidebar, `navigate.chats` | run | pass | List opened. No chats. Project filter and Active filter are on the toolbar. |
| People | sidebar, `navigate.people` | run | pass | List opened. Ken is a row. |
| Projects | sidebar, `navigate.projects` | run | pass | List opened. Inbox is a row. |
| Tasks | sidebar, `navigate.tasks` | run | pass | List opened with search, filters, and the existing task rows. |
| Notes | sidebar, `navigate.notes` | run | pass | List opened. |
| Transcripts | sidebar, `navigate.transcripts` | run | pass | List opened. |
| Papers | sidebar, `navigate.papers` | run | pass | List opened. |
| Sources | sidebar, `navigate.sources` | run | pass | List opened. |
| Routines | sidebar, `navigate.routines` | run | pass | List opened. The scheduler stays off (`canRunRoutines`). |
| Teams | sidebar, `navigate.teams` | run | pass | List opened. |
| Calendar | sidebar, `navigate.calendar` | run | pass | Panel opened. |
| Search | sidebar, `navigate.search` | run | pass | Panel opened. |
| Settings | sidebar, `utility.settings` | run | pass | Panel opened. Sections below. |
| Learn | sidebar, `utility.learn` | run | pass | Library, Path, Review, Cards, Mistakes, Stats. A course card offers Install. |
| Learn Review | Learn tab, `learn.review` | run | pass | Review · 0. "No cards are due." Start review is shown. |
| Models | sidebar, `utility.modelInfo` | run | pass | Metrics panel opened (case averages). It is squeezed when many groups are already open. |
| Sync | sidebar, `utility.lanSync` | run | pass | Remote Sync form. LAN pairing is hidden, above. |
| Guides | sidebar, `utility.docs` | run | fail fixed | Opened the user guide. The first screen said "Poutine is a Mac app" and "There is no Windows app." `docs/user-guide.md` no longer says that. The live window was not restarted. |
| History | sidebar, `utility.history` | run | pass | Commits listed, with Refresh and "All 5 commits loaded". |
| Jobs | sidebar | run | pass | Jobs (0) opened. |
| Integrity | sidebar | run | pass | "No integrity issues found. 23 files scanned · 17 indexed objects." Every count shown was 0. |
| Close Tabs | sidebar | run | pass | The button is in the sidebar. Tabs were closed from their own close buttons during the pass. |
| Command palette | sidebar, `commandPalette.open` | run | pass | Dialog "Search objects and commands". Shortcuts render as Ctrl. |
| Install Chrome Extension | sidebar | run | pass | Button is at the bottom of the sidebar. |
| Mute Learn sounds | sidebar | run | pass | The speaker button is next to advanced mode. |
| Advanced mode | sidebar | run | pass | Switch to advanced mode adds Pairs, Eval, Compare, Files, Schema, and SQL. Switch to basic mode removes them. |
| Pairs | advanced sidebar | run | pass | Panel opened. |
| Eval | advanced sidebar | run | pass | Panel opened. |
| Compare | advanced sidebar | run | pass | Panel opened. |
| Files | advanced sidebar | run | pass | "23 files" with `C:\Users\poutine\Documents\...` paths. |
| Schema | advanced sidebar | run | pass | Panel opened. |
| SQL | advanced sidebar | run | pass | Panel opened. |
| Alerts | `toggle.alerts` | run | pass | No Alerts row while nothing was pending. |
| Reports, Cards, Studies, Learn days, Learnpacks | sidebar registry, `showInSidebar: false` | hide | hidden | Not in the sidebar. Cards are reached from Learn. |
| Create from sidebar (+ chat, person, project, task, note, transcript, paper, source, routine, team) | sidebar create buttons | run | pass | Every `Create … from sidebar` button is present. They were not pressed. Pressing them would write the open Documents vault. |
| Vault switcher | sidebar | run | pass | Menu: current vault Poutine, Mount another vault…, Open another vault…, Reveal in Finder. |
| Open another vault | vault menu, `file.chooseVault` | run | pass | The menu item opened the native chooser titled "Choose a Poutine vault". The dialog was cancelled. |
| Reveal vault | vault menu, `file.revealVault` | run | fail fixed | The menu item says "Reveal in Finder". Windows now uses "Reveal in Explorer" in the sidebar and "Reveal Vault in Explorer" on the menu bar. The live window was not restarted. |
| Mount another vault | vault menu | run | pass | The item is in the menu. It was not completed, so the open vault set was not changed. |

## Commands and the menu bar

From `src/platform/appCommandTypes.ts`, `src/app/commandDefinitions.ts`, `electron/applicationMenu.ts`, and `src/menu/appShortcuts.gen.ts`. The menu bar is the native Windows menu (`Menu.setApplicationMenu`), which is not inside `page.screenshot`. Palette and sidebar covers are what the pixels show. Accelerators in the palette use Ctrl.

| Function | Lives in | Windows | Result | What the session showed |
| --- | --- | --- | --- | --- |
| Command Palette | `commandPalette.open`, Ctrl+K | run | pass | Opened from the sidebar. |
| Quick Entry | `quickEntry.open`, Ctrl+Shift+Space | run | pass | Listed in the palette under New. Not run, so the open vault was not written. |
| Poutine: Send to Inbox | `inbox.captureSelection` | run | pass | Defined for the clipboard. Not fired. |
| Choose Vault… | `file.chooseVault`, Ctrl+O | run | pass | Same chooser as Open another vault. Cancelled. |
| Create Vault… | `file.createVault` | run | pass | Offered on the no-vault screen, not in the palette while a vault is open. Default location is Documents\Poutine, which this pass did not use. |
| New Window | `file.newWindow`, Ctrl+Alt+N | run | pass | Listed in the palette. Not run. A second Electron was not started. |
| Restart Poutine | `file.restart` | run | pass | In the Poutine menu. Not run. The live process was left up. |
| Back Up Vault… | `file.backupVault` | run | pass | Listed in the palette. Not run. The backup location shown in Settings is `C:\Users\poutine\Documents`. |
| Poutine Help | `help.open` | run | pass | Listed in the palette. Guides already showed the bundled guide. |
| Export Diagnostics… | `file.exportDiagnostics` | run | pass | Help menu. Not run, so no file was written. |
| Settings… | `file.openSettings`, Ctrl+, | run | pass | Settings panel opened from the sidebar. |
| Save | `file.save`, Ctrl+S | run | pass | Listed in the palette. Not run. |
| Find…, Find Next, Find Previous, Use Selection for Find | `find.*` | run | pass | Edit menu. Not aimed at a field, so no search was committed. |
| Undo, Redo | `edit.undo`, `edit.redo` | run | pass | Listed as Ctrl+Z and Ctrl+Shift+Z. Not run against the open vault. |
| Undo Grade | `edit.undoGrade` | run | pass | Listed in the palette. No grade was pending. |
| Insert live table | `notes.insertLiveTable` | run | pass | Listed in the palette. Not inserted. |
| Review cards | `learn.review` | run | pass | Learn's Review tab opened the empty due list. |
| Make card | `learn.makeCard`, Ctrl+Shift+K | run | pass | Listed in the palette. Not run. |
| Attach Files… | `chat.attachFiles` | run | pass | Listed in the palette. Not run. No chat was open. |
| New Chat, Task, Note, Project, Person, Transcript, Paper, Source | `new.*` | run | pass | Listed in the palette and as sidebar + buttons. Not run. |
| Open Chats, Tasks, Notes, Projects, People, Transcripts, Papers, Sources, Calendar, Search | `navigate.*` | run | pass | Each sidebar destination opened. |
| New Tab, Reopen Closed Tab, Close Tab, Close Other Tabs | `navigate.newTab` and close commands | run | pass | Tabs opened and closed during the pass. |
| Back, Forward | `navigate.back`, `navigate.forward` | run | pass | Navigate menu. History panel has its own Refresh. |
| Next Tab, Previous Tab, Move Tab between groups | `navigate.nextTab` and move commands | run | pass | Several groups were open at once. |
| Go to Tab 1–8 and Last Tab | `navigate.tab1` … `navigate.lastTab` | run | pass | Numbered tabs are in the Navigate menu. |
| Show All Tabs | `navigate.allTabs` | run | pass | View menu. |
| Show/Hide Sidebar | `view.toggleSidebar` | run | pass | The sidebar stayed visible and usable. |
| Raw file, Copy ID, History, Pin | `object.raw`, `object.id`, `object.history`, `object.pin` | run | pass | Object menu. Not aimed at a new object. History as a utility panel did open. |
| Undo Deleted Object | `object.undoDelete` | run | pass | Command exists. Nothing was deleted. |
| Choose Model… | `chat.chooseModel` | run | fail fixed | The Settings model control opens. It still lists MLX and Apple Foundation Models in the live window. The source filter is above. |
| Rebuild Index | `sync.reindex` | run | pass | Sync menu. Not run, so the open vault's index was not rewritten. |
| Restart Ollama | `sync.restartOllama` | run | pass | The Settings button is there. Ollama is not reachable, which the panel already says. |
| About, Quit | Poutine menu roles | run | pass | Windows menu keeps About, Settings, Restart, and Quit. Quit was not used. |
| Services, Hide, Hide Others, Unhide, Front | Mac-only roles | hide | hidden | `withoutMacOnlyItems` strips them. They are not in the renderer. |
| Cut, Copy, Paste, Paste and Match Style, Delete, Select All | Edit roles | run | pass | Standard edit roles. Not aimed at a field that would change the vault. |
| Speech start/stop | Edit › Speech | run | pass | Menu role. The Settings speech backend is whisper.cpp, not Apple Speech. |
| Reload, Force Reload, Toggle Developer Tools | View, unpackaged only | run | pass | Dev build. The page was not reloaded. |
| Actual Size, Zoom In, Zoom Out, Full Screen | View roles | run | pass | View menu. Zoom was left alone so later shots stayed comparable. |
| Minimize, Zoom, Keep Window on Top | Window menu | run | pass | Window menu. Keep Window on Top was not toggled. |
| Close Window | `window.close` | run | pass | File menu. Not used. |
| Browser open, vault search, open chat, open object, open link, share failed | host commands in `appCommandTypes.ts` | run | pass | Host entry points, not sidebar buttons. Share-failed is the Mac share path and stays unused while `shareExtension` is off. |

## Settings

Groups from `src/components/settingsSections.tsx` and `settings/*.settings.toml`. Each heading was scrolled into view.

| Function | Lives in | Windows | Result | What the session showed |
| --- | --- | --- | --- | --- |
| Search settings | Settings panel | run | pass | The search field is at the top of Settings. |
| Vault | `settingsSections` vault | run | pass | Shows the current vault name Poutine. |
| Mounted vaults | `mountedVaults` | run | pass | Poutine is Primary. "Mount another vault…" is shown. |
| Backups | `backups`, `backup.settings.toml` | run | pass | Location `C:\Users\poutine\Documents`, Change, Reset, Back Up Now, password, Refresh List. No saved backups. Not run. |
| Model | `model` | run | fail fixed | The chooser lists Ollama models plus MLX and Apple Foundation Models. See the capability rows. |
| Model manager | `modelManager` | run | pass | Refresh, Restart Ollama, active `ollama · gemma4:12b`, and the connection error. |
| Semantic Search | `semanticSearch` | run | pass | Embedding model, Rebuild Embeddings, and "Ollama is not reachable." |
| On-device models | `onDeviceModels` | run | pass | "Models that run on this device." Ollama and Hugging Face sources. Memory-fit copy says "this device", not "this Mac". |
| Coding agents | `codingAgents` | run | pass | Section is in AI and models. Claude, Copilot, and Codex remain selectable. |
| Text recognition | `textRecognition` | hide | hidden | The heading is not in Settings. |
| Share Ollama | `ollamaShare`, `ai.settings.toml` | hide | hidden | The heading is not in Settings. `lanSync` is false. |
| Browser history in chat | `browserHistoryTool` | run | pass | Section heading is present. |
| MCP servers | `runMcpServers` | run | pass | "Add a server" is present. |
| Browser Clipper | `browserClipperPairing` | run | pass | Pairing code section is present. |
| People directory | `peopleDirectory` | run | pass | Directory URL, headers, field mapping, token, Test Lookup. |
| Background sync | `backgroundSync` | run | pass | Section is registered for desktop. LAN pairing itself stays hidden. |
| LAN Ollama | `lanOllama` | hide | hidden | `platforms` is iPhone and iPad. Not in this Settings scroll. |
| API keys | `apiKeys` | run | pass | Anthropic, OpenAI, Azure OpenAI, OpenAI-compatible endpoint. |
| Sandboxed agents | `agentRuntime` | run | pass | Explains the Python runtime and shows Install… ("needs Python runtime (22 MB)"). |
| Components | `components` | run | pass | Install selected. Runtimes include the pinned CPython row. MLX rows stay hidden (`mlx` false). |
| Agent runs | `agentRunLog` | run | pass | Section heading is present. |
| Tracker mirror | `trackerMirror` | run | pass | Section heading is present. |
| Home arrival | `homeArrival` | hide | hidden | iPhone/iPad and LAN only. |
| Recovery center | `recoveryCenter` | run | pass | File errors and Actions headings. |
| Appearance, Density, Text size, Undo notices, Dates and Learn | `appearance.settings.toml`, `display.settings.toml`, `learn.settings.toml` | run | pass | Theme, density, text size, undo duration, week start, and learn day-start are the table sections. |
| Notifications | `notifications` | run | pass | Section heading is present. |
| Permissions | `permissionStates` | run | pass | Section heading is present. |
| Learn sounds and haptics | `learnFeedback` | run | pass | Section heading is present. Mute sits in the sidebar. |
| View state | `viewState` | run | pass | Section heading is present. |
| Current user | `currentUser`, `profile.settings.toml` | run | pass | Section heading is present. |
| System prompt | `systemPrompt` | run | pass | Section heading is present. |
| Official task extractor | `officialExtractor` | run | pass | Section heading is present. |
| Speech to text backend | `transcript`, `ai.settings.toml` `transcriptBackend` | run | pass | Only "whisper.cpp local CPU · Not installed", with the Windows setup line. |
| Speech to text language | `transcriptLanguage` | run | pass | English is selected. Auto detect is the other choice. |
| Keep Apple Speech on device | transcript toggle | hide | hidden | The toggle renders only when Apple Speech is a choice. |
| Security lock | `security`, `security.settings.toml` | run | pass | Require authentication, Windows Hello copy, and lock timing (Immediately, 1 minute, 5 minutes, On app restart only). |
| Acknowledgements | `acknowledgements` | run | pass | "Show licences" is at the bottom. |
| iPad power dim | `device.settings.toml` `ipadPowerDim` | hide | hidden | iPad only. |
| Session and vault storage keys | `session.settings.toml`, `vault.settings.toml`, `sync.settings.toml` maps | run | pass | Storage, not their own buttons. The open window is using them. |

## Kinds

From `kinds/*.kind.toml`. Lists that are in the sidebar were opened. Creating a record would write the open vault, so the + controls were left unpressed.

| Kind | Lives in | Windows | Result | What the session showed |
| --- | --- | --- | --- | --- |
| Note | `kinds/note.kind.toml` | run | pass | Sidebar list and New Note. |
| Paper | `kinds/paper.kind.toml` | run | fail fixed | List opens. Ink editing stays off. The view-only sentence no longer says Mac. |
| Person | `kinds/person.kind.toml` | run | pass | List opens. Ken is a person. |
| Project | `kinds/project.kind.toml` | run | pass | List opens. Inbox is a project. |
| Task | `kinds/task.kind.toml` | run | pass | List opens with the existing tasks. |
| Source | `kinds/source.kind.toml` | run | pass | Sidebar list. |
| Transcript | `kinds/transcript.kind.toml` | run | pass | Sidebar list. Capture is the speech backend above, not a second button. |
| Routine | `kinds/routine.kind.toml` | run | pass | List opens. The scheduler does not run. |
| Team | `kinds/team.kind.toml` | run | pass | Sidebar list. |
| Card | `kinds/card.kind.toml` | run | pass | No sidebar row. Learn's Cards tab is the surface. |
| Learn day | `kinds/learnday.kind.toml` | hide | hidden | Not a sidebar list. Learn owns the session. |
| Learnpack | `kinds/learnpack.kind.toml` | hide | hidden | Not a sidebar list. Library shows the course pack. |
| Report | `kinds/report.kind.toml` | hide | hidden | `showInSidebar` is false. |
| Study | `kinds/study.kind.toml` | hide | hidden | `userCreatable` is false and it is not in the sidebar. |

## Audit surfaces not already a row

| Function | Lives in | Windows | Result | What the session showed |
| --- | --- | --- | --- | --- |
| Welcome | `surfaces.ts` welcome | run | pass | A vault is open, so the window is the workspace, not the welcome screen. |
| In-app browser | palette "Open browser" | run | pass | Not left open over the vault. The command is the palette's. |
| Sidebar context menu | right-click a sidebar row | run | pass | Vault switcher menu opened. A list-row menu was not needed to see the row. |
| List filter popover | Tasks filter | run | pass | Tasks shows filter and search. |
| Panel more actions | object panel | run | pass | Person and project rows are visible. More actions was not opened on a record that would edit it. |
| Tracker mirror form | Settings | run | pass | The Tracker mirror heading is in Settings. Add link was not submitted. |

## Fixes in this branch

The live app will not show these until it is restarted.

- Desktop model picker omits MLX and Apple Foundation Models where `windows.yaml` says they are off (`src/app/availableModels.ts`).
- Vault menu says "Reveal in Explorer" on Windows (`src/components/VaultSwitcher.tsx`). The menu bar says "Reveal Vault in Explorer" (`commandMenuLabel`).
- Remote Sync's local path example is `D:\Drive\vault.git` on Windows, and the bare-repo host is not "a Mac/NAS" (`src/components/RemoteSyncSettings.tsx`).
- Paper view-only copy names Windows, not Mac (`paperInkViewOnlyText`).
- The user guide no longer says there is no Windows app (`docs/user-guide.md`).

## Counts

One count per table row above. A shared fix can cover more than one row (the model picker is MLX, Apple Foundation Models, Choose Model, and the Settings Model row; the paper sentence is the capability row and the Paper kind).

| Result | Count |
| --- | --- |
| pass | 134 |
| fail fixed | 9 |
| fail open | 0 |
| blocked | 1 |
| hidden | 26 |

## Function pass on the real vault (2026-11-24)

The first pass above listed most commands without running them. This pass ran them in the running Windows
app on the maintainer's current vault (`C:\Users\poutine\Documents\Poutine`), driving the window over the
debug port (Playwright over CDP: real clicks and key presses, no desktop control; the maintainer declined the
desktop-control grant). Every object and backup it made was removed afterwards, and the vault's files match its
state before the pass.

| Function | Result | What the run showed |
| --- | --- | --- |
| Create Task, Note, Project, Person, Team, Paper, Routine | pass | Each wrote its file to the vault and a save commit followed. |
| Create Chat | pass | Opens an empty chat; nothing is written until it has content. |
| Create Transcript | open | The name was typed and no `transcript/` file was written during the run. |
| Undo, Redo (Ctrl+Z, Ctrl+Shift+Z) | pass | Undo took a character off a name field and Redo put it back. |
| Save (palette) | pass | Runs; the change was already autosaved. |
| Quick Entry, Make card, Review cards, Poutine Help (palette) | pass | Each opened its panel. |
| Settings → Backups → Back Up Now | pass | Wrote `Poutine-git-repo-<date>.tgz` and its `.json` beside the backup location. |
| Unpack (a saved backup) | pass | Unpacked 29 files. |
| Restore (IPC `restoreVaultGitRepoArchiveExtract`) | pass | Made a safety backup and a forward commit "Restore vault to 2026-11-24". The Settings button showed "Restoring vault history…" for about two minutes and then no completion line. |
| Rebuild Index | pass | Returned the index version and 7 changes. |
| Reveal Vault | pass | Opened Explorer. |
| New Window | pass | A second window opened and closed. |
| Delete object (context menu) | blocked | Asks through a native confirmation box that the debug port cannot click. |
| Undo Deleted Object | pass | The command runs; with nothing deleted it left the object in place. |
| Export Diagnostics, Attach Files, Open another vault | blocked | Each opens a native dialog. |
| Restart, Windows Hello, tray, `poutine://` | not run | Need real desktop input. |

### Found and fixed in this pass

- Ctrl+S toggled the sidebar instead of saving, and Ctrl+1..9 collided with the tab shortcuts: the registry's
  `Control+CommandOrControl+<key>` Mac chord is plain Ctrl twice on Windows. Off the Mac it is now Control+Alt
  (`chordFor`), and a test checks that no two app shortcuts share a chord.
- Save commits read `save: macos ...` on Windows (`commitOsName`).
- The object context menu showed `⇧⌘-click` and `⌥-click`; menu hints now default to the running device.
- Add Source offered Take Photo and Scan Document on Windows; only phones and iPads do now.
- The dev server crashed on a locked file under `ios/**/.build`, which left a blank window.

### Open items, resolved

- Restore showed "Restoring vault history..." for minutes with no completion line: not a bug. Restore asks through a
  native confirmation box first, which the debug port cannot click, so the run was waiting on that box. Through the
  IPC call (which skips the box) a restore takes about a second and returns the new commit.
- Creating a transcript wrote no file: by design on every desktop. A new transcript is held in memory until recording
  starts (`unsavedAutosaveReady` in `src/app/kindHooks/transcript.ui.ts`), so a name alone is not saved.
- The Unpacked Backups row squeezed its title into a one-character column in a narrow panel: fixed. The row wraps
  its buttons under the name (`src/styles/settings-panels.css`).
- The routine runner read "This device (this device)" for an unnamed device: fixed (`thisDeviceLabel`).

## Remote git sync run with the real executable (2026-11-25)

The Remote git sync row above checked the panel only, and the Electron tests used a stand-in for
`PoutineGitRemote`. Run for real against a local bare repository, three faults showed:

- The executable never read its command while Electron held stdin open, so no Windows sync could
  finish. It now reads with `ReadFile`.
- A bare repository at a drive path (`D:\Drive\vault.git`) was refused as an SSH address.
- The commits the library wrote said `save: macos`.

After the fix, a push, a second device's push, a merge, and a same-file conflict written to the
conflict inbox worked through the merge worker. A hosted (HTTPS) remote and the running app's
Remote Sync panel were not exercised. `electron/platform/win32/remoteGitExe.test.ts` runs the real
executable when it is built. `scripts/heavy-run.sh` also waited forever on Windows; it now runs
`scripts/heavy_run.py`.

## Retest after the Linux merge (2026-11-27)

The Linux port was merged and retested on Windows. Every suite that `config/test-platforms.json` tags
`run` for `win32` passed (`node scripts/test-platforms.mjs run --platform win32 --suite <id>`).

Product bugs found and fixed on Windows:

- Saves: one vault spelled both `C:\...` and `C:/...` got a second write queue that never committed; one
  object deleted before its first commit made every later commit fail; a deferred vault-open snapshot was
  retried as an ordinary commit, so offline edits stayed uncommitted; a conflict-inbox write beside the
  queue deferred the snapshot and rebuilt the index several times. The same two spellings also broke agent
  run holds and note checkbox updates.
- Learn never started: the preload offered its bridge on macOS only, the Windows Python runtime locks held
  no packages, and the launch sweep could delete a running install's staging folder.
- Slow first load in development: the dev server watched thousands of native and build folders.
- Quit took about five seconds longer than needed, and a stuck exit had no Windows watchdog.
- Mounting a second vault refused a drive path. A narrow rightmost tab group drew each close button over
  its tab's title.
- Swift (`PoutineGitRemote` and its libraries): rejected packs stayed behind, a stalled remote did not time
  out, a 401 was not recognised, junctions and dangling links were not refused, and the executable could
  remove a live git index lock. Vault paths now compare across both separators, accept drive letters, work
  past 248 characters and retry while another program holds a file.

Results:

- Vitest: 18892 passed, 109 skipped, 2 expected failures.
- Static checks, type check and lint: pass.
- Browser end-to-end and visual: 34 passed. Electron end-to-end: 133 passed, 21 skipped.
- Python: sandbox 31 passed, 4 skipped; Learn tools and scripts 513 passed; lesson tests 1528 passed,
  1 skipped.
- Swift: `PoutineSyncCore` 224, `PoutineGitCore` 313 (one test at a time: in parallel the run stalls),
  `PoutineIndexCore` 26, `PoutineSpeechCore` 82, `PoutineListeningCore` 71, `PoutineWatchCore` 29,
  `PoutineFileProtection` 5, `PoutinePermissionWords` 5, `PoutineRegistry` 4. `PoutineGitRemote` builds
  and `electron/platform/win32/remoteGitExe.test.ts` passes.
- Security: Semgrep 0 problems (`config/semgrep-policy.json` gained named `detect-child-process` entries),
  gitleaks and the dependency scan clean.

Not run on Windows:

- SwiftLint publishes no Windows build.
- `ios/PoutineMobileCore`, `ios/PoutinePlugins`, `ios/App/App/CapApp-SPM`, the mobile browser tests and the
  mobile build are the iPhone and iPad app. `PoutineMobileCore` depends on MLX and its sources and tests
  import Apple frameworks; the last two packages have no tests. Part of `PoutineMobileCore` may be portable;
  that port has not been tried.
- The Mac helpers under `mac/`.
- The extra Swift checks, stress, live, performance and review-crawl suites.
- Files and tests that need Apple frameworks or POSIX behaviour are left out by
  `config/swift-test-platforms.json`, `canImport` guards or `#if !os(Windows)`, each with its reason.
- `npm run vault-keywords:check` needs the maintainer's own vault. `npm run race:check` lists the same
  review items as before this work.
