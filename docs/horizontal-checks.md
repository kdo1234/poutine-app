# Horizontal checks

Run this list before a large feature. Each check states the rule and how to run it. A line that says Read has no command: open the owner it names. Do not reintroduce a failure a check forbids.

The list cites existing principles only (STORE-4, STORE-5, STORE-7, STORE-12, UI-1, UI-2, UI-4, UI-5, SEC-1, SEC-6, SEC-7, SEC-8, SEC-9, SEC-10, SYNC-2, SYNC-9, PORT-1, KIND-1, RAT-1). It adds no principle id. The live owner list is [architecture/concern-owners.md](architecture/concern-owners.md).

Out of scope. Do not add these as checks: performance, install and first run, Windows, Learn scheduling, search ranking, vault file format, observability, release and signing, dependency policy beyond the install-script allowlist, memory and battery, and model behaviour.

## How to run

1. Duplication and ownership, from [code-quality-audits.md](code-quality-audits.md): `npm run concern-owners:check`, `npm run duplication:text`, `npm run duplication:shapes` (or `npm run duplication:audit` for the text and shape pair), `npm run knip`, `npm run dead-code:audit`, `npm run deps:audit`, `npm run race:audit`.
2. The count pins, without a full gate: `npx vitest run src/tests/principleRatchets.test.ts src/tests/concernOwners.test.ts`. Ratchet classes are [testing-strategy.md](testing-strategy.md#ratchet-classes). Do not edit a pin by hand. A count pin records the current size. It is not a ban, and it must not rise.
3. Strict typed lint: `npm run lint:typechecked:strict` (production `src/` and `electron/`). The wider pass, including tests, is `npm run lint:typechecked:audit`. A new failure is a failure of this list.
4. Scanners, commands only in [security-scanning.md](security-scanning.md): `npm run security:check` and `npm run prose:check`.
5. Read every check below whose run line says Read, in the area you are about to change. Fix a regression a check forbids.

## Quality

1. **A short write must not publish a truncated file.** `writeSync` can return fewer bytes than asked. `writeAllSync` in `electron/atomicWrite.ts` repeats the write, and the publisher refuses the rename when the size is wrong. Run `npx vitest run electron/atomicWrite.test.ts`. STORE-4. See [architecture/path-safety.md](architecture/path-safety.md).

2. **A copy must not become the original object.** A conflict copy or a second path must not be indexed or saved as the object's own file. STORE-12 (the object is the file named by its id). Read the index and the save path for a copy filed under the original id.

3. **A failed auto-commit is visible and retried.** A background git commit error must not sit silent until the next edit. Read the vault write queue for an error with no notice and no retry. UI-4 for the notice.

4. **A lock sweep must not remove a live git lock.** `electron/gitIndexLockRecovery.ts` removes locks past a short grace. A lock an open file descriptor still holds must stay, even when the mtime is old. Read that file.

5. **A save that drops a field records it, and a load never writes.** Unknown keys, tables and comments a save leaves out go to the conflict inbox. A settings or object load does not write the file back. STORE-4, ratchet `serialize-without-preserve`.

6. **Two windows must not clobber settings.** A full-file settings write from a snapshot taken at load replaces keys the other window saved. Read the settings write path. STORE-3 only keeps device settings out of the vault.

7. **A failed settings load must not save defaults.** An unreadable settings file is kept aside. The boot path does not replace it with defaults and write those. Run `npx vitest run electron/appSettingsFile.test.ts`. STORE-4.

8. **Settings recovery is visible.** A file that reverted to defaults, or a file that is not actually saving, must not look like a normal boot. UI-4 (a notice). Read the boot notice.

9. **One section's save does not wait on another section's draft.** A valid system prompt must still save while an unrelated TOML draft is invalid. Read the settings save path.

10. **Raw vault filesystem calls stay in the writer.** Concern `vault-fs-raw` counts write, append, copy, rename, unlink, rm and `writeSync` outside `electron/atomicWrite.ts`. Run `npm run concern-owners:check` and read the pattern in `scripts/check-concern-owners.mjs`.

11. **Synced ids do not come from `Math.random`.** A modulo of a random value biases the id. Eval sampling may use `Math.random`. Read other call sites.

12. **A secret compare is constant-time.** A bridge or bearer token compared with `!==` leaks through timing. The MCP bearer uses a timing-safe compare. SEC-1 for that bearer. Read any other secret compare.

13. **No in-place rewrite of an existing sqlite table on a device store.** A new sqlite shape is a new file. STORE-7.

14. **The index owner owns `busy_timeout`.** Callers do not set it themselves. Opening another version's file read-write only to read `user_version` is a bug. Read the index open path.

15. **A child that can hang has a bound.** Long-lived model servers go through the supervisor with `idleTimeoutMs`. RAT-1 `supervised-spawn-owner`. One-shot children (scripting, ffmpeg, git) need a timeout of their own. Read those spawns.

16. **A `fetch` that can hang takes an `AbortSignal`.** Request URLs are built with `URL`, not by concatenating a string. Read `fetch` call sites on a data path.

17. **No hand-joined vault paths.** The renderer must not build a vault path with a template, `split('/')`, `lastIndexOf('/')` or a private join helper. Index and queue payloads go through the one normaliser. PORT-1 for those payloads. Read a renderer join.

18. **One TOML and frontmatter parser.** A hand-rolled frontmatter regex is a second parser. STORE-4, concern `toml-parse-owner`.

19. **One local date key.** User-facing "today" and days-between do not use a UTC day (`toISOString().slice(0, 10)`). STORE-5.

20. **A data-path error is not swallowed.** An empty `catch`, a catch that returns a fallback, `.catch(() => undefined)` on a write, delete or commit, or a Swift `try?` on a data path, hides the failure. UI-4 ratchets `empty-catch`, `catch-default-return`, `noop-promise-catch`, `swift-try-question`, `python-except-pass`. RAT-1 `silent-save-catch`.

21. **Production type escapes stay counted.** `any`, `as unknown as` and `!` in production. RAT-1 `prod-explicit-any`, `double-cast`, `non-null-assert`.

22. **Typed lint catches a stringified object or a thrown non-error.** `no-base-to-string`, `only-throw-error`, `prefer-promise-reject-errors`, and the five `no-unsafe-*` rules (`argument`, `assignment`, `call`, `member-access`, `return`). Those five are errors in `npm run lint:typechecked:strict`. The other three are on `npm run lint:typechecked:audit`. RAT-1 `typed-no-base-to-string`, `typed-only-throw-error`, `typed-prefer-promise-reject-errors`, `typed-no-unsafe`.

23. **Async work is not sequenced with `setTimeout(…, 0)`.** `.then` stays on lazy imports. A floating `void` call is the size pin `void-calls`, not a ban. UI-4 `set-timeout-zero`, `then-outside-lazy-import`.

24. **Import cycles and layer edges only fall.** RAT-1 `import-cycles`, `layer-violations`. Run `npm run deps:audit`.

25. **Oversized modules get split when their owner is touched.** Size pins `app-tsx-lines` and `swift-plugin-source-lines`. There is no ratchet for every file over 1,000 lines.

26. **Dead files, dead handlers, unused exports.** Run `npm run knip` and `npm run dead-code:audit`. On demand. Not the commit gate.

27. **A production import is a declared dependency.** Run `npm run knip` and `npm run deps:audit`. Dependency-cruiser fails an undeclared package ([code-quality-audits.md](code-quality-audits.md)).

28. **Swift concurrency escapes stay pinned.** `nonisolated(unsafe)`, `Task.detached`, `NSLock`, `@unchecked Sendable`. RAT-1 `swift-nonisolated-unsafe`, `swift-task-detached`, `swift-nslock`, `swift-unchecked-sendable`.

29. **Swift file bytes go through the coordinated writer.** A `fileExists`-then-act, or a string-prefix path check outside the containment owner, is a bug. STORE-4 ratchet `swift-file-exists-guard` (a count pin). Concern `path-contain`.

30. **`JSON.parse` is not cast to a type.** A parse needs a validator, not `as T`. SEC-1 ratchet `json-parse-cast`.

31. **Race-shaped async on vault, git, sqlite or native work.** Fire-and-forget persistence, and an effect that sets state with no cancel. Run `npm run race:audit` ([code-quality-audits.md](code-quality-audits.md)). On demand. Not a commit-gate failure.

32. **Restore keeps what the backup does not hold.** Device-local state stays. Other leftovers move to a timestamped folder and are not deleted. The drill is [testing-strategy.md](testing-strategy.md#restore-drill). STORE-4 concern `restore-moves-leftovers`.

33. **A failed load is a notice, and every editor joins the flush.** A section must not vanish on a failed load, and the user must not see a raw stack. A debounced editor that is not registered with the quit, vault-switch and sync flush loses the last keystrokes. UI-4 for the notice. RAT-1 `raw-debounce-ms` for a hand-rolled debounce. Read the flush registration.

34. **Type-guard and abort helpers are the shared ones.** A hand-rolled abort or a bypassed type guard is a second copy. RAT-1 `hand-rolled-abort`.

35. **An assumed invariant has a check that fails when it breaks.** An invariant is a condition the code already assumes, with no check that fails when it is broken. Enforce it in the owner that already exists. Do not add a framework. Do not loosen an invariant that already fails closed. An edit must not change `createdAt` (`createdAtChangeError` in `src/domain/objectSchemas.ts`, refused by `saveObjectThroughBoundary`). A review session's reveal, reviewed count and relearn queue stay consistent (`reviewSessionViolation` in `src/domain/flashcardReviewSession.ts`), and the store keeps grades and undo snapshots the same length (`reviewSessionStoreViolation` in `src/app/reviewSessionStore.ts`). STORE-4 for `createdAt`. Read the owner when you rely on a new invariant.

36. **An implicit state machine names its legal states.** Two or more booleans, status strings or phase flags whose combinations include states that cannot happen need one union and one transition function in the module that already owns the behavior. Do not add a state-machine library. Dictation is `DictationPhase` in `src/app/transcriptionState.ts`: idle, recording, transcribing. A stop while the microphone prompt is still open cancels that start, and recording and transcribing cannot both be true. Read a new pair of flags the same way.

## Security

37. **A packaged app drops dev launch seams.** `ELECTRON_RENDERER_URL`, `POUTINE_*` test paths, a helper-binary override, a file trust store, `--vault`, and Chromium's remote-debugging switches. `electron/devOnlyEnv.ts` returns nothing when the app is packaged. SEC-1, concern `packaged-env-seams`. Run `npx vitest run electron/devOnlyEnv.test.ts`.

38. **An iOS script handler serves only the top-level app frame.** A sub-frame or another origin reaches no plugin. SEC-1, ratchet `unwrapped-script-message-handlers`, `FrameCheckedScriptMessageHandlerSuite`.

39. **Backup encryption is authenticated.** New backups use AEAD (AES-GCM). Read the backup store for `openssl enc -aes-256-cbc` and for CBC. SEC-6 covers hostile archive layout, not the cipher.

40. **The app window is sandboxed on purpose.** `sandbox: true`, no `<webview>`. A default that can change is not enough. SEC-1 `src/tests/electron-security.test.ts`. Semgrep webPreferences rules are in [security-scanning.md](security-scanning.md).

41. **A dripping LAN peer cannot hold every pre-auth slot.** The cap is a total pre-auth deadline plus a per-address limit, not only an idle timeout per frame. Read the pre-auth cap. SEC-8 covers sealed frames and pairing.

42. **Install scripts do not run on `npm ci`.** `.npmrc` sets `ignore-scripts=true`. The allowlist is the concern `install-scripts-allowlist`, rebuilt by `npm run deps:rebuild`. Run `npm run concern-owners:check`. See [security-scanning.md](security-scanning.md).

43. **A browser-panel download is not a silent flood.** Sessions and download policy live in one installer. SEC-1 concern `electron-session-policy`.

44. **Secret files are written atomically, mode 0600.** A plain `writeFile` of a secret can tear and leave a lost key. Concern `atomic-write`. See [architecture/secrets.md](architecture/secrets.md).

45. **Logs go through the allow-list redactor.** Paths, emails, phone numbers, short keys and error text do not survive. Every persisted log uses the wrapper. SEC-7, ratchet `redaction-bypass-log-calls`. Run `npx vitest run src/services/logRedaction.test.ts`.

46. **Clear browsing data erases.** History opens with `secure_delete` and is vacuumed on clear. The browser partition's storage and cache are cleared too. UI-2 concern `sqlite-open-without-secure-delete`.

47. **An agent run leaves no second home.** No symlink of a session folder into the user's home. Telemetry is off on the child. SEC-10 ratchet `child-spawn-without-telemetry-off`.

48. **Agent scratch is swept after a crash.** Prefixed temp dirs are removed at startup, not only on the normal exit. Read `electron/agentScratchSweep.ts`.

49. **Bonjour TXT is only a version and a rotating tag.** No device id, name, repo, vault id or port in the clear. SEC-8 (`lanDiscoveryTxtCarriesOnlyVersionAndTag`).

50. **A hosted git remote is private before a push.** The check asks the forge and refuses a public repo. SYNC-9. Read `swift/PoutineGitCore/Sources/PoutineGitCore/RemoteRepositoryPrivacyCheck.swift`.

51. **Vault-side logs have one retention owner.** Day logs, diagnostics and the agent-run log are pruned by that owner only. Concern `vault-log-retention`.

52. **One web-search URL.** The configured engine, not a hard-coded host in a menu. UI-2 concern `web-search-url`.

53. **The device index is not a second backup of note text.** The index folder is excluded from device backup, and a writable sqlite file opens with `secure_delete`. See the Device backups note in [technical-guide.md](technical-guide.md). Run `npx vitest run src/services/readModel/nodeSqliteConnection.test.ts`.

54. **A keychain write updates in place.** Delete-then-add loses the item when the add fails. Read the secret store.

55. **A local compose file has no static password.** There is no share-consume path that nothing reads, and no privacy-policy struct that nothing reads. Read a compose file, a share handler, and a privacy-policy type before adding one.

## UX

56. **Text uses the native context menu.** Cut, Copy, Paste, Look Up and spelling stay. The app may add items. It must not replace the text menu. One registration, `electron/contextMenu.ts`. UI-1, concern `context-menu-owner`. See [ui-component-strategy.md](ui-component-strategy.md).

57. **App shortcuts still work while the browser panel is focused.** Keys from that view go through the same matcher (`before-input-event`), not a second accelerator table. Read the browser-panel key path.

58. **A Mac share keeps every item the sheet accepted.** MIME comes from the type system. A failure is logged, not dropped. The staging helper is the one iOS already uses. Read the share path in [technical-guide.md](technical-guide.md) (Mac Quick Entry And Share).

59. **The app theme reaches native UI.** `nativeTheme.themeSource` follows the setting, and the window background matches. Read `electron/appearanceTheme.ts`.

60. **Reload and DevTools are not in a packaged build.** The View menu in a release build has no reload role and no toggle-devtools role. Read the menu builder.

61. **The clipboard fallback skips concealed and transient pasteboard types.** It must not snapshot or restore password-manager data. Read the clipboard fallback.

62. **The menu bar matches the Mac layout.** Settings is in the app menu and ends with an ellipsis. The Window menu has the window role. Help has the help role and opens the bundled guide. Close Window has its chord. UI-1 `poutine/one-ellipsis` for the dots. Read the menu builder for the rest.

63. **The menu-bar icon is a template image.** A colour icon at tray size does not follow the menu-bar appearance. Run `npx vitest run electron/windowChromePolicy.test.ts` and read `trayIconPolicy`.

64. **The tray opens the saved session.** "Open" with no window must not call the window constructor with an empty session. The Dock path restores the session. Read that path.

65. **A window stays on screen.** There is a minimum size. A restored frame whose title bar misses every display is clamped. New windows cascade from the focused window. `minWidth` is set from `electron/windowChromePolicy.ts` via `electron/main.ts`. Read the clamp and the cascade.

66. **Edit Undo reaches non-text actions.** Undo and Redo call the web contents undo when an editor is focused, and the app undo stack otherwise. Read the Edit menu handlers.

67. **Haptics, if present, have one owner and four moments.** Long-press, task done, drag lift, swipe commit. Read the haptic owner before adding another call.

68. **The iPad menu and hardware keys come from the command registry.** A hand-kept short list of key commands is a bug. Read the iPad command list against the registry.

69. **Dock and drag-out.** A drag out of the app is `startDrag` of a file inside a vault that window mounted. SEC-1. Run `npx vitest run electron/objectDragOut.test.ts`. Read the Dock menu and the dock-icon drop when you change them.

70. **A list-row swipe is built by the row owner.** Done and Delete are not a second row implementation. UI-2. Run `npx vitest run src/tests/listRowOwnerGuard.test.ts`.

71. **No runtime Dock-icon swap.** The system draws the bundle icon. `dock.setIcon` must not override it. Read for that call.

72. **The app menu is not rebuilt from a sync settings read on every focus.** Open Recent can clear. Read the focus handler.

73. **A destructive confirm is the platform dialog.** No `window.confirm`, `alert` or `prompt`. Restore and Restore Fresh ask first. The button names the action. SEC-1 and UI-4, ratchet `window-dialogs`.

74. **Reset view does not drop unsaved drafts.** If the flush fails, the reset does not run. STORE-4 for a vault switch that refuses while a draft cannot be saved. Read the reset action.

75. **Shortcut text matches the registry.** The user-guide table is generated from the command registry, not typed by hand. Concern `accelerator-unique` (two sources must not claim one chord). Read a hand-written chord.

76. **A person never sees a raw error, a path or a dev command.** Stacks, `error.message`, git stderr and npm scripts stay internal. UI-4, ratchet `npm-run-user-strings`, concern `error-message-reason`.

77. **Docs match the screen, and one action has one name.** The sidebar does not claim token counts it does not show. Reindex has one name. Extractor help matches the extractor. The guide's menu list matches the menu. Read [user-guide.md](user-guide.md) against the screen.

78. **The feature is named Remote Sync.** The sync panel must not say there is no network while a remote is on. Read the sync panel copy.

79. **A field error is on the field.** Not a note against a whole settings file, and not an alert the field does not point at. `aria-invalid` and `aria-describedby` (or `aria-errormessage`) tie them. UI-4. Run `npx vitest run src/components/FieldError.test.tsx`. Read each settings section you change.

80. **Delete, permission and pairing copy say the real thing.** Delete says how to undo. A permission string matches the permission and the device. Pairing copy is plain, and the button and the guide use the same verb. Read that copy when you change it.

81. **Labels are short, consistent, and use the ellipsis character.** Menu items that open a further step use "…", not three dots. One concept has one name. Context menus stay sentence case. UI-1 `poutine/one-ellipsis`. RAT-1 `slice-ellipsis` (a count pin). Read case and wording.

82. **The lock and a modal own the screen.** The lock sits above every popup. A modal traps Tab, marks the app inert, and suspends app shortcuts except the native quit, hide and minimize chords. One Escape stack: only the top layer handles Escape. UI-5. Run `npx vitest run src/app/useLockState.test.tsx src/components/modalLayer.test.tsx`. Ratchets `modal-suspends-app-keys`, `escape-listener-files`.

83. **Focus returns.** A dialog restores the invoker, or the nearest live ancestor. Closing a tab moves focus to the new tab or its panel, not to the document body. UI-5, concern `focus-restore-owner`.

84. **An IME composition owns Enter and Escape.** A composing Enter must not run a palette item, send a chat or close a dialog. UI-5 ratchet `ime-unguarded-enter-escape`. Read `src/app/keyboardMatch.ts`.

85. **Letter shortcuts follow the layout letter.** Command-Z on AZERTY is the key that types Z, not the physical W key. Digits keep the physical code. Run `npx vitest run src/app/appKeyHandler.test.ts`.

86. **Command-K in the note is Link only with a selection or inside a link.** Otherwise it is the palette. `noteEditorKeyAction` in `src/app/keyboardMatch.ts`, covered by `src/app/appKeyHandler.test.ts`.

87. **A menu is keyboard-operable.** Focus starts on the first item. Arrows, Home, End and type-ahead move. Enter activates. Escape closes and restores the invoker. UI-5. See [ui-component-strategy.md](ui-component-strategy.md) (Modal and Menu Layers).

88. **A long list is not one Tab stop per row.** Combobox options use `aria-activedescendant`. A dock list is one tab stop. The sidebar uses the same roving rule. UI-5. Run `npx vitest run src/components/rovingFocus.test.tsx` for a group that is one tab stop. Read the sidebar.

89. **A command that opens a tab uses the placement owner's group rule.** The palette must not hard-code a group against that rule. Read the palette placement.

90. **A chord must not also fire a system Service.** When you bind a chord, check it on a Mac against the Services menu. Read the binding.

91. **Escape in the note editor does not drop focus on the document body.** Tab inside the editor stays indent. Escape moves to the panel header. Read the note key handler.

92. **A tablist contains only tabs.** Close buttons sit outside the tablist. Each tab controls a tabpanel. UI-5 ratchet `tablist-non-tab-children`. Run `npx vitest run src/components/WorkspaceTabs.test.tsx`.

93. **A dock row has no control nested in a control.** The row is one button. Moves are on the row (Option-arrows) and in the context menu. UI-2 and UI-5. Run `npx vitest run src/components/ObjectList.test.tsx`.

94. **Theme tokens pass contrast, including Increase Contrast.** Text pairs meet 4.5:1 on the surfaces they use. Field borders that are the only edge of a field meet 3:1. Increase Contrast sets tokens for both themes. UI-5. Run `npx vitest run src/styles/themeContrast.test.ts`. Ratchets `token-contrast-failures` and `prefers-contrast-theme-coverage`.

95. **A live region does not re-read a ticking timer.** The chat working line keeps static text. The clock is hidden from the live region. A finished reply is announced once. UI-4 ratchet `live-region-with-timer`.

96. **Show answer moves focus to the answer.** One reveal helper moves focus to the answer. Read the reveal helper.

97. **A Learn visual has a text alternative.** An `aria-hidden` drawing sits in a figure whose caption says what it shows. Series are not told apart by colour alone. UI-5 ratchet `viz-without-text-alternative`, concern `viz-frame`.

98. **Targets meet the size floor.** 24 CSS px on desktop, 44 pt on iOS. A labelled control may use the label as the target. Do not disable the axe target-size rule. Ratchet `axe-disabled-rules`.

99. **Each visible panel has a heading.** `src/components/WorkspaceTabs.tsx` renders an sr-only `h1` per panel. The sidebar header is `role="banner"`. Do not disable axe `page-has-heading-one` (`axe-disabled-rules`).

100. **The note editor has a real name and is multiline.** The accessible name is "Note body", not the editor library's default. `aria-multiline` is set. The format bar is a toolbar with a label. Read `src/components/MarkdownBodyEditor.tsx`.

101. **Scaled text is not clipped with no ellipsis.** At the large type sizes, a single-line label that overflows uses ellipsis and a tooltip, or it wraps. Read the label you change at a large type size.

102. **Reduce Motion covers CSS and scripted scroll.** One CSS block. Scripted scroll goes through `scrollBehavior()`, which jumps when motion is reduced. UI-2 concerns `reduced-motion-owner` and `smooth-scroll-unguarded`.

103. **Reduce Transparency is honoured.** Translucent blurs have a `prefers-reduced-transparency` rule that makes them opaque. `src/styles/themeContrast.test.ts` reads that block in `src/styles/theme.css`.

104. **The iOS accessibility audit covers the main screens.** Chat, Learn review, Calendar and an iPad run, not only the first iPhone surfaces. When you change those screens, run `POUTINE_SIMULATOR_ONLY_TESTING=AppUITests/AccessibilityAuditUITests npm run mobile:simulator:ui-test` through `scripts/heavy-run.sh`. It is not in the unit gate.

105. **iOS text follows Dynamic Type, with the in-app size as an offset.** UI-5. Read `src/platform/systemTextScale.ts`. Known gap on UI-5: held to 2×, and desktop has no system text size.

106. **Settings controls match what the machine can do.** A transcript backend that is not installed is not offered as if it were. Lock controls stay available when Touch ID is absent. A control's label matches the values it accepts. Read the settings section you change.

## Duplication

107. **Text clones.** Five or more lines, fifty or more tokens, code and Swift and JSON and YAML. Markdown is omitted. Run `npm run duplication:text`. UI-2. The strict ceiling is the threshold in `.jscpd.json` (ratchet `jscpd-clone-percentage`). The measured percentage and clone count are size pins. A file may gain at most four duplicated lines over `config/duplication-baseline.json`. This command is also the check for same-name function clones.

108. **Repeated object-literal shapes.** Run `npm run duplication:shapes`. The report is on demand ([code-quality-audits.md](code-quality-audits.md)). Not a commit gate.

109. **One behaviour, one owner.** Run `npm run concern-owners:check`. The shapes and their owners are [architecture/concern-owners.md](architecture/concern-owners.md). A new match, or a pin that rises, fails. RAT-1.

110. **A kind is a descriptor, not an edit in dozens of files.** Run `npm run kind:new` and `npm run config:check`. KIND-1, KIND-2.

111. **One merge engine.** A second reference rewriter or a second field merge is a fork. SYNC-2. Read for a second merge.

112. **One list row.** Every row is built by the row owner and drawn by the shared row. UI-2. Run `npx vitest run src/tests/listRowOwnerGuard.test.ts`.

113. **A lazy import does not cache a rejection.** A failed chunk load can be retried. RAT-1 `lazy-import-memo`.

114. **One backoff.** A hand-rolled `2 ** attempt` or a second Retry-After parser fails the owner check. Concern `backoff-owner`.
115a. **One HTTP client.** A second `*Http*Error` or `*Fetch*Error` class, or a second Retry-After reader outside `src/domain/httpClient.ts`, `httpRetry.ts` and `trackerHttp.ts`, fails the owner check. Concern `http-client-owner`.

115. **Spacing and theme tokens are not copied.** Raw pixel spacing and a second theme-token block are drift. RAT-1 `raw-px-spacing` (a count pin). UI-1. The token system is [ui-component-strategy.md](ui-component-strategy.md).

116. **A shared helper is declared once.** Clamp, path join, edit distance, base64, and the other helpers named on UI-2. UI-2 concerns `shared-helper-declaration` and `shared-helper-inline` (the helper's body written inline).

117. **One equality, one external store, one quantity format.** A new equality helper, a hand-rolled external store, or a second model-size format is a failure. Ratchets `json-stringify-equal`, `equality-helper-declarations`, `external-store-listener-sets`. UI-2 display pins `display-tofixed-tsx`, `display-bytes`, `display-relative`. Do not start locale-format work to close a display pin (see Not checks).

118. **A main-process failure is an app notice, not its own path.** No `dialog.showErrorBox` outside the Restart Poutine box, no `*-failed` OS notification with no `app:notice` beside it, no `ipcEvents` row named for a failure. UI-4, ratchets `main-error-box`, `main-failure-os-only`.

## Not checks

Translated copy is not a check. Do not add a catalog of strings, a locale owner, locale-format APIs, plural rules, a pseudo-locale, or a direction system. The pins `plural-ternaries`, `locale-compare`, `locale-intl`, `intl-reassembly` and `physical-side` are counts under RAT-1. They are not a request to start that work. A visible wrong English string is ordinary copy: fix the string.

## After the commands

Read the section you are about to change. A UI change walks keyboard, focus, contrast and the native menu against the UX section, using [ui-component-strategy.md](ui-component-strategy.md) for the owner. A security or privacy change re-reads the Security section and runs `npm run security:check`. A new module or a moved helper runs the duplication commands and `npm run concern-owners:check`.
