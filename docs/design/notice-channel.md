# Design: one notice channel from main to the notice store

Status: BUILT, units 1-8 (the guard is unit 8: ratchets `main-error-box` and `main-failure-os-only` and the
failure-row allowlist test in `src/tests/principleRatchets.test.ts`). Ledger item L266
(FIN-UI-1 left it as "needs a design ruling"). The text below is the design as proposed.

## The problem

A user sees a failure only as an app notice (UI-4): `publishAppNotice` in `src/app/appNoticeStore.ts`
gives it a ref and draws it in the tray. But failures that start in the main process or in a service
reach the user by several unrelated paths, each with its own copy rules, its own dedup and its own
test. Three of them are the ones L266 names: `AppErrorEntry`, the routine-notify gate and
`notifyFailure`. The cost: the same failure can show twice, show with different words, or not show
in a window that has no listener.

## What reaches the user today

Renderer side (already in the notice store, but through side doors):

- `AppErrorEntry` (`src/services/vaultFileErrorMessage.ts:14`, `{ path, message }`) is built by
  `appErrorEntry`, `vaultWriteErrorEntry` and `vaultWriteFailureEntry` there, with the sentence
  already made. It enters the store through `showAppError`, `resolveAppErrors`,
  `resolveAppErrorOperation` and `useListedAppErrorNotices` (`src/app/appNoticeStore.ts:327-380`).
  It is also held as state: `vaultConfigFileErrors` in `src/app/contexts/VaultSettingsContext.tsx`
  and `setVaultConfigFileErrors` in `src/app/useVaultBoot.ts:403`. About 30 files under `src/app/`
  use `showAppError` or the setters.
- The routine-notify gate: `RoutineRunNotify` and `tellRoutineTickResult`,
  `tellRoutineApprovalsExpired`, `tellRoutineApprovalsWaiting` in `src/app/routineRunNotices.ts`.
  Each routine outcome does two things: `publishAppNotice` for the tray, and `notify(kind, title,
  body)` for an OS notification. The gate decides which of the two (a sandbox run's failure is
  skipped here because main posts it; a retry is told once; `needsApproval` is skipped).
- Store-owned helpers that already take typed input: `publishPermissionDenied`,
  `showVaultReadErrors`, `showRestoreRecoveredNotice`, `showVaultCommitHealth`,
  `showUnrelatedHistoryQuestions`, `reportUiPromiseFailure`.

Main to renderer (the events table `src/platform/ipcEvents.ts`, sent by `electron/ipcEvents.ts`):

- `vault:readErrors` (`VaultReadErrorsEvent`), `vault:commitHealth` (`VaultCommitHealth`),
  `vault:restore-leftovers`, `restoreProgress`: each has its own row, its own preload listener
  (`electron/preload.ts`, e.g. line 158) and its own renderer hook that calls a `show...` helper.
- `diagnostics:mainProcessError` (`MainProcessError`, `src/platform/mainProcessErrorTypes.ts`): a
  typed code with a ref, recorded in the diagnostics tail. It is the closest thing to a typed
  channel today, but it does not reach the tray.
- `agent:run-logged` (`AgentRunLogEntry`) and `lan-sync:event` (`SyncEvent`): the renderer decides
  whether the entry is a failure to tell.

Main alone (never reaches the tray):

- `notifyFailure` (`electron/agentRunRecorder.ts:71`, wired at `electron/main.ts:4323` through
  `electron/agentRunServices.ts` lines 50 and 126): a scheduled sandbox run failed, so main calls
  `showSystemNotification('agent-run-failed', ...)`. No tray notice, no ref. The run log has the
  detail; the renderer's `tellRoutineTickResult` skips this case on purpose (see above).
- `dialog.showErrorBox` at `electron/main.ts:3249` (Quick Entry clipboard), `:3282` (Send to
  Inbox) and `:3318` (Restart): a modal box with `errorMessageOr` text. These bypass UI-4 (a ref,
  no raw message).
- Process-level errors: logged, then sent as `diagnostics:mainProcessError`.

## What the notice store already owns

From `docs/ui-component-strategy.md` ("NoticeCard", "The polite status region") and
`src/domain/appNotices.ts`: the `AppNotice` model (`key`, `noticeClass`, `title`, `message`,
`ref`, `action`, `oneOff`, `onDismiss`), the key-based replace and resolve, dismissal with a
re-show timer, the tray (`NoticeCard`), the polite live region (`announceAppStatus`), and the
action runner (`runAppNoticeAction`). It owns copy in `src/domain/appNotices.ts` (named builders
such as `routineRunFailedNotice`). It does not own: where a failure comes from, the OS
notification (that is `useNotifications` and main's `showSystemNotification`, with
`NotificationKind` in `src/domain/notificationContent.ts`), or any message from main.

## Proposal

