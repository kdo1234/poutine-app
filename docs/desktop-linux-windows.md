# Desktop on Linux and Windows

The Electron desktop app is meant to run on Linux and on Windows as well as on the Mac. iOS stays
Apple-only. This work is paused and unbuilt. This document holds the decided design and the
current state so the work can resume without re-deciding it.

## Status

- The work has been paused since 2026-11-07. It starts only after the maintainer lifts the pause
  and every other open item is done or dropped.
- Nothing below is built unless this document says "exists today".
- No Linux or Windows build is run or tested today. The Windows `#if os(Windows)` branch in
  `swift/PoutineGitCore/Package.swift` is source only: no Windows machine has compiled it.

## Current state

What exists today:

- `electron/platform/host.ts` is the one production read of `process.platform` and
  `navigator.platform` (`hostPlatform()`, `navigatorPlatform()`). Exists today.
- `electron/platform/desktopCapabilities.ts` names a few desktop decisions that were inline
  `darwin` checks. It takes the platform as an argument. Exists today. It is not the owner
  dispatcher below.
- `shared/poutine-rules/rules/platform-capabilities.yaml` is one file with the rows `mac`,
  `windows`, `ipad` and `iphone`. There is no `linux` row, and the Windows row is not all false
  (`supportsMultiplePanelGroups` is true). `generatedPlatformCapabilities` accepts only those four
  names (`src/domain/poutineRules.ts`).
- `src/app/deviceClass.ts` returns `windows` for a navigator string starting with `Win`, and
  `mac` for every other desktop renderer, so a Linux window would take the Mac row. With no window
  it returns `mac`. `DeviceClass` has no `linux`.
- Many call sites branch on `hostPlatform() === 'darwin'` themselves, for example drag-out
  (`electron/objectDragOut.ts`) and note export (`electron/noteExport.ts`).
  `electron/permissionSettingsIpc.ts` sends every non-Windows host to the Apple System Settings
  URLs.
- `electron/secretStore.ts` already refuses the Linux `basic_text` backend.
- `package.json` `dev` runs `mac:helper:ensure`, and `deps:rebuild` rebuilds fsevents on every host.
- `sandbox/runtime-lock.json` is the macOS CPython lock only.
- `swift/PoutineGitCore` is the remote-git library. The Mac helper and the iOS app call it.
  Electron has no remote git code, and there is no an electron remoteGit program.

Planned, not built:

- the owner file in electron/platform (the dispatcher) and every electron/platform/<os>/<feature>.ts
  file.
- The per-OS capability files, scripts/linux and scripts/windows, and the Linux and Windows
  CPython locks.

## The rule

One function per feature. Behind it sit a Mac owner, a Linux owner and a Windows owner. This is
not three copies of a function, and not a Linux branch beside an unchanged Mac path. A mechanism
that exists on one OS only stays behind that owner. The caller is one function.

- Planned: the owner file in electron/platform loads electron/platform/<os>/<feature>.ts. A missing file
  means "not available" on that OS.
- Exists today: `electron/platform/host.ts` stays the only production read of `process.platform`.
- Planned: one capability table with one row per OS, filled by that OS's owner. The composer throws
  when the running desktop's row is missing. It never uses another OS's row in its place.
- Mac behavior stays. A phase may move the Mac call behind the Mac owner. It may not change what the
  Mac does.

## Scope and what still holds

- No paid service. Free and self-hosted tools only.
- No installer in the first slice: no deb, no AppImage, no MSIX, no other Windows package. The app
  runs from the repo. So there is no signing or notarization work on Linux or Windows.
- LAN pairing stays dropped on Linux and Windows. `PoutineLanApple` is not rebuilt, and no Avahi
  or DNS-SD transport is built. `lanSync` stays false.
- iOS stays Apple-only. Android is out of scope.
- The Linux `basic_text` secret backend stays refused.
- `shareExtension` must not be the flag that also turns off drag-out or note print, PDF and
  markdown. Those get their own flags (`dragOut`, `noteExport`).
- Remote git is the Swift library `PoutineGitCore`. There is no second remote-git program. On
  Linux and Windows the merge runs in Electron, on the TypeScript the save boundary already calls
  (`mergeObjectRevisions` in `src/domain/objectThreeWayMerge.ts`, from
  `src/services/vaultSaveBoundary.ts`), in Electron's own JavaScript engine. Those desktops embed no
  JavaScriptCore and add no other engine. The library does fetch, push and the index. Electron runs
  the merge and passes the result. The Mac helper and the iOS app keep running `MergeEngine` in
  JavaScriptCore. Local commits stay `electron/gitCommand.ts`, with no JavaScript runtime added on
  that path.
- Windows gets no extra confine in the first slice: no AppContainer, no MSIX, no job object.
  Claude, Copilot, the Python agent and the Learn kernel do not start on Windows. Codex stays with
  the sandbox it already has. Linux confine is bubblewrap. Copilot and Codex stay unconfined where
  they already run unconfined.
