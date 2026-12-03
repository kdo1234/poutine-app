# Desktop on Linux and Windows

The Electron desktop app is meant to run on Linux and on Windows as well as on the Mac. iOS stays
Apple-only. The Windows port is in progress. The Linux port is in progress on top of that Windows
work. This document holds the decided design and the current state so the work can resume without
re-deciding it.

## Status

- The maintainer lifted the pause for the Windows port on 2026-11-15. The Linux port follows
  the same phases, in Linux files, on top of that Windows work.
- Nothing below is built unless this document says "exists today".
- Linux owners, `linux.yaml`, `scripts/linux/run_dev.py`, and the CPython lock exist today.
  The lock is release `20260924` and has both arches: arm64 installs
  `cpython-3.13.15+20260924-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz`, and x86_64
  installs `cpython-3.13.15+20260924-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz`
  (34993852 bytes, sha256 `d0b640eed27fbdd6f5f2bd33444aee53df2c8863f8b2a96f4094717411e3de9c`,
  URL `https://github.com/astral-sh/python-build-standalone/releases/download/20260924/cpython-3.13.15%2B20260924-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz`).
  That URL, size, and sha256 are the published 20260924 asset. The lock matches all three.
  x86_64 selects the x86_64 filename and arm64 selects the aarch64 filename.
  `swift build --product PoutineGitRemote` was run with Swift 6.4.2 on x86_64 and produced
  `swift/PoutineGitCore/.build/out/Products/Debug-linux-x86_64/PoutineGitRemote`, an ELF that
  links `libssl.so.3` and `libcrypto.so.3`. Two throwaway-vault `remote_sync_now` rounds on this
  Ubuntu 26.04 machine each finished `complete`. Each round fetched a commit the vault did not
  have, merged it, and pushed the vault's own commit. Each message was
  `Merged changes from the remote. Pushed to the remote`, and each vault's `main` matched the
  bare remote. `ldd` on that ELF shows `libssl.so.3` and `libcrypto.so.3`.
- `scripts/linux/run_dev.py` with pinned Node 24.22.0 was run twice on this Ubuntu 26.04 x86_64
  machine. Each run started the Linux ELF Electron binary, opened a 1440×960 window titled with
  the throwaway vault, that vault received a `save:` commit from the app, and the managed process
  was still alive after the script returned.
  The Linux protocol owner registered `poutine://` to this repo's Electron binary. Drag-out
  started for a file with an icon and did not start for an empty icon. The clip server port
  was 48735 on a normal profile and was not bound on a temporary profile. The composed Linux
  row keeps `lanSync`, `shareExtension`, `mlx`, `appleFoundationModels`, `sleepProxy`,
  `safariMailClipping`, `quickCapture`, `canEditPaperInk`, `canRunRoutines`, and
  `recognizeImageText` false.
- Ollama is on the Linux tool path (`/usr/bin/ollama`, then `~/.local/bin/ollama`). A launch with
  no arguments exits. Restart runs `killall -TERM ollama` and starts that same binary with `serve`;
  the server was listening again afterward. A chat completion through the running app returned text
  from `granite4.1:3b`. On this machine Claude Code, the Python agent, and the Learn kernel were
  launched under `/usr/bin/bwrap`. Copilot stayed unconfined and Codex stayed on its own sandbox.
  `whisper-cli` transcribed a short recording. `safeStorage` with the `gnome_libsecret` backend
  round-tripped a secret; with encryption unavailable the owner wrote a mode-0600 file and the
  standing warning, and `createSecretStore` refused `basic_text`. This machine has no fingerprint
  reader, so the live presence call was `pkexec /usr/bin/true` and was not authenticated. A
  successful `fprintd-verify` is run with no username and does not call pkexec; cancelling that
  verify does not call pkexec either. A LUKS probe of a directory that is not a visible volume
  returned unknown and did not pass that path to `cryptsetup`. A second launch receives a file
  argument and the first process does not. Send to Inbox read clipboard text and refused an empty
  clipboard. The login switch wrote
  `~/.config/autostart/poutine.desktop` and `getLoginItemSettings()` reported
  `openAtLogin` true. Turning the switch off removed the file and reported false.
  The tray menu is New
  Window, Open Recent, and Quit, and the process stays up with no window.