One channel, one payload, one renderer subscriber.

### The channel

One new row in `src/platform/ipcEvents.ts`: `'app:notice'`, carrying a typed `NoticeEvent`. Main
sends it only through `sendIpcEvent` / the vault-window broadcast (`sendToVaultWindows`) from
`electron/ipcEvents.ts`; the preload exposes one `onNotice` listener through `onIpcEvent`. The
existing guard `electron/trustedIpc.test.ts` already requires every sent and listened event to be
on a row, so the channel is checked for free.

### The payload: codes, not sentences

```ts
type NoticeEvent = {
  /** Replaces or resolves the notice with this key (same key = same problem). */
  key: string
  op: 'raise' | 'resolve'
  /** One closed set; the renderer maps a code to words in src/domain/appNotices.ts. */
  code: NoticeCode            // 'vault-write-failed' | 'agent-run-failed' | 'vault-read-failed' | ...
  /** Slots the copy needs: ids, a relative path, counts. Never a sentence, never a stack. */
  subject?: { root?: string; path?: string; objectId?: string; name?: string }
  /** Node errno, IPC-carried code or CodedError code: the cause, as the UI-4 rule asks. */
  cause?: string
  /** Main's ref when main already logged the event; the store adds one if absent. */
  ref?: string
  /** How the user can act: an app command id (PoutineAppCommand), validated by the existing table. */
  command?: PoutineAppCommand
}
```

Rules: the sentence is built only in the renderer, from `code` and `cause`, by the one copy owner
(`src/domain/appNotices.ts` plus `vaultFileErrorMessage.ts`'s known-failure table, which moves
there). `NoticeCode` is a closed union, validated at the IPC edge (SEC-1: the renderer treats the
payload as untrusted data; it does not render `subject.name` as markup, SEC-2). A window ignores a
`root` it does not show.

### The renderer side

One subscriber (`useMainNotices`, mounted once by the shell) turns a `NoticeEvent` into
`publishAppNotice` or `resolveAppNotice`. `AppErrorEntry` becomes the same shape with a
renderer origin: `{ code, subject: { path }, cause }` in place of `{ path, message }`, so the
message is made at publish time, not at the producer. `showAppError(entry, { supersedes })` keeps
its `supersedes` meaning as the notice `key`. `vaultConfigFileErrors` state is read from the store
instead of held in a context.

### The routine-notify gate

The gate becomes one function in the store module, `tellOutcome(outcome)`, returning
`{ notice?: AppNotice; os?: NotificationKind }`. The routine code stops calling `notify` and
`publishAppNotice` separately. The decision "main already posted the OS notification" becomes a
field on the event (`osPosted: true`), not a comment and a skipped branch.

### `notifyFailure`