- Test hosts: Linux runs in a container with a virtual desktop, so tray, portals, keyring, shortcuts
  and a windowed Electron can run. A headless container is not the Linux test host. Windows runs in
  a Windows session, not that container.
- Image text recognition (OCR) is its own flag. Turning on `localInference` for Ollama does not turn
  it on.

## Phases

Phases run in order. Within phase 2 the Linux build and the Windows build run in parallel, and so
within phase 3, each in its own files. A later phase does not normally edit a file phase 1 closed.

### 1. Foundation on Mac

Prepare the owners so the Mac behavior stays and the other two OSes can plug in. No Linux or Windows
build, no package.

- Add the dispatcher, and move today's Mac mechanisms behind the Mac owner. Where a feature
  arrives only in phase 3 (user presence, secrets, file-manager labels, file intake, the Learn
  kernel, the tray menu), the phase 2 result is the Mac result on Darwin and "not available" on
  Linux and Windows.
- Add `linux` to `DeviceClass` and to the desktop class: a `Win` navigator string is `windows`, a
  `Linux` string is `linux`, otherwise a desktop renderer is `mac`. The no-window default stays
  `mac`. The class reads the navigator string, not `hostPlatform`.
- Split the capability table into one composer and one file per OS. Mac, iPad and iPhone values stay.
  The Windows file gets today's Windows row unchanged, plus the new keys set false. No Linux values
  yet. Add the keys `dragOut`, `noteExport` and `browserClip` (true on Mac; `browserClip` also true
  on iPad and iPhone, as `safariMailClipping` already allowed). Give `captureSelectionToInbox`,
  `setLanOpenAtLogin` and `recognizeImageText` their own keys instead of borrowing
  `shareExtension`, `lanSync` and `localInference`. `codingAgentSandbox` gains `bubblewrap` beside
  `seatbelt` and `none`, not `job-object`. The iOS Swift rules bundle is regenerated from the Mac,
  iPad and iPhone rows only.
- `package.json`: `deps:rebuild` skips fsevents off darwin, and `dev` does not run
  `mac:helper:ensure` on Linux or Windows.
- Move `onVaultCommitted` and the cloud-deletion question off the `sync` flag, so a local commit
  refreshes history when `sync` is false.
- Split `swift/PoutineGitCore/Package.swift` so Linux is not compiled as Apple (no Security, no
  CoreFoundation, no SecureTransport). It picks no Linux TLS library and launches no remote git.
- Move the tray menu builder out of `setupLanSyncBackground` in `electron/main.ts`. The Mac tray
  stays Open, Sync Now, Quit. Move the login switch off the Sync page, which is hidden when
  `lanSync` is false.
- Point the CPython lock arguments in `electron/main.ts` (sandbox host, source settings, Learn
  kernel) at the owner, and have the shared installer ask the owner for the extract tool instead of
  calling `/usr/bin/tar`.
- Add `linux` to the desktop host list and to `OnDevicePlatform`, with empty Linux agent entries
  and an empty Linux model catalog. The Models screen stops asking the catalog for `platform: 'mac'`
  on Linux and Windows. Move last-window assertions from the shared tests into per-OS resident
  tests.

### 2. Core on Linux and on Windows

Boot, window, vault and local git. Not remote git, not the OS integrations. Each build runs from the
repo and never runs `mac:helper:ensure`.

- Write `linux.yaml` and replace the Windows stub with that OS's own values. Both turn
  `supportsMultiplePanelGroups` on, and leave `canEditPaperInk`, `paperDrawing`, `quickCapture` and
  `canRunRoutines` false. `quickCapture` does not turn the Electron outbox on. Speech, sync, secure
  storage, drag-out, note export, the clipper and the disk readout stay false until phase 3.
  `lanSync`, `shareExtension`, `safariMailClipping`, `sleepProxy`, `mlx` and
  `appleFoundationModels` stay false because those mechanisms are not this desktop.
  `codingAgentSandbox` is `none` on both.
- Do not spawn the three Mach-O helpers (`PoutineLanSyncHelper`, `PoutineSpeechHelper`,
  `PoutineSandboxHelper`). The device id is the settings id only, with no pairing keys.
- Window chrome: Linux uses the native frame, Windows the overlay already in
  `electron/windowChromePolicy.ts`.
- Add a run script per OS under scripts/linux and scripts/windows.
- Done when that OS's run script starts Electron, a window opens, a vault commits with the local
  git command, and `mac:helper:ensure` is not on the path.

### 3. OS integrations on Linux and on Windows