- `PoutineGitCore` compiles on Windows with WinHTTP.
  `PoutineGitRemote` links that library and runs the same remote round as the Mac helper.
  Electron answers its merge calls. Exists today.
- `scripts/windows/run_dev.py` is the Windows start path. It does not run `mac:helper:ensure`.
  The Learn kernel starts when Learn opens. Exists today. Phase 2 showed that script starting Electron, a renderer process, a vault
  commit made by `runGit`, and none of the three Mach-O helpers. The window stays up after the script
  returns.
- Apple Foundation Models availability does not start the speech helper off Darwin. Exists today.

## Current state

What exists today:

- `electron/platform/host.ts` is the one production read of `process.platform` and
  `navigator.platform` (`hostPlatform()`, `navigatorPlatform()`). Exists today.
- `electron/platform/owner.ts` `featureOwner` is the dispatcher. `electron/platform/desktopFeatures.ts`
  is the one caller per feature. Mac mechanisms live in `electron/platform/darwin/`. Windows owners
  in `electron/platform/win32/` implement the phase-3 features that Windows has: DPAPI or the
  mode-0600 secret file plus the standing warning, the component list, whisper.cpp transcription,
  the tray, stay-up, the login switch, `poutine://`, file intake, drag-out, note print/PDF/Markdown,
  the Chromium clip server, the BitLocker readout, and user presence (Windows Hello, or a password
  prompt). A drop on the running app icon is that process's file arguments and opens Quick Entry as a source. The Chrome extension install is shown. Install Safari Extension is not. Restart Ollama ends `ollama.exe` and starts the installed app. Send to Inbox reads the clipboard at the shortcut and opens Quick Entry. It does not read another app's selection. Exists today.
  Windows speech does not return a binary to `SpeechHelperHost`. Transcription runs
  `whisper-cli.exe` from the Windows tool paths with `-m` and `-f`. Settings → Components
  installs `electron/platform/win32/cpython-x64.lock.json` (the archive name contains
  `x86_64-pc-windows`) on x64, or `cpython-arm64.lock.json` on arm64, not `sandbox/runtime-lock.json`. Both list the CPython build and the same packages as the Mac lock (regenerate with `node scripts/sandbox-runtime-lock.mjs --component python-runtime-windows`, and `-windows-arm64`).
- `electron/platform/desktopCapabilities.ts` names desktop decisions that were inline `darwin`
  checks. It takes the platform as an argument. A desktop with no capability row throws. Exists today.
- Capability rows are one file per OS under `shared/poutine-rules/rules/capabilities/`
  (`mac.yaml`, `windows.yaml`, `linux.yaml`, `ipad.yaml`, `iphone.yaml`), composed by
  `src/domain/platformCapabilityRows.ts`. The iOS Swift rules bundle is still generated from
  the Mac, iPad, and iPhone rows only; the Linux row is composed in `src/domain/poutineRules.ts`.
  The composer throws
  `no capability row for <name>` and never substitutes another OS's row. The Windows file keeps
  `supportsMultiplePanelGroups` true. `codingAgentSandbox` is `unsandboxed`. `sync` and
  `ollamaAppRestart` are true. `speechCapture`, `speechEngines`, `localInference`,
  `secureKeyStorage`, `protocolClientRegistration`, `dragOut`, `noteExport`, `browserClip`,
  `fileVault`, `touchId`, and `captureSelectionToInbox` are true. `lanSync`, `shareExtension`, `safariMailClipping`,
  `safariExtensionInstall`, `sleepProxy`, `mlx`, and `appleFoundationModels` stay false. The Linux
  file sets `codingAgentSandbox` to `bubblewrap` and `sync` to true. Exists today.
- `DeviceClass` includes `linux`. `desktopDeviceClass` reads the navigator string: `Win` is
  `windows`, `Linux` is `linux`, every other desktop string is `mac`. With no window it stays
  `mac`. It does not read `hostPlatform`. Exists today.
- Drag-out, note export, the clip server, the BitLocker readout and user presence dispatch
  through `featureOwner`. The Mac path stays; the Windows owner does not copy it.
  `electron/permissionSettingsIpc.ts` sends Windows to `ms-settings`, Linux to `no-settings-page`,
  and the Mac to the Apple System Settings URLs.
