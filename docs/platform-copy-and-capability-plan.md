# Platform copy and capability plan

Inventory only. No product code in this change. Principle PORT-1.

Two lists: user-facing copy that is shown on every desktop (or on Windows) but says Mac, macOS, Finder, FileVault, Touch ID, Keychain, or "this Mac"; and controls that work only on Mac and/or iOS and should be hidden on Windows and Linux.

Not inventoried: `AGENTS.md`, Swift comments, and Swift UI strings (those ship on iOS, not on every device). Developer docs other than `docs/user-guide.md` are not in-app copy. Strings that already say "this device" and do not name a Mac mechanism are correct and are not listed.

## Rules

- Hide a Mac-only or iOS-only control when its capability is false. Do not call `platformApi()` for that check. `platformApi()` is the raw preload and still has the method when the row says false. Use `platformMethod` or `platformCapability` (`src/platform/platformApi.ts`). `enabled: false` is not "show the install button"; that exception is only the Mac share button on macOS, so the user can turn the extension on.
- MLX stays on Mac and iOS. Hide it where `mlx` is false. The maintainer wrote "linux and mac" once; that second name conflicts with Mac and iOS support and is treated as a typo for Windows. The rule is: hide MLX on Windows and Linux.
- There is no `linux.yaml`. Device class `linux` has no capability row. `capabilityRow` throws rather than borrowing the Mac row (`src/domain/platformCapabilityRows.ts`). Do not add a Linux row in the copy fix. Until a row exists, Linux must not be given Mac flags.
- Settings `platforms` are only `desktop`, `ipad`, and `iphone` (`src/components/settingsSections.tsx`). `desktop` includes Windows, and would include Linux. A `platforms` value cannot hide a Mac-only setting from Windows. Gate that setting on the capability flag.
- `shared/poutine-rules/rules/capabilities/windows.yaml` stays as it is for this plan. `mlx`, `shareExtension`, and `lanSync` are false. `browserClip` and `fileVault` are true. `codingAgentSandbox` is `unsandboxed`. `touchId` is true (Windows Hello uses that flag; the label must not say Touch ID).
- iPhone and iPad keep MLX, Apple Speech, Apple Foundation Models, and the paired-Mac Ollama controls. Copy that is only on those screens and truly talks about a paired Mac stays.

## Already done

| Commit | What |
| --- | --- |
| `704d4e2` | A brand-new vault no longer keeps the backup prompt. The prompt text already says "this device" (`src/app/gitBackupReminderPolicy.ts`). |
| `7bd48a0` | Mac Share is hidden unless `shareExtension` is on (`macShareSidebarAction`). The sleep section renders nothing when `lanBackgroundSyncSettingsStatus` is off (`lanSync` false), even though the preload still has the method. Security on Windows says BitLocker and Windows Hello, and does not show Open FileVault Settings. Component rows say Show in Explorer, free space on this device, and the system group title Built in. |
| `cfbc4c4` | On-device model memory warnings say "this device", not "this Mac" (`OnDeviceModelsSettings.tsx`, `electron/transcriptSpeechModels.ts` memory line, `docs/user-guide.md` was updated for that one sentence only). |

Safari's install button is already omitted when `safariExtensionInstall` is false (`electron/platform/desktopCapabilities.ts`). The Finder path hint is already omitted when `finderPathShortcut` is false. Those strings stay, behind the flag.

The sleep section's own sentences still say "this Mac". They are correct while the section is Mac-only. Do not rewrite them unless the section is shown on another desktop. Same for the Mac Share installer steps in `electron/main.ts` (share extension and Safari project text): Mac-only, already unreachable when the flag is false.

## Fix in progress

WIN-BUGS owns these files. Do not assign them to another unit.