Main's `notifyFailure` keeps the OS notification, and also sends `{ op: 'raise', code:
'agent-run-failed', subject: { root, name: entry.agentName }, ref }` so a window that is open shows
the tray notice with a ref and an action to open the run log. With the event carrying
`osPosted: true`, the renderer posts no second OS notification.

### The OS-notification path stays separate

`NotificationKind`, `notificationContent` (privacy and lock copy), `showSystemNotification`,
`useNotifications` and the `app:notify` invoke do not change. A tray notice and an OS notification
are two surfaces for one outcome; the channel carries the outcome, and `os` / `osPosted` say which
surface already ran. Merging them would put lock-screen privacy rules (C5) into the tray path, so
we do not.

## Ownership and principles

| Piece | Owner | Principles |
| --- | --- | --- |
| `NoticeEvent`, `NoticeCode` (types, validation) | new `noticeChannel.ts` in `src/platform/`, next to `mainProcessErrorTypes.ts` | SEC-1, APP-3 |
| Event row and sender | `src/platform/ipcEvents.ts`, `electron/ipcEvents.ts` | SEC-1 |
| Code to words | `src/domain/appNotices.ts` | UI-4, UI-2 |
| Publish, resolve, dedup, tray | `src/app/appNoticeStore.ts` | UI-4, UI-2 |
| Subscriber | new `useMainNotices.ts` in `src/app/`, mounted by the shell | APP-1 (no logic in the shell) |
| OS notification | `electron/main.ts` `showSystemNotification`, `src/components/useNotifications.ts` | UI-2 |
| Raising in main | the module that fails, through an injected `raiseNotice` dep (like `notifyFailure` today) | APP-5, PORT-1 |

`docs/ui-component-strategy.md` gets a line naming the channel when unit 1 lands (AGENTS.md rule:
update it before adding the primitive). Principles touched: UI-4 (all errors through the notify
owner; its Known gaps R14 "free-text IPC failure" shrinks), SEC-1, UI-2, STORE-4 (no failure is
silent: main's `showErrorBox` and `notifyFailure` paths gain a tray record). No new Known gap is
needed if all units land; between units the old paths stay listed under UI-4.

## Move order

Each unit is independent, lands alone and leaves the app working. Each has its own test.

1. **Channel and subscriber, no producers.** Add `NoticeEvent` / `NoticeCode`, the `'app:notice'`
   row, preload `onNotice`, `useMainNotices`. Test: a `raise` event publishes a notice with a ref; a
   `resolve` removes it; an unknown code or a foreign `root` is dropped (`appNoticeStore.test.tsx`
   style); `trustedIpc.test.ts` passes with the new row.
2. **Code table for copy.** Move `vaultFileErrorMessage.ts`'s known-failure table behind
   `noticeCopy(code, cause)` in `src/domain/appNotices.ts`. Test: each `NoticeCode` maps to non-empty
   copy with no path or stack; ENOSPC / EDQUOT / EACCES text unchanged.
3. **`notifyFailure` raises a notice.** Main sends `agent-run-failed` with `osPosted`. Test:
   `electron/agentRunRecorder.test.ts` (sent once per failed scheduled run, not for a user-stopped run);
   a renderer test that no second OS notification is posted.
4. **Main's three `showErrorBox` sites.** Replace them with `raiseNotice` (codes
   `quick-entry-failed`, `send-to-inbox-failed`, `restart-failed`). Test: unit tests with a fake
   sender; the ratchet in unit 8 shows the count fall.
5. **Read errors, commit health, restore leftovers.** Fold `vault:readErrors`, `vault:commitHealth`
   and `vault:restore-leftovers` into the one row, one at a time (three commits). Test: the
   existing `show...` tests move to the event form; the old rows are deleted (no compat, PROD-2).
6. **`AppErrorEntry` to a code entry.** Change the type, the three entry builders and the ~30
   callers with a codemod (`scripts/dev/codemods/`, dry run first). Drop the context copy of
   `vaultConfigFileErrors`. Test: `useVaultBoot.test.tsx`, `saveFlushBehaviour.test.ts`,
   `appNoticeStore.test.tsx`.
7. **The routine gate.** Replace `RoutineRunNotify` plus `publishAppNotice` pairs with
   `tellOutcome`. Test: `routineRunNotices` tests for every case in the doc comment (finished,
   failed, retry, needs approval, sandbox failure posted by main, agent not started).
8. **The guard** (see below).

Units 1 and 2 first; 3 to 7 are independent of each other.

## Risks

- Double notification: tray plus OS for one failure. Mitigation: `osPosted` plus unit 3's test.
- A window missing the event (opened after it fired). A `raise` that matters must be re-sendable:
  main keeps standing problems (read errors, commit health) as state it re-sends on window load,
  as it does today for those rows. One-off outcomes (`oneOff`) are not replayed.
- Code explosion: a closed `NoticeCode` union grows with every new failure. That is the point (UI-4:
  told apart by code), but each code needs copy and a test row; unit 2's test is the gate.
- The `AppErrorEntry` codemod touches many files at once. Do it after units 1-2 so the type it
  targets already exists; keep it to one commit and run `npx tsc -b`.
- Rename of `path` semantics: `AppErrorEntry.path` also keys resolve-by-path (`resolveAppErrors`). The
  new `key` must be built from `code` and `subject.path` the same way, or a save would no longer
  clear its own failure. Pin this with a test before the codemod.
- Main must never put a message, path outside the vault or a stack into `subject` (SEC-7 redaction).

## The guard

Unit 8 adds ratchets and a rule in `src/tests/principleRatchets.test.ts`, listed in the UI-4 block:

- `main-error-box`: count of `dialog.showErrorBox` in `electron/` outside the process-crash handler
  (0 after unit 4).
- `main-failure-os-only`: any `showSystemNotification(` with a `*-failed` kind that is not next to a
  `raiseNotice` call in the same function (0 after FU-DOWNLOAD-FAILED-NOTICE: the browser download-failed notice).
- `notice-sentence-in-main`: an object literal with a `message:` string sent on `'app:notice'`
  is a type error already (the payload has no sentence field); the test proves it with a planted
  violation through `scripts/mutation-check.mjs`.
- A test that every `ipcEvents` row whose name matches `error|failed|health` is `'app:notice'` or on
  an allowlist with a reason, so a new ad-hoc failure row fails the commit gate.

Each guard is proven with `scripts/mutation-check.mjs` on a planted violation, as AGENTS.md asks.

## Decisions for you

1. Is one closed `NoticeCode` union right, or do you want per-area unions (vault, agent, app)?
2. Should `notifyFailure` also raise a tray notice, or stay OS-only because the run log is its record?
3. Are the three `showErrorBox` sites meant to stay modal (they may fire when no window is open)?
   If so, unit 4 keeps the box and adds only the tray record when a window exists.