- `electron/secretStore.ts` refuses the Linux `basic_text` backend when that store is constructed.
  The Linux secret owner does not call it. GNOME Keyring or KWallet encrypts through `safeStorage`;
  `basic_text` and a missing keyring write the mode-0600 file plus the standing warning.
  Windows secrets use DPAPI via `safeStorage` when it is available, and otherwise the same file
  and warning. Exists today.
- `mac:helper:ensure` and `mac:helper:build` return without building off Darwin. `deps:rebuild`
  rebuilds `esbuild` and `koffi` everywhere, and `fsevents` on Darwin only. Exists today.
  Windows does not spawn `PoutineLanSyncHelper`, `PoutineSpeechHelper`, or `PoutineSandboxHelper`.
- `sandbox/runtime-lock.json` is the macOS CPython lock only. The Windows x64 lock is
  `electron/platform/win32/cpython-x64.lock.json`. Settings → Components installs that lock on
  x64 Windows (the archive name contains `x86_64-pc-windows`) and
  `electron/platform/win32/cpython-arm64.lock.json` on arm64. Nothing has run on an arm64
  machine. That runtime starts
  the Learn kernel and the Python agent with no OS sandbox. Exists today.
- whisper.cpp on Windows is `whisper-cli.exe` from the Windows tool paths, run with `-m` and `-f`.
  It is not `PoutineSpeechHelper`. Recorded `.webm` is converted by `firstAvailableCommand('ffmpeg')`,
  which on Windows returns `desktopToolPath('ffmpeg')` (`ffmpeg.exe` on the Windows tool paths).
  Exists today. Claude Code, Copilot, and Codex start on Windows with no OS sandbox. Codex keeps its own sandbox. The Python agent and the Learn kernel start on the pinned CPython.
  On Linux the same three agents are offered. Claude Code, the Python agent, and the Learn kernel
  start inside bubblewrap (`/usr/bin/bwrap`). Copilot stays unconfined and Codex keeps its own
  sandbox. The Python agent's sandbox has no network (its bridge is the socket on fd 3), no system
  programs and no user namespaces of its own, with CPU, file-size, memory and process limits; its
  CPython lock installs the Mac lock's packages. Claude Code's keeps the network it needs.
  Where no LAN sync helper runs (Linux, Windows), `PoutineGitRemote` also reads and resolves the
  sync conflict inbox (`electron/gitRemoteConflicts.ts`). Exists today. The Electron window recorded above was opened from `scripts/linux/run_dev.py`.
- Window chrome on Windows stays the overlay in `electron/windowChromePolicy.ts`. The app stays up
  when the last window closes. Exists today.
- `swift/PoutineGitCore` is the remote-git library. The Mac helper and the iOS app call it.
  On Windows the same library compiles with WinHTTP. `PoutineGitRemote` links it and runs
  `RemoteRelaySyncService` (fetch, the passive import, push, and erase). Electron holds the repo
  write lock for that process and answers each merge call. There is no second remote-git program.
  Exists today. On Linux the same library is configured to link OpenSSL (`GIT_OPENSSL` in
  `git2_features.h`) and `PoutineGitRemote` depends on `PoutineVaultPathPosix`. That build
  exists today: Swift 6.4.2 produced the debug x86_64 ELF named above. Two throwaway vault
  rounds finished `complete` and each vault `main` matched the bare remote, as the status section records.

Planned, not built:

- The arm64 Windows CPython lock has not been run on an arm64 machine.

## The rule

One function per feature. Behind it sit a Mac owner, a Linux owner and a Windows owner. This is
not three copies of a function, and not a Linux branch beside an unchanged Mac path. A mechanism
that exists on one OS only stays behind that owner. The caller is one function.

- Exists today: `electron/platform/desktopFeatures.ts` loads `electron/platform/<os>/<feature>.ts`. A missing
  owner means "not available" on that OS.