- `src/config/appConfig.ts`
- `electron/components/componentRegistry.ts`
- `electron/components/componentFeatures.ts`
- `electron/components/pythonRuntime.ts`
- `electron/appIpc.ts`
- `electron/vaultFileTarget.ts`
- `src/components/ComponentsSettings.tsx`
- `src/components/settings/SecuritySettings.tsx`
- `src/tests/portabilityGuards.test.ts`
- `scripts/lib/gitBin.mjs`
- `settings/ai.settings.toml`

WIN-BUGS item 1 is the copy and hidden-control work in that unit: Share this Mac's Ollama, Apple Speech / Apple Vision / mlx-whisper rows, the Claude Code macOS sandbox and Keychain sentence, MLX install rows, "Keys are encrypted with the system keychain", a backup path shown with forward slashes, and "N MLX components need a Mac with Apple silicon and are not shown." Those call sites are listed below so the inventory is complete, and marked **in progress**. The other two WIN-BUGS files (`pythonRuntime.ts` tar allowlist, `gitBin.mjs`) are not copy.

`appIpc.ts` and `vaultFileTarget.ts` are the LAN-conflict timeout and the untrusted vault path. They are not Mac-wording bugs. `SecuritySettings.tsx` is in the file list, but the BitLocker / Windows Hello / hidden FileVault button work is already in `7bd48a0`. The FileVault-only error strings in that file stay for the Mac path.

## Category 1. Shared copy that still names a Mac mechanism

Shown on Windows today, or on every desktop, and still uses a Mac word. Proposed action is the wording, not a new feature.

### In progress (WIN-BUGS item 1)

| Where | Text now | Action |
| --- | --- | --- |
| `settings/ai.settings.toml:71` | Share this Mac's Ollama models with paired devices | Sharing is the LAN relay. `lanSync` is false on Windows, so hide the control (category 2). If a later row turns sharing on, say "this device", not "this Mac". |
| `settings/ai.settings.toml:74` | help text: this Mac's Ollama, go to this Mac | Same. |
| `src/app/panelMeta.ts:78` | not this Mac | Same note, next to the model manager. Say "not this device" only if that screen stays on Windows. |
| `src/app/panelMeta.ts:79` | Sharing this Mac's Ollama… stays on this Mac | Hide with the Share Ollama section. |
| `src/domain/ollamaShare.ts:7` | the Ollama address is not on this Mac | If the switch stays hidden, this line stays Mac-only. If it can show on Windows, say "not on this device". |
| `src/components/PairedDeviceOllamaShareLine.tsx:7` | Sharing this Mac's Ollama models | Hide with the Mac sync device row. Do not show it on Windows while `lanSync` is false. |
| `src/config/appConfig.ts:79-80` | Apple Speech, macOS 26, macOS manages the download | Hide this choice where Apple Speech does not run (Windows, Linux). Keep it on Mac, iPhone, and iPad. |
| `src/config/appConfig.ts:84-86` | MLX Whisper, brew install ffmpeg | Hide where `mlx` is false. |
| `src/config/appConfig.ts:97-110` | Distil-Whisper, Canary, Granite Speech: on this Mac, Apple silicon, Apple Speech | Hide these choices on Windows and Linux. whisper.cpp (`whisper-cpp`) can stay on Windows; its setup line still says `brew install`, which is Mac. Say the Windows install the Components row already names, not Homebrew. |
| `src/components/settings/TranscriptSettings.tsx:66-67` | Keep Apple Speech on device; Apple servers | Hide with the Apple Speech choice. |
| `src/app/panelMeta.ts:83` | Pages you photograph are read with Apple Vision. On this Mac… | Windows `recognizeImageText` is false. Do not say Apple Vision or "this Mac" on that screen. The Ollama second-read controls can stay if Ollama is the reader. |
| `src/app/panelMeta.ts:85` | Runs in the background on this Mac, only on an Ollama on this Mac | Say "this device". |
| `src/domain/codingAgentSignIn.ts:65` | macOS sandbox… Keychain | Windows runs Claude Code unsandboxed. Do not show this sentence there. On Mac, keep Keychain. |
| `src/domain/codingAgentHarness.ts:52` and `electron/main.ts:4353` | Claude Code runs only inside the macOS sandbox. | Same. The settings row is the one users see. The throw must not be the Windows failure. |
| `src/components/OnDeviceModelsSettings.tsx:188-193` | MLX chat models (Apple silicon); need a Mac with Apple silicon | Hide the whole block where `mlx` is false. Do not leave the heading plus the "need a Mac" line. |
| `src/components/ApiKeysSettings.tsx:175` | Keys are encrypted with the system keychain | On Windows say DPAPI on this device. Do not rename the Mac Keychain. |
| `src/components/ComponentsSettings.tsx:145` | N MLX components need a Mac with Apple silicon and are not shown. | Do not show this when `mlx` is false. On Windows the Darwin component list is already filtered out (`componentsHost.ts`), so the count is often 0; the sentence is still the wrong explanation if any row is `unavailable-on-this-mac`. |
| `src/components/settings/BackupsSettings.tsx:324` and `:507` | `backupFolderInfo.path` and `file.path` shown as stored | Show backslashes on Windows. Do not change the stored path. This file is not in the WIN-BUGS file list; the symptom is. WIN-BUGS was told to fix this class. |