Order inside the phase, per OS: secrets first (a remote token is a secret), then the component
list and its lock, then speech (it needs that OS's whisper.cpp path), then on Linux the confine
(bubblewrap needs the CPython lock), then the tray, stay-up and login switch, then `poutine://`,
file intake and the remaining replaces. Phase 3 changes only that OS's own files and capability
keys. The Linux build does not edit a Windows file, and neither edits the Mac owner, `package.json`,
`electron/main.ts`, `electron/preload.ts` or `sandbox/runtime-lock.json`. The one exception is the
first Linux remote-git build, which may edit `swift/PoutineGitCore/Package.swift` and
`swift/PoutineGitCore/Sources/Clibgit2/configured/git2_features.h` to prove the TLS link, leaving
the Mac build unchanged.

## Features

Each feature keeps its Mac behavior. "Dropped" means the Mac mechanism has no counterpart and the
Linux and Windows user loses it.

| Feature | Linux | Windows |
| --- | --- | --- |
| App secrets (`safeStorage`) | GNOME Keyring or KWallet; else a mode-0600 file in user data plus a standing Settings warning | DPAPI via `safeStorage`; else the same file and warning |
| LAN identity keys | Dropped | Dropped |
| Signing identities | Dropped (no package) | Dropped (no package) |
| User presence (Touch ID) | polkit on every machine; fprintd only if a reader exists | Windows Hello if a credential exists; else a password prompt |
| Reveal in file manager | Same call, label "Show in File Manager" | Label "Show in File Explorer" |
| Drag an object out | `startDrag` with a normal icon; `dragOut` true | Same |
| Download quarantine | Dropped | Dropped |
| File intake | Second-launch file arguments into Quick Entry | First-process arguments and second launch |
| Resident status item | Colour tray icon; New Window, Open Recent, Quit; stays up with no window; XDG autostart via `setLoginItemSettings` | Notification-area icon, same menu; stays up; Run key via `setLoginItemSettings` |
| `poutine://` | Electron `setAsDefaultProtocolClient` from the repo binary | Same |
| Incoming share | Dropped as a share sheet; file intake is the stand-in | Dropped (a Windows share target needs a package); file intake is the stand-in |
| Note print, PDF, markdown | Kept via Electron's print and save dialogs; `noteExport` true; share action off | Same |
| LAN pairing | Dropped | Dropped |
| Remote git | `PoutineGitCore` for fetch, push and the index; merge in Electron; `sync` true | Same; the WinHTTP branch is source only until a Windows machine compiles it |
| Sleep proxy | Dropped | Dropped |
| APNs wake | Unchanged (Node HTTP/2, one sender); no new sender | Same |
| Ollama relay to a paired phone | Dropped (needs pairing) | Dropped |
| Apple Speech | whisper.cpp with that OS's binary from the component list; `speechCapture`, `speechEngines` true | Same, Windows path |
| Apple Foundation Models | Dropped as a port; Ollama is the local chat engine; `localInference` true | Same |
| Vision OCR on chat images | Dropped (not Tesseract) | Dropped (not Windows.Media.Ocr) |
| MLX | Dropped; no MLX rows | Dropped |
| Component list | Python runtime, Ollama models, ffmpeg, whisper.cpp, git, `ggml-base-en`, `ggml-distil-large-v3`, Codex, Copilot; Linux paths; new aarch64-only CPython lock (x86_64 waits) | Same list, Windows paths; new x64 lock (arm64 waits); extract with Windows tar. The Python runtime does not start Learn or the Python agent |
| Restart Ollama | Signal the local `ollama` process | Same, Windows process |
| Quick Entry shortcut | Electron `globalShortcut`; desktop-portal shortcut where Wayland refuses it | Electron `globalShortcut` (`RegisterHotKey`); no portal |
| Send to Inbox | Clipboard at the moment of the shortcut; no read of another app's selection; no concealed-clipboard protection | Same weakness |
| Dictionary look-up | Dropped | Dropped |
| Agent and Learn sandbox | bubblewrap for Claude, the Python agent and the Learn kernel; `codingAgentSandbox` is `bubblewrap` | No confine file; Claude, Copilot, the Python agent and the Learn kernel do not start; Codex keeps its own sandbox |
| Main app and share-extension sandbox | Nothing to replace | Nothing to replace |
| Disk encryption readout | Read-only LUKS probe; unknown when the volume is not visible; `fileVault` true | Read-only BitLocker query; unknown when not permitted |
| Permission settings pages | A Linux page only where the desktop has one, else `no-settings-page` | The existing `ms-settings` table, moved to its own file; never the Apple URLs |
| Safari clipper | Dropped; the Chromium clipper (`browser-extension/poutine-clipper`) is used; `browserClip` true, `safariMailClipping` false | Same |
| Notifications, file dialogs, power events, company CA, Quick Entry clipboard read, vault files, git CLI, SQLite index | One Electron or Node function each, already shared; not forked | Same |
| Cloud folder checks, stale Bluetooth copy | No work | No work |

## Open questions

The sources leave none open. Two things wait on a machine or a later decision:

- x86_64 Linux CPython lock: waits until a machine needs it.
- arm64 Windows CPython lock: waits.