- Exists today: `electron/platform/host.ts` stays the only production read of `process.platform`.
- Exists today: one capability table with one file per OS, composed in `src/domain/platformCapabilityRows.ts`.
  The composer throws when the running desktop's row is missing. It never uses another OS's row in its place.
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
  Windows, `PoutineGitRemote` links that library and runs `RemoteRelaySyncService`. Electron answers
  each call by running the shared TypeScript entries (merge, vault identity, and backup paths) in
  Electron's own JavaScript engine and passing the result back. Windows embeds no JavaScriptCore and
  adds no other engine. The library does fetch, push, the index, and the passive import. The Mac
  helper and the iOS app keep running `MergeEngine` in JavaScriptCore. Local commits stay
  `electron/gitCommand.ts`. Linux uses the same library with OpenSSL. The executable layouts
  are under `electron/platform/linux/remoteGit.ts`, including the Swift 6 product directory
  `.build/out/Products/Debug-linux-x86_64/`. That debug executable was built and started.
- Windows gets no extra confine in the first slice: no AppContainer, no MSIX, no job object.
  Claude Code, Copilot, the Python agent and the Learn kernel start on Windows with no OS sandbox.
  Codex stays with the sandbox it already has. Linux confine is bubblewrap. Copilot and Codex stay
  unconfined where they already run unconfined.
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
  `canRunRoutines` false. `quickCapture` does not turn the Electron outbox on. This phase leaves
  speech, sync, secure storage, drag-out, note export, the clipper and the disk readout false.
  Windows phase 3 has since turned `speechCapture`, `speechEngines`, `secureKeyStorage`,
  `localInference`, `protocolClientRegistration`, `dragOut`, `noteExport`, `browserClip`,
  `fileVault`, and `touchId` on. `sync` stays false on Windows. The Linux row now carries the
  phase 3 values: `codingAgentSandbox` is `bubblewrap`, and `sync` is true.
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
| Resident status item | Colour tray icon; New Window, Open Recent, Quit; stays up with no window; XDG autostart file `~/.config/autostart/poutine.desktop`, which the Linux owner reports through `getLoginItemSettings` | Notification-area icon, same menu; stays up; Run key via `setLoginItemSettings` |
| `poutine://` | Electron `setAsDefaultProtocolClient` from the repo binary | Same |
| Incoming share | Dropped as a share sheet; file intake is the stand-in | Dropped (a Windows share target needs a package); file intake is the stand-in |
| Note print, PDF, markdown | Kept via Electron's print and save dialogs; `noteExport` true; share action off | Same |
| LAN pairing | Dropped | Dropped |
| Remote git | `PoutineGitCore` for fetch, push and the index; merge in Electron; `sync` true | WinHTTP `PoutineGitCore` compiles here. Electron names that library and does not call it yet, so `sync` stays false. Merge stays in Electron |
| Sleep proxy | Dropped | Dropped |
| APNs wake | Unchanged (Node HTTP/2, one sender); no new sender | Same |
| Ollama relay to a paired phone | Dropped (needs pairing) | Dropped |
| Apple Speech | whisper.cpp with that OS's binary from the component list; `speechCapture`, `speechEngines` true | Same, Windows path |
| Apple Foundation Models | Dropped as a port; Ollama is the local chat engine; `localInference` true | Same |
| Vision OCR on chat images | Dropped (not Tesseract) | Dropped (not Windows.Media.Ocr) |
| MLX | Dropped; no MLX rows | Dropped |
| Component list | Python runtime, Ollama models, ffmpeg, whisper.cpp, git, `ggml-base-en`, `ggml-distil-large-v3`, Codex, Copilot; Linux paths; aarch64 and x86_64 CPython locks from release `20260924` | Same list, Windows paths; new x64 and arm64 locks; extract with Windows tar. The Python runtime does not start Learn or the Python agent |
| Restart Ollama | `killall -TERM ollama`, then the installed binary with `serve` | End `ollama.exe` and start the installed app |
| Quick Entry shortcut | Electron `globalShortcut`; desktop-portal shortcut where Wayland refuses it | Electron `globalShortcut` (`RegisterHotKey`); no portal |
| Send to Inbox | Clipboard at the moment of the shortcut; no read of another app's selection; no concealed-clipboard protection | Clipboard at the moment of the shortcut; no read of another app's selection; no concealed-clipboard protection. Exists today |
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

- arm64 Windows CPython lock: added, not run on an arm64 machine.