### Still open (not in the WIN-BUGS file list)

| Where | Text now | Action |
| --- | --- | --- |
| `src/app/commandDefinitions.ts:57` | Reveal Vault in Finder | Menu label on every desktop (`electron/main.ts` `commandMenuItem`). Windows: Reveal in Explorer. Linux: Show in file manager. The command itself stays. |
| `src/components/VaultSwitcher.tsx:108` | Reveal in Finder | Same labels. |
| `src/domain/appNotices.ts:821` | Finder → Get Info → Sharing & Permissions | Permission failure on every desktop. Windows: file Properties. Linux: the folder's permissions. |
| `src/domain/appNotices.ts:230` | Remove it in Keychain Access. | Tracker sign-in delete failed. Mac: Keychain Access. Windows: the credential store this app uses (DPAPI), not Keychain Access. |
| `src/app/syncPanelModels.ts:369` | another device or Finder made it | Conflict copy on every device. Say "another device or a file manager". |
| `src/services/modelImageInput.ts:47-48` | the text Apple Vision reads from them | Composer note on every desktop. Windows does not run Apple Vision (`recognizeImageText` false). Say text recognition is unavailable, or name the reader that is actually on. |
| `electron/transcriptSpeechModels.ts:55-56` | is not set up on this Mac | Speech errors. Windows speech is on. Say "this device". |
| `src/domain/speechModelDownload.ts:16` and `:34-36` | recording stays on this Mac | `speechDownloadSurfaceFor` maps Windows and Linux to `'mac'`. Say "this device", or don't use the Apple-speech surface on those desktops. |
| `electron/diagnosticBundle.ts:151` | ~/Library/Logs/DiagnosticReports… macOS keeps them | Included in every desktop diagnostic bundle. Windows: say this app does not collect crash reports; do not cite `~/Library`. |
| `electron/trackerRelay.ts:142` | add its root certificate to the macOS keychain | Shared tracker TLS error. Say trust the root on this device. Mac copy can still say Keychain. |
| `electron/runMcpServerSettings.ts:55` | kept on this Mac | Sign-in question for MCP, every desktop that has the screen. Say "this device". |
| `src/components/ComponentSourcesSettings.tsx:124` | A token is saved in the Keychain | Components download sources on every desktop. Windows: saved for this device (DPAPI), not Keychain. |
| `src/learn/kernel/kernelClient.ts:590` | Learn on this Mac runs in the sandbox helper… Sandboxed Agents | Windows Learn uses the Windows Python runtime and is not seatbelt. Say install the Python runtime in Settings → Components. |
| `src/platform/componentPlatformTypes.ts:170` | this Mac has N free | Install failure. Say "this device". |
| `src/platform/componentPlatformTypes.ts:184` | not supported on this Mac | Say "not supported on this device". |
| `src/components/panels/WelcomePanel.tsx:108` | Not required on Mac. | Set for every non-phone desktop, including Windows, and `plainSetupDetail` shows it. Say "Not required on this device." |
| `src/domain/modelAvailability.ts:26` and `electron/mlxServerPool.ts:15` | MLX chat is not installed on this Mac | If the MLX row is hidden, users should not hit this. If they do, say "this device". Prefer hiding the row. |
| `src/domain/modelAvailability.ts:158` | keep working without the Mac | Paired-Mac fallback. Hide that model on Windows (`lanSync` false). Don't tell a Windows user to download a model "without the Mac" for a row they should not see. |
| `src/domain/modelAvailability.ts:190` and `src/services/aiAgent.ts:93` | Poutine Agent (Python) is only available in the Mac desktop app | The harness still limits `agent` to `mac` (`harnessRegistry.ts`). Hide the model on Windows while that is true, and say "not available on this device" if a saved chat still selects it. Do not say "the Mac desktop app" on Windows. |
| `src/app/agentRunRevert.ts:15` | only available in the Mac app | If revert runs on Windows, say this device. If the method is absent, hide the action instead of naming the Mac. |
| `src/domain/codingAgentHarness.ts:64-65` | Mac desktop app, and "not available on Windows until it runs in a sandbox" | Windows is already in `desktopHosts`, and the row is `unsandboxed`, so the sandbox sentence must not appear. The Mac-app sentence is for host `other` only. |
| `src/services/trackerMirror/trackerMirrorService.ts:37` | Another Poutine window on this Mac | Lease message on every desktop. Say "on this device". |
| `electron/components/componentFeatures.ts:115,138,143,154` | not available on this Mac; needs a Mac with Apple silicon | Failure text. In progress because `componentFeatures.ts` is a WIN-BUGS file. On Windows, do not use these sentences for the Windows CPython lock. |
| `electron/components/componentRegistry.ts:36-37,61` | this Mac, macOS manages, Ollama app on this Mac | Darwin registry rows, filtered out of the Windows pane. Leave on Mac. In progress only because the file is in the WIN-BUGS list. |
| `electron/components/pythonComponents.ts:35,42,49,57` | Apple silicon; needs a Mac with Apple silicon | Mac MLX runtimes. Hide the rows (category 2). The purpose strings can stay on Mac. |
| `src/domain/componentStatus.ts:43` | Serves MLX chat models on this Mac with mlx-lm. | The Components status table always includes this row (`componentStatuses`). Hide the row when `mlx` is false; don't reword it for Windows. |
| `kinds/routine.kind.toml:201` and `:206` | If the Mac was asleep | Label on the routine form, which opens on every desktop. The runner is still a Mac (`deviceAssignment.ts`). Say "If the device that runs it was asleep" so a Windows editor is not told the field is about this computer. |
| `src/domain/deviceAssignment.ts:70-73` | Choose the Mac that runs it | Same form. Keep the Mac-only runner rule. Say "Choose the Mac that runs it" only when the assigned device is not a Mac; that part is true. The four warnings are acceptable Mac-runner copy, not "this computer is a Mac". Leave. |
| `src/components/RoutineObjectPanel.tsx:166,243` and `src/domain/routineCreation.ts:106` | Run on Mac now | Button label. Hide when this device cannot ask a Mac (`canRunRoutines` false and `lanSync` false). On iPhone and iPad, keep it. |
| `src/components/RoutineObjectPanel.tsx:210` | Preview is available on a Mac that has this vault open. | True. Leave, or hide the preview action with the button. |
| `src/app/routinePanelModel.ts:123` | Asked its Mac to run it | iOS and desktop status. Leave while the runner is a Mac. |
| `src/app/appCommandRunner.ts:212` | Unable to capture the Mac selection | Windows Send to Inbox reads the clipboard (`captureSelectionToInbox` true) and should not use this Accessibility sentence. |
| `src/app/appCommandRunner.ts:362` | Automatic Ollama restart is only available on macOS. | `ollamaAppRestart` is true on Windows (`windowsRestartOllama`). Say this device, or name Windows when the Windows restart is unavailable. |
| `electron/claudeSetupToken.ts:98` | Claude Code sign-in runs only in the Mac app. | Windows has Coding agents sign-in. Do not show this there. |
| `src/domain/consents.ts:88` | desktop MLX… On-device MLX has no tool channel | Consent on every desktop. Drop the MLX clauses where `mlx` is false. |
| `shared/poutine-rules/rules/menu-actions.yaml:212` | as in Safari and Chrome | Shortcut override text. If it is shown in the product, say "as in the browser". If it is only a registry note, leave it. |
| `src/components/PaperObjectPanelModel.ts:69` | Drawings are view only on Mac. | Paper opens on Windows; `paperDrawing` is false there too. Say view only on this device, not "on Mac". |
| `src/components/OnDeviceModelsSettings.tsx:34` and `:231` | `systemName()` is macOS unless the build is mobile | A Windows consent would say macOS downloads it from Apple. Hide the Apple system rows instead of renaming macOS on the Mac. |

`electron/secretStore.ts:95` already uses the Keychain sentence only when `platform === 'darwin'`. Leave it. The Linux keyring sentence is the Linux path. Leave it.

`src/components/settings/SecuritySettings.tsx` FileVault strings are the Mac branch (`!windows`). Leave them.

## Category 2. Controls to hide on Windows and Linux

A `platforms = ["desktop"]` key does not do this. Each row is the flag that should hide it.

| Control | Flag | Now | Action |
| --- | --- | --- | --- |
| Sidebar Set Up Mac Share / Enable Mac Share | `shareExtension` false | Hidden (`7bd48a0`) | Done. |
| Settings → Syncing While Devices Sleep | `lanSync` false (`platformMethod`) | Component returns null (`7bd48a0`) | Done for the visible section. The section is still registered for every desktop (`settingsSections.tsx` `backgroundSync`). Set `shown` from `lanSync` so an empty slot is not mounted. |
| Open FileVault Settings | Mac-only action; `fileVault` stays true so the BitLocker readout stays | Button hidden on Windows (`7bd48a0`) | Done. |
| Safari install button | `safariExtensionInstall` false | Omitted from the browser list | Done. Chrome stays (`browserClip` true). |
| Share Ollama (`ollamaShare`, platforms desktop) | `lanSync` false | Still registered for every desktop | Hide. In progress (`settings/ai.settings.toml`). |
| Speech choices Apple Speech, mlx-whisper, distil-whisper, canary, granite-speech | `mlx` false, and Apple Speech is not a Windows engine | `TranscriptSettings` shows every backend on every desktop | Hide those choices. Keep whisper.cpp on Windows. In progress (`appConfig.ts`). |
| MLX chat block in On-device models | `mlx` false | Always rendered. `platform: 'mac'` is hardcoded in `OnDeviceModelsSettings.tsx` | Hide the block. Pass the real device class into `useOnDeviceModels`. That hardcoded `'mac'` also pulls Apple Foundation Models and Apple SpeechAnalyzer rows (`platforms: ['mac','ios']` in the catalog). |
| Apple Foundation Models and Apple Speech rows | `appleFoundationModels` false; no Apple Speech on Windows | Shown because the screen pretends to be a Mac | Hide. |
| Components status rows "MLX chat" and "LAN sync helper" | `mlx` false, `lanSync` false | `componentStatuses` always emits both | Hide those two rows on Windows and Linux. |
| MLX model picker rows and "(Mac)" paired-Ollama rows | `mlx` false, `lanSync` false | Harness `everywhere` is `['mac','ios']`, but any caller that passes platform `mac` shows them | Filter with the capability row, not a fake Mac platform. |
| `shouldUseDesktopMlxBridge` | `mlx` false | True for every desktop build (`src/domain/mobileBuild.ts`) | False when `mlx` is false. |
| `platformRuntimePolicy().desktopMlx` | `mlx` false | Uses `host.mlx` from the raw bridge | Use `platformMethod('mlx')`. |
| `useComponentFeatureStatus` | local, but it calls `platformApi().componentFeatureStatus` | Bypasses the capability map | Call `platformMethod`. `localInference` is true on Windows, so this bridge stays up; the MLX feature must still be hidden by `mlx`. |
| Text recognition described as Apple Vision | `recognizeImageText` false | Section is `desktop`, so Windows shows it | Keep the Ollama controls. Remove the Vision sentence on Windows (category 1). |
| Run on Mac now | `canRunRoutines` false and `lanSync` false | Button still rendered in `RoutineObjectPanel.tsx` | Hide on Windows and Linux. Keep on iPhone and iPad. |
| Python agent in the picker | harness `platforms: macOnly` | Error text says Mac desktop app if a chat still selects it | Keep hidden on Windows until the harness lists Windows. Fix the error text (category 1). The Windows Components row may still install CPython for Learn; that row is not the picker. |
| Coding agents settings | `codingAgentSandbox !== 'none'` | Shown on Windows, which is correct | Do not hide. Fix the sandbox sentence (category 1). |
| Paired Mac Ollama (`LanOllamaSettings`) | mobile only | Not mounted on desktop | Leave on iPhone and iPad. |
| Sync when I get home | `mobileBuild && lanSync` | Not mounted on Windows | Leave. It uses `platformApi()` internally; that is safe only while the section is not mounted on desktop. If it is ever mounted on desktop, switch it to `platformMethod`. |
| Paper drawing tools | `paperDrawing` false | Editing stays off | Keep editing off. Fix the "view only on Mac" sentence. |
| Lock screen "Unlock with Touch ID" | `touchId` true on Windows for Hello | `AppLockScreen.tsx` has Face ID, Touch ID, Optic ID, Passcode, and no Windows Hello label | When the host is Windows, say Windows Hello or a password. Do not show Touch ID. |
| Default model memory line | n/a | Already "this device" (`cfbc4c4`) | Done. |

Linux, when a row is added later, should copy the Windows falses for `mlx`, `appleFoundationModels`, `shareExtension`, `safariMailClipping`, `safariExtensionInstall`, `sleepProxy`, `finderPathShortcut`, `paperDrawing`, `chromeOpensThroughMacApp`, and `recognizeImageText`, unless a Linux owner exists. Do not set those by editing `windows.yaml`, and do not add `linux.yaml` as part of the copy fix.

## User guide

`docs/user-guide.md` is what Help opens, so it is user-facing. It still starts as a Mac-only product.

Rewrite these lines. They describe behavior a Windows reader hits, or they deny the Windows app.

| Lines | Now | Action |
| --- | --- | --- |
| 3, 5 | "Poutine is a Mac app"; "There is no Windows app." | Say Mac, Windows, iPhone, and iPad. Do not say Linux is supported. Point Mac-only behavior at the Mac sections instead of the first sentence. |
| 80 | Reveal in Finder | Match the menu label (Explorer on Windows). |
| 560 | secure storage (Mac) or Keychain (iPhone/iPad) | Add Windows: DPAPI on this device. |
| 583 | macOS keychain for a company CA | This device's trust store. |
| 644, 900-902 | Apple Speech as the transcription story, including "On a Mac the choices are" | Windows choices are the engines that stay after category 2 (whisper.cpp), not Apple Speech. |
| 809 | default model on a Mac with 16 GiB | The in-app warning already says this device. Match it. |
| 814 | OS keychain | Mac Keychain, Windows DPAPI. |
| 816 | Claude Code, Copilot, and Codex on a Mac | Windows runs them unsandboxed. Don't say the macOS sandbox there. |
| 839 | Show in Finder | Explorer on Windows. |
| 840 | the Mac has room | This device. |
| 853 | saved on this Mac in `~/Library/Application Support/Poutine/...` | Windows path is not that folder. Say the app's component sources file on this device. |
| 864 | plain http only to this Mac | This device. |
| 917 | History stays on this Mac | This device. |
| 952 | System Settings → Network, Keychain | Mac steps. Windows uses the Windows proxy and certificate store. Split the bullet. |
| 962 | FileVault as the only disk encryption | Keep FileVault for Mac. Add BitLocker for Windows, matching Security settings. |

Leave these as Mac or iOS sections. Head them so a Windows reader does not follow them. Do not delete them.

Lines 11, 13, 36, 40, 44, 45, 46, 52, 53, 54, 55, 56 (LAN sync, sleep, push, Wake-on-LAN, sleep proxy, sync when I get home), 68 and 72 (remote sync described as Mac-only; Windows remote sync exists, so 68 and 72 need a Windows clause rather than a pure leave), 82 (mounted vaults "Mac, iPad and iPhone"), 101 and 107 (Finder catch-up and Duplicate), 324 (If the Mac was asleep), 470 and 480 (Mac window and Mac context menu), 575 and 582 (tracker mirror "runs on a Mac", "this Mac as the runner"), 682 (routine runner), 707 (Mac media keys), 813 and 817 (MLX and the sandboxed Python agent), 843 (status list including MLX and the LAN helper), 910 (MLX Install…), 922 and 955 (Safari clipper), 956 (Mac firewall and Accessibility), 964 (backups "on a Mac, iPhone or iPad"), 967 (restore on a Mac), 969 (APFS sparse bundle).

Lines that only say "this device" and were not listed above are already fine (466, 492, 527, 558, 562, 599, 965).

`docs/desktop-linux-windows.md` is a port note, not this inventory. It is behind the Windows capability row (sync and agents). Updating it is a separate doc fix, not a user-facing string in the app.

## Counts

| Bucket | Count |
| --- | --- |
| Already done behaviors | 6 (backup prompt, Mac Share hidden, sleep section hidden, BitLocker and Windows Hello, Explorer and this device, memory-fit "this device") |
| WIN-BUGS files marked in progress | 11 |
| Category 1 rows in progress (WIN-BUGS item 1) | 18 (the sandbox sentence is one row and two files: `codingAgentHarness.ts` and `electron/main.ts`) |
| Category 1 rows still open | 38, including 3 that say leave (`deviceAssignment.ts` warnings, the routine preview line, "Asked its Mac") |
| Category 2 controls | 22 (Mac Share, FileVault button, Safari install, and the memory line are done; the sleep section is hidden and still needs `shown` tied to `lanSync`) |
| User-guide rewrite rows | 14, covering lines 3, 5, 80, 560, 583, 644, 809, 814, 816, 839, 840, 853, 864, 900, 901, 902, 917, 952, and 962 (19 lines) |
| User-guide lines to keep and head as Mac or iOS | 32, plus lines 68 and 72, which need a Windows remote-sync clause instead of staying Mac-only |

## Order

1. Let WIN-BUGS finish the file list and item 1. Do not edit those files in parallel.
2. Hide by capability: MLX block, speech choices, Share Ollama, Components MLX and LAN status rows, Run on Mac now, and `shouldUseDesktopMlxBridge` / raw `host.mlx`.
3. Reword the still-open category 1 sites that remain visible on Windows (Finder menu, Keychain sentences, "this Mac" errors, backup path display if WIN-BUGS did not reach `BackupsSettings.tsx`).
4. Update `docs/user-guide.md` after the in-app strings, so the guide matches the flags.
5. Do not add `linux.yaml` and do not flip `windows.yaml` as part of the copy change.
