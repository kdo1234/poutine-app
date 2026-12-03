# Poutine User Guide

Poutine is a vault-backed app for chats, tasks, people, projects, notes, transcripts, search, dictation, browser clipping, and local or cloud model workflows. The Mac, Windows, iPhone, and iPad apps share the same vault file formats and a local Git repository on each device.

A Mac, iPhone, or iPad can run on-device MLX models and sync directly over the local network (LAN Sync). Windows does not offer MLX, Apple Foundation Models, or LAN pairing. A Mac or a Windows PC can sync and back up a vault through a private git repository (Remote Git Sync), which reaches devices that never share a network. Android, beyond a read-mostly tablet test build, is deferred.

Paper is a portrait digital-paper record, stored as `paper/` in the vault. A paper page has a top metadata row for date, name, project, task, and participants, followed by task or note rows. The reusable model stores handwriting recognition status and recognized ASCII for linked task and note records.

## LAN Sync

Poutine syncs vault changes between paired Mac, iPad, and iPhone devices over the local network — there is no relay or cloud step for LAN sync. To sync devices that are not on the same network, see Remote Sync below.

Sync is automatic and on by default: while paired devices are on the same network, an edit shows up on the other device within a few seconds, and a phone or iPad catches up within a few seconds of being opened — there is no need to press Sync. The Mac keeps syncing with its window hidden, minimized, or closed to the menu-bar icon. You can turn auto-sync off in the Sync panel; manual Sync still works then.

To pair a new device, tap **Create Pairing Code** in the Sync panel's Pair a Device section on one device (on a Mac, do it on the Mac): it shows a QR code with a 30-character code under it. On the other device, tap **Scan QR Code** and point the camera at it — or, on a device without a camera (another Mac), tap **Type Code** and type the code. Poutine finds the other device by the code; there is no device list to pick from. A code works once, for 2 minutes. Pairing establishes signed challenges so revoked or replayed devices are rejected on later syncs.

Pair only your own devices: a paired device syncs every vault both devices have. A new device joins your vault the first time it syncs with a device it paired with. To share a vault with other people, use Remote Sync below: each person works in their own copy and the git server decides who can change it.

The Sync panel shows per-device sync status (last synced, pending changes) and an event log. The sidebar (and the iPhone menu) keeps a persistent sync status under the vault name — "Synced 5 min ago" or "Sync error", with the last sync, peer and any open error per path (LAN, Remote) in its tooltip — that survives restarts; click it to open the Sync panel. When two devices change the same object before they sync, Poutine merges the two versions, the same way on every device:

- Edits to different fields both stay (one device changed the due date, the other the title).
- In text — a note body, a description, a transcript, a name or title — edits on different lines, or to different words of the same line, both stay. Only edits to the same words conflict.
- One-line fields such as a due date, status, urgent flag or project conflict when both devices set them to different values.
- Lists such as a task's assignees, a note's people, a project's members or a person's emails combine: additions from both devices are kept, and an item removed on either device stays removed.
- The "last updated" time takes the later of the two.

A conflict keeps both sides safe in a conflict inbox for you to resolve, rather than writing raw Git conflict markers into vault records; until you resolve it, the device keeps its own value for that field and takes every other change. Resolve a conflict once, on any device, and the other devices apply the same answer. When a peer deletes most of the vault at once, the inbox holds that deletion for review: while it is held, the files stay here and also return to the peer that deleted them on its next sync, until someone chooses **Apply deletions**. If sync cannot run, Poutine shows the status and error; common causes are a missing sync component on Mac, an unavailable Git backend on mobile, or an interrupted connection — retry once both devices are on the same network.

### LAN sync privacy

What other devices on the same Wi-Fi can see of Poutine:

- **The network announcement** carries only a protocol version and a tag that changes every 15 minutes. Only your paired devices can recognise the tag: it is made with a secret key each device hands the other inside pairing, encrypted under the pairing code. When you unpair or forget a device (an unpaired device can no longer sync over LAN), this device switches to a new secret key at once, so the removed device stops recognising it; your other paired devices get the new key encrypted the next time they sync with it. Your device's name, id and vault never appear in it.
- **While a pairing code is on screen**, the announcement also carries one token made from the code, so the other device can find it. It names nothing about the device, differs for every code, and does not let anyone recognise the device's tag later.
- **Sync traffic** is encrypted between paired devices, and no device id travels in the clear.
- **Your device's network name.** macOS and iOS themselves announce the device's local host name (such as `Your-MacBook-Pro.local`) alongside every network service, Poutine's included. Poutine cannot hide it. To keep your name out of it, rename the device: on a Mac in System Settings > General > Sharing > Local hostname, on an iPhone or iPad in Settings > General > About > Name.

### Syncing while devices sleep

Sync keeps going as far as macOS and iOS allow. Settings → **Syncing While Devices Sleep** on the Mac shows what it is doing right now.

**What works on its own**

- **Mac, window closed:** Poutine keeps syncing from the menu-bar icon with every window closed. Turn on **Open Poutine at login** to have it start (and sync) when you log in.
- **Mac waking up:** when the Mac wakes, you unlock it or come back to it, Poutine finds your devices again and syncs with each one at once. A change of Wi-Fi network does the same.
- **Mac about to sleep:** while a paired device is still missing your latest changes, Poutine holds off *idle* sleep for up to 5 minutes so it can catch up. Closing the lid or choosing Sleep always sleeps immediately.
- **iPhone/iPad "Sync now":** if you tap Sync and leave the app, the sync keeps running (iOS 26) with its progress in the system's activity view, where you can also cancel it.
- **iPhone/iPad in the background:** iOS runs short background catch-ups on its own schedule (usually when charging on Wi-Fi).

**What needs setting up**

- **Stay awake on power (Mac, optional):** keeps a plugged-in Mac from idle-sleeping so your iPhone and iPad can always reach it. The display can still sleep. It uses more energy and pauses automatically on battery.
- **Mac wakes iPhone/iPad (silent push):** when your iPhone is missing changes and isn't connected, the Mac sends it a silent push and the iPhone syncs in the background. This needs your own Apple push key: in the Apple Developer portal create a key with **Apple Push Notifications service (APNs)** enabled and make sure the Poutine app id has the Push Notifications capability; then on the Mac enter the key's **Key ID** and your **Team ID** and choose **Import .p8 key…**. The key stays in the Mac's keychain. Each iPhone/iPad shares its push token with your Macs automatically over the paired connection (open Poutine on it once while it's on the same network); **Send test push** checks the setup.
- **iPhone wakes an Ethernet Mac (Wake-on-LAN):** when the iPhone wants to sync and the Mac doesn't answer, it sends a wake packet and waits about 20 seconds for it. This works when the Mac is connected by **Ethernet** and **Wake for network access** is on (System Settings → Battery → Options on a laptop, Energy on a desktop Mac). A Mac on Wi-Fi usually can't be woken this way. (Sending the wake packet from an iPhone needs Apple's multicast networking entitlement for the app.)
- **Bonjour sleep proxy:** with an Apple TV, a HomePod, or a Raspberry Pi running a sleep-proxy server on your network and **Wake for network access** on, a sleeping Mac stays visible to your devices and wakes when one connects. Settings → **Check** tells you whether the Mac is wakeable this way.
- **Sync when I get home (iPhone/iPad, optional):** turn it on in Settings (Poutine asks for location access only then; allow **Always** so it works while Poutine is closed), then tap **Set home to here** while you are at home. When you arrive home, Poutine wakes briefly and syncs with your Mac. Only your home area is kept, on that device; turning the option off stops it and forgets home.

**Limits to expect**

- Apple rations silent pushes: iOS may delay or drop them, especially when the phone is low on battery, and Poutine sends at most one every few minutes per device.
- **Low Power Mode** pauses background pushes and background refresh until it's turned off.
- If you **force-quit** Poutine on iPhone/iPad (swipe it away), iOS delivers no background pushes or refreshes until you open it again.
- A background catch-up only lasts about 30 seconds; a large change set may finish the next time you open Poutine.
- **Sync when I get home** relies on iOS noticing that you arrived, which on a phone can take a few minutes, and only works with location access set to **Always**. Leaving and coming back counts as a new arrival, even a minute later. It has been checked on the iOS simulator; detection on a real phone (accuracy, delay, after a force-quit or a restart) has not been verified yet.

## Remote Sync

On the Mac, a vault can also sync through a git repository: to share it with other people, for your own devices that never share a network, and as an off-site backup. The repository holds the vault on one `main` branch. Open the Sync panel's **Remote Sync** section and enter either the HTTPS address of a **private, empty** repository (GitHub, GitLab, Gitea) with an access token that can read and write its contents, or the path to a bare git repository on a drive or file server (no token needed). **Connect** checks the repository before saving anything: one repository holds exactly one vault, and a repository that already holds another vault is refused. The repository must be private: on **Connect** and before every push Poutine asks its server (GitHub, GitHub Enterprise, GitLab, Gitea or Forgejo), and refuses to push to a public or internal repository, or when the server can't confirm it is private. For GitLab, the token needs the `read_api` scope as well as `write_repository`. If the repository was renamed or moved, Poutine asks you to enter its new address. SSH addresses are not supported.

**Sharing a vault.** Add the people to the repository on the server: GitLab Developer (GitHub Write) to change the vault, Reporter (Read) to read it only. Each person uses their own token. Nobody pairs with anybody else: the server decides who can change the vault, and it records who pushed each change. Someone who may only read gets a read-only vault: Poutine fetches the others' changes and never pushes theirs, and says so. Protect `main` on the server with force pushes off.

Once connected, the Mac pushes about 30 seconds after your changes settle, and fetches every 5 minutes, when you come back to the app, and when you press **Sync now**. When someone else pushed first, Poutine merges their changes and pushes again. Changes merge the same way as LAN sync, and conflicts go to the same conflict inbox. If the repository's history was rewritten or moved back by someone else, Poutine refuses it and says so. An iPhone or iPad with the vault's remote connected syncs with it on its own: on **Sync now**, every 5 minutes while Poutine is open, and in the background now and then. **Disconnect** stops remote sync and leaves the repository as it is. When Connect, **Sync now** or **Disconnect** fails, or the remote does not answer within 3 minutes, the Remote Sync section says so in red.

The repository keeps every version that was pushed, unencrypted. Deleting a note (or anything else) removes it from the vault, but not from the repository's history; while Remote Sync is on, the delete confirmation says so. **Erase a note from remote history** in that section rewrites one note out of the vault's history and pushes it, after merging the others' changes. It works only when the repository's `main` is not protected, and says so when it is. Every other copy of the vault erases the note too the next time it syncs. A pack of the old history stays in restore leftovers.

In a vault you share with other people, tick **Other people can use this repository** before you connect (or open it with **Open shared vault**): its chats then stay on the device that started them, also from your own other devices, and Connect refuses a vault whose history already holds chats. The token is saved only on this Mac, never in the vault. Vault content in the repository is not encrypted by Poutine, so always use a private repository.

## Vault

Choose a vault before creating content (File › Choose Vault…, or the vault name at the bottom of the left sidebar, which opens a switcher listing your recent vaults plus **Open another vault…** and **Reveal in Finder** (**Reveal in Explorer** on Windows)). The window title and the Sync, History, Files and Integrity panels name the open vault. The vault is a normal folder on your Mac or Windows PC, and its files are the source of truth.

A window can mount more than one vault at once (Mac, iPad and iPhone). The vault switcher's "+N" lets you mount another vault beside the current one, unmount one, or bring a mounted vault forward; Settings → **Mounted vaults** does the same. Lists merge rows from every mounted vault with a small badge naming the source vault, and the list toolbar's vault filter narrows a merged list to one vault or "All vaults". **New** on a filtered list creates in that vault; on an unfiltered merged list it asks which vault (bringing that vault forward first). Sharing a page or clipping from the in-app browser also asks which mounted vault to save into.

Poutine stores data in the vault:

- `chat/`: one JSON file per chat.
- `person/`, `project/`, `task/`, `transcript/`, `paper/`, `source/`, `routine/`, `card/`, `learnday/`, `learnpack/`: one TOML file per object. A source's file (any type), a clipped page's readable copy and its screenshot live under `assets/<sourceId>/`.
- `note/`, `report/`, `team/`, `study/`: Markdown files with TOML frontmatter.
- `note/assets/`: compressed note images and thumbnails.
- `settings/settings.yaml`: synced vault settings such as the vault's id and name and the system prompt. The current user is not stored here; each device keeps its own.
- `settings/official-task-extractor.toml`, `settings/people-directory.yaml`, `settings/tracker-mirror.json`: the task extractor prompt, People directory and tracker-mirror settings, synced with the vault.
- The search index is not in the vault: each device keeps one rebuildable index of all its vaults in the app's own data folder (File ▸ Rebuild Index, or Settings ▸ Recovery Center ▸ Rebuild Index, rebuilds a vault's part of it).
- `.poutine/logs/YYYY-MM-DD.log`: local-only daily index, model invocation, and app event logs. These logs are not synced or committed.
- `cache/`, `diagnostics/`, `logs/`, `sync-temp/`, `tmp/`, `usage/`, `usage-logs/`, and `warmup/`: local-only derived or diagnostic folders when present. These are not synced or committed.
- `pairs/`, `evals/`, `model-comparisons/`: generated task-extraction test artifacts.

TOML, Markdown, and JSON files are authoritative. SQLite is only a cache for fast lists, filters, search, SQL queries, and relationship lookups. If the index is stale or missing, rebuild the index from the vault files (File ▸ Rebuild Index, or Settings ▸ Recovery Center ▸ Rebuild Index).

### Editing vault files outside Poutine

Poutine does not watch the vault folder. On the Mac, files you edit, add or delete with another app (a text editor, Finder, a script) while the vault is closed are picked up the next time Poutine opens the vault: it commits them to the vault's history as one Poutine commit and then shows them in lists and search. A change made while Poutine is running, to a file no batch has read since the last recorded commit, is picked up at the next snapshot of the vault: when you bring a Poutine window to the front, or within about 5 minutes. That snapshot commits the change, and the commit reads the file once, so lists and search show it. Until then they show the old state.

A file a batch already read is not re-read on commit. The pass that indexed a save, a sync or a catch-up is the one read of those files; the commit that records them reads only files no batch read (a change left from a crash, or a file rewritten as the vault was opening). An edit another app makes to a file after that read, and before the commit, is in the vault's history when the snapshot took the file as it was on disk, but lists keep what the batch read until something reads the file again: a later snapshot of a file no batch has read since that commit, or **Rebuild Index** in the command palette (Command-Shift-I), which reads every vault file again right away (nothing is lost). Changes that arrive by sync (LAN sync or Remote Sync) are Poutine's own and always show up, including a sync the Mac helper ran while the app was closed.

Editing a file while Poutine is running is risky when Poutine is editing the same object: if that object is open in a panel, Poutine's next save of it merges your edit with its own, or raises a conflict, from a version you didn't expect, and the commit of that save does not read the file again. Quit Poutine before you edit vault files elsewhere.

Poutine reads an object only from the file named by its id, such as `task/task_a.toml`. A copy of that file (`task_a 2.toml` from iCloud or Dropbox, `task_a copy.toml` from Finder's Duplicate) is never shown as the task: it appears in the conflict inbox, where **Keep local** deletes the copy and **Keep remote** puts the copy's text in the task's own file. A file in an object folder with any other name is reported and not loaded; a `README.md` (or `LICENSE`, `CHANGELOG`) and hidden files such as `._task_a.toml` are skipped quietly. If you choose or create a vault folder inside iCloud Drive (including `~/Documents` and `~/Desktop` when iCloud's "Desktop & Documents Folders" is on), `~/Library/CloudStorage` or `~/Dropbox`, Poutine warns you once, and asks before it saves files that went missing from the folder as deleted in the vault's history. **Keep in History** is remembered for that vault, so Poutine asks again only when another file goes missing. Files iCloud only moved to the cloud to save space are never saved as deleted, and background sync never saves a missing file as deleted for a vault in a cloud folder.

A hand edit must keep each field's type. A field of the wrong type (`urgent = "true"` instead of `urgent = true`, a list where a name goes) is not changed or guessed: Poutine shows "Couldn't read" for that file, with the field and what it found, keeps showing what it read last, and the notice goes away once the file is fixed. Only lossless fixes are made: a number where text goes, a quoted date, and blank entries in a list of ids. Date-times must say their time zone (`2026-05-11T10:05:00Z` or `2026-05-11T10:05:00+02:00`); one without a zone is refused, and an offset is saved as the same moment in UTC (`Z`). A file a Windows editor saved with a byte order mark reads normally, and Poutine's next save writes it without one.

On iPhone and iPad the vault isn't shared with the Files app, so no other app edits it; **Rebuild Index** in the menu (advanced mode) rebuilds the index from the files.

### Vault file format

Every object is one file named by its id. A TOML object (`task/task_a.toml`) is spec TOML 1.0; a Markdown object (`note/note_a.md`) is TOML frontmatter between two `+++` lines, then its body as Markdown. Each file starts with `format = "poutine.<kind>.v1"`. Hand edits follow these rules:

- **Text.** A one-line value is a basic string (`"…"`). A multi-line value is written as a literal string (`'''` on its own line, the text, then `'''` right after the last line); a value a literal string can't hold (one with `'''`, a control character or a line that is exactly `+++`) is one escaped basic string. Whitespace at the end of a multi-line value and of a Markdown body is trimmed, and CR LF inside a value is read as LF; a file may use LF or CR LF line ends and may start with a BOM.
- **Dates.** A date field is a TOML date (`2026-05-11`); a date-and-time is a UTC or offset date-time (`2026-05-11T10:05:00Z`), never one without a zone. A text field that looks like a date is quoted.
- **Ids.** An id is exact: one with spaces around it or capital letters is refused, not trimmed. Links between objects are ids in id fields, and `poutine://object/<id>` links in Markdown bodies.
- **Comments.** A comment line above a key, or after its value, stays with that key when Poutine saves the object. A comment whose key was deleted, and a key the object's kind doesn't have, are taken out of the file on the next save and shown in the conflict inbox ("Fields Poutine doesn't use were removed"), with Restore and Discard.
- **Files.** A file in the vault is a source: `source/<id>.toml` records it and the file is at `assets/<sourceId>/<fileName>`. Note images are under `note/assets/`.
- **Size.** Poutine reads an object file of up to 16 MB, nested at most 32 levels deep; a larger or deeper file is refused whole, never cut short. A text value over 1 MiB that two devices both changed is not merged line by line: sync keeps both versions in the conflict inbox for you to pick.
- **Refusals.** A file Poutine can't read (invalid TOML, a wrong field type, an inexact id, too large, or a note with a YAML `---` header) is listed as "Couldn't read" with its file and cause, keeps showing what was read last, and is never changed by Poutine.

The fields of each kind, generated from Poutine's object schemas (`id`, `createdAt`, `updatedAt`, `pinned` and `archived` are on every kind):

<!-- vault-file-format:begin. Generated by npm run vault-doc:generate from src/domain/objectSchemas.ts. Do not edit. -->

#### card

`card/<id>.toml`; `format = "poutine.card.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `front` | text | yes | Front |
| `back` | text |  | Back |
| `sourceId` | string |  | Source |
| `intervalDays` | number |  | Interval (days) |
| `repetitions` | number |  | Repetitions |
| `dueDate` | date |  | Due |
| `lastReviewedAt` | datetime |  | Last reviewed |
| `suspended` | boolean |  | Suspended |
| `cardType` | string |  | Card type |
| `learnRef` | string |  | Learn ref |
| `lapses` | number |  | Lapses |
| `fsrsStability` | number |  | FSRS stability |
| `fsrsDifficulty` | number |  | FSRS difficulty |
| `fsrsState` | string |  | FSRS state |
| `fsrsLastReview` | datetime |  | FSRS last review |
| `reviewLog` | text |  | Review log |
| `tags` | string[] |  | Tags |
| `buriedUntil` | date |  | Buried until |
| `sourceAnchor` | string |  | Source anchor |
| `lastWrongAnswer` | string |  | Last wrong answer |
| `lastWrongAt` | datetime |  | Last wrong at |

#### learnday

`learnday/<id>.toml`; `format = "poutine.learnday.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `date` | string | yes | Date |
| `device` | string |  | Device |
| `answers` | number |  | Answers |
| `correct` | number |  | Correct |
| `pages` | number |  | Pages finished |
| `solved` | number |  | Exercises solved |

#### learnpack

`learnpack/<id>.toml`; `format = "poutine.learnpack.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `packId` | string | yes | Pack |
| `version` | string |  | Version |
| `installedAt` | datetime |  | Installed |

#### note

`note/<id>.md`: TOML frontmatter between `+++` lines, then the `body` as Markdown; `format = "poutine.note.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `sequence` | number |  | Sequence |
| `taskId` | id (task) |  | Belongs to task |
| `people` | id[] (person) |  | People |
| `projectId` | id (project) |  | Project |
| `transcriptId` | id (transcript) |  | Transcript |
| `sourceId` | id (source) |  | Source |
| `sourceQuoteText` | text |  | Source quote text |
| `sourceChatId` | id |  | From chat |
| `sourceChatMessageId` | string |  | From chat message |
| `sourcePaperId` | id (paper) |  | Source paper |
| `sourcePaperRowId` | string |  | Source paper row |
| `mergedIds` | string[] |  | Merged IDs |
| `tags` | string[] |  | Tags |

#### paper

`paper/<id>.toml`; `format = "poutine.paper.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `date` | date |  | Date |
| `name` | string |  | Name |
| `projectId` | id (project) |  | Project |
| `taskId` | id (task) |  | Task |
| `participants` | id[] (person) |  | Participants |
| `layout` | one of `grid`, `freeform` |  | Layout |
| `rows` | paperRow[] |  | Rows |

#### person

`person/<id>.toml`; `format = "poutine.person.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `firstName` | string | yes | First name |
| `lastName` | string |  | Last name |
| `favorite` | boolean | yes | Favorite |
| `emails` | string[] |  | Emails |
| `primaryEmail` | string |  | Primary email |
| `phones` | string[] |  | Phones |
| `organization` | string |  | Organization |
| `jobTitle` | string |  | Title |
| `mergedIds` | string[] |  | Merged IDs |
| `external` | table |  | External source |

#### project

`project/<id>.toml`; `format = "poutine.project.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `name` | string | yes | Name |
| `description` | text |  | Description |
| `favorite` | boolean | yes | Favorite |
| `ownerId` | id (person) |  | Owner |
| `members` | id[] (person) |  | Members |
| `parentProjectId` | id (project) |  | Parent project |
| `system` | boolean |  | System |

#### report

`report/<id>.md`: TOML frontmatter between `+++` lines, then the `body` as Markdown; `format = "poutine.report.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `title` | string |  | Title |
| `routineId` | id (routine) |  | Routine |
| `generatedAt` | datetime |  | Generated |
| `status` | one of `ok`, `error`, `skipped`, `needs-approval` | yes | Status |
| `trigger` | one of `scheduled`, `catch-up`, `test`, `chat`, `phone-request` |  | Trigger |
| `occurrence` | datetime |  | Slot |
| `approvalNote` | string |  | Approvals |
| `model` | string |  | Model |
| `durationMs` | number |  | Duration |
| `reads` | string[] |  | Reads |

#### routine

`routine/<id>.toml`; `format = "poutine.routine.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `name` | string | yes | Name |
| `cron` | string | yes | When |
| `enabled` | boolean | yes | Enabled |
| `actionType` | one of `prompt`, `sandbox` | yes | Action |
| `prompt` | text |  | Prompt |
| `modelProvider` | one of `openai`, `openaiCompatible`, `ollama`, `mlx`, `anthropic`, `azure` |  | Model provider |
| `model` | string |  | Model |
| `modelBaseUrl` | string |  | Model base URL |
| `enabledAt` | datetime |  | Turned on |
| `runsOnDeviceId` | string |  | Runs on device |
| `writeApproval` | one of `queue`, `allow`, `deny` | yes | Writes |
| `missedRun` | one of `run`, `skip` | yes | If the device that runs it was asleep |
| `reads` | string[] |  | Reads |
| `runRequestedAt` | datetime |  | Run requested |

#### source

`source/<id>.toml`; `format = "poutine.source.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `name` | string |  | Name |
| `mediaType` | one of `web`, `pdf`, `text`, `email`, `image`, `office`, `other` | yes | Media type |
| `uri` | string |  | URI |
| `projectId` | id (project) |  | Project |
| `canonicalUri` | string |  | Original link |
| `contentHash` | string |  | Fingerprint |
| `originalFileName` | string |  | Original file name |
| `mimeType` | string |  | File type |
| `byteSize` | number |  | Size (bytes) |
| `taskId` | id (task) |  | Task |
| `people` | id[] (person) |  | People |
| `chatId` | id |  | Chat |
| `readableExtractor` | string |  | Readable extractor |
| `readableExtractedAt` | datetime |  | Reader view created |
| `readableHtmlPath` | string |  | Reader view file (HTML) |
| `readableMarkdownPath` | string |  | Reader view file (Markdown) |
| `readableText` | text |  | Readable text |
| `extractionStatus` | one of `extracted`, `partial`, `unavailable`, `failed` |  | Extraction status |
| `extractionReason` | string |  | Extraction reason |
| `extractionExtractor` | string |  | Extractor |
| `extractionExtractedAt` | datetime |  | Text extracted |
| `extractedTextPath` | string |  | Extracted text path |
| `screenshotHash` | string |  | Screenshot hash |
| `screenshotPath` | string |  | Screenshot |
| `screenshotThumbPath` | string |  | Screenshot thumbnail |
| `assetPath` | string |  | Asset path |
| `pages` | sourcePage[] |  | Pages |
| `pageCount` | number |  | Page count |

#### study

`study/<id>.md`: TOML frontmatter between `+++` lines, then the `notebook` as Markdown; `format = "poutine.study.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `slug` | string | yes | Slug |
| `state` | one of `in-progress`, `done` |  | State |
| `known` | boolean |  | Known |
| `startedAt` | datetime |  | Started |
| `doneAt` | datetime |  | Done |
| `upNextAt` | datetime |  | Up next since |
| `upNextReadLater` | boolean |  | Read later |
| `listenedAt` | datetime |  | Listened at |
| `listenedUnit` | string |  | Listened unit |
| `listenedSentence` | number |  | Listened sentence |

#### task

`task/<id>.toml`; `format = "poutine.task.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `name` | string | yes | Name |
| `sequence` | number |  | Sequence |
| `status` | one of `new`, `open`, `done`, `skipped` | yes | Status |
| `assignees` | id[] (person) |  | Assignees |
| `assigneeTeams` | id[] (team) |  | Assigned teams |
| `dueDate` | date |  | Due date |
| `urgent` | boolean | yes | Urgent |
| `projectId` | id (project) |  | Project |
| `parentTaskId` | id (task) |  | Parent task |
| `transcriptId` | id (transcript) |  | Transcript |
| `sourceId` | id (source) |  | Source |
| `sourceQuoteText` | text |  | Source quote text |
| `sourceChatId` | id |  | From chat |
| `sourceChatMessageId` | string |  | From chat message |
| `sourcePaperId` | id (paper) |  | Source paper |
| `sourcePaperRowId` | string |  | Source paper row |
| `completedAt` | date |  | Completed |
| `recurrence` | string |  | Recurrence |
| `recurrenceSourceId` | id (task) |  | Recurrence source |
| `recurrenceSuccessorDate` | date |  | Next occurrence generated |
| `statusBeforeCheck` | one of `new`, `open`, `skipped` |  | Status before check |
| `tags` | string[] |  | Tags |

#### team

`team/<id>.md`: TOML frontmatter between `+++` lines, then the `description` as Markdown; `format = "poutine.team.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `name` | string | yes | Name |
| `members` | id[] (person) |  | Members |
| `leads` | id[] (person) |  | Leads |
| `subteams` | id[] (team) |  | Sub-teams |

#### transcript

`transcript/<id>.toml`; `format = "poutine.transcript.v1"`.

| Field | Type | Required | Label |
| --- | --- | --- | --- |
| `id` | id | yes | ID |
| `createdAt` | datetime | yes | Created |
| `updatedAt` | datetime | yes | Updated |
| `pinned` | boolean | yes | Pinned |
| `archived` | boolean | yes | Archived |
| `name` | string |  | Name |
| `date` | date |  | Date |
| `projectId` | id (project) |  | Project |
| `taskId` | id (task) |  | Task |
| `participants` | id[] (person) |  | Participants |
| `transcript` | text |  | Transcript |
| `taskSuggestions` | taskSuggestion[] |  | Task suggestions |
| `speechSegments` | table |  | Recorded segments |

<!-- vault-file-format:end -->

## Left Sidebar And Workspace

The left sidebar opens the list tabs and workflow panels defined by the generated navigation registry. See [navigation-registry.generated.md](navigation-registry.generated.md) for the current registry-derived inventory.

Basic mode hides advanced tools: Pairs, Eval, Compare, Jobs, Files, Integrity, Schema, and SQL. Use the wrench toggle next to Pin in the sidebar to switch between Basic and Advanced mode. The choice is remembered on this device and does not sync.

The Pin button keeps the Poutine window above other windows. The restart button closes and reopens the app. The Rebuild Index button shows when the index was last built ("Indexed 23:41") and, in its tooltip, how many changes that run indexed. The model row shows the active chat model. Per-call details (tokens, timings) are in the Jobs panel's model log.

Tabs can be moved between groups, reopened after restart, expanded to full screen, or opened in a chosen group from right-click menus. Poutine restores tabs, tab groups, tab group widths, and each window's sidebar width and whether it was hidden. On the Mac a window that was full screen or maximized comes back that way. On the Mac the saved tabs open as soon as the window does, next to any tab you opened meanwhile, and a Tabs restored notice offers Undo, which closes the tabs it reopened; dismissing the notice keeps them. Choosing Open Poutine in the menu bar, or clicking the Dock icon, with no window open brings back your last window's tabs. Closing a tab whose field needs fixing, or a transcript that has not been saved yet, asks first: Close and discard, or Keep editing.

Object panels show the object type, created and updated times, ID, action buttons, editable fields, related lists, and raw/history tools. The Raw view shows the backing file text with wrapping and a copy-path hover action.

## Lists

Main lists and related sublists are paginated. Poutine initially shows 100 rows and displays Load more when more rows are available.

Every list item has a right-click menu. A list row's menu offers Open (a new tab group, as a plain click does), Open in same group (Cmd-click or middle-click) and Replace current tab (Option-click); the menu shows each click beside its row, and on iPhone it offers Open and Replace current tab only. List menus can also delete when deletion is allowed, copy the ID, or close a tab. The sidebar's menus offer the same Open, Open in same group and Replace current tab rows; a list that is already open offers Focus open tab and a new instance in a new or the same group. A link to an object opens the same way wherever it is: in a note (its link popover's Open button), in a chat, in a live table's cell, in a Day panel's entries and in a card's source; right-click or long-press it for its menu.

On a Mac, right-clicking text, a link or an image shows the standard menu: spelling suggestions, Look Up, Cut, Copy and Paste, plus Search the Web (your browser search engine) and Search Vault for a selection, and Open Link in New Group and Copy Link for a link. In a browser tab it also has Back, Forward and Reload, and Save Image… for an image. App shortcuts such as Cmd-W, Cmd-K and Ctrl-Tab work while a browser tab has focus, and there Cmd-[ and Cmd-] go back and forward, Cmd-R reloads the page and Cmd-L selects the address field. Edit › Find has Find…, Find Next, Find Previous and Use Selection for Find, File › Close Window is Shift-Cmd-W, Settings… is in the Poutine menu, and Help › Poutine Help opens this guide.

Search fields support text search, dictation, and object lookup by name or ID where relevant. Pickers hide ID options until the typed query starts with the matching ID prefix, such as `person_`, `project_`, `task_`, or `transcript_`. A reference field (a project, parent, assignee, participant and so on) is set only by picking an option: what you type is a search. If you type a name and don't pick it, the field says "Pick a project from the list" (or person, task, …) and the object can't be saved until you pick one or clear the text. A field shows the current name of what it refers to, so renaming a project or person updates every field that points at it, including unsaved ones. A reference to an object that is gone shows as Missing, not as its id. Two objects with the same name are separate options, told apart by their id (or a person's email). Slash commands, dictation and AI results fill a reference only when the text names exactly one object; otherwise the text stays in the field for you to pick.

## Archive and delete

Archiving shelves an object. Lists and search start on Active, so archived rows stay out until the Archive filter is Include archived or Archived only. An archived row is labelled Archived. A link you already have still opens the object. Typing `[[` in a note leaves archived objects out.

Delete refuses an object while something still links to it. The message names those objects, archived ones included, and you can open them or choose Archive instead. **Select these too** adds the objects that link here, and the ones that link to those, and deletes that set together. It stops at 2,000 objects and then tells you to archive instead. Links among the objects in the set do not count, and an object does not block itself.

A note's links in its text count. A report blocks deleting its routine only through its routine field, not through a mention in the report. Cards, studies, Learn days and Learnpacks do not block a delete. A chat blocks deleting only the project it is filed under. A link in a chat message does not, and the chat's attachment can be deleted on its own; the chat then shows it as Missing. Deleting the chat takes those attachments with it, unless something else links to one of them. On a device that did not start the chat, its attachment is read-only with the chat.

The person set as you on this device cannot be deleted. Neither can the Inbox project, or a project a tracker mirror files tasks under. A project that has child projects offers **Move children up** first. Accepting moves those children to this project's parent and leaves the project where it is, so a later delete can go through once nothing else links to it. Declining changes nothing.

One delete, of objects or of a chat, is one undo. Undo brings back every file that delete removed, including after a restart. The newest 20 deletes stay available. If some files cannot come back, the notice says how many did, such as "Restored 498 of 500". A schedule's old reports are removed by the schedule itself, not by this undo: see Scheduler and reports.

## Chats

Chats are the main entry point. Type a message, dictate into the composer, attach files, add object context, or run slash commands.

Chats are stored in `chat/` as `poutine.chat.v1` JSON files. A new chat is saved and named from the first prompt. Chat files persist:

- messages and branches,
- feedback,
- model response metadata and timings,
- selected model override,
- person, project, task, note, and transcript context,
- chat mode,
- queued unsent prompts and whether dequeuing is paused.

The composer supports a prompt queue. You can send while the model is responding; prompts are queued and sent in order when dequeuing is enabled. Queue rows can be edited, deleted, moved to the top, moved back to the composer, or reordered by drag handle. The play/pause button controls whether queued prompts are dequeued after responses finish. The stop button remains separate.

Hover a chat bubble to append its text to the composer. Assistant messages show response timing and can expose stored reasoning summaries when the model returns them. The app stores only model-provided reasoning summaries, not hidden private chain-of-thought.

Type `/` in the composer to see the slash commands with their arguments; the list narrows as you type. The commands are:

- `/task`, `/note`, `/project`: create an object from `name:value` arguments, for example `/task Call Riley dueDate:tomorrow urgent:true`. A value runs until the next `name:`, and argument names and choices can be shortened to any unique start (`due:tomorrow`, `status:o`). People, projects and tasks named in arguments are found by vault search.
- `/person`: create or open a person (`firstName:`, `lastName:`).
- `/context`: set the chat's object context (person, project, task, note, transcript, paper, source, chat), or `clear:true` to remove it.
- `/search <query>`: search the vault.
- `/model <provider:model>`: switch this chat's model. An exact select key picks one host. A bare id that more than one host serves asks which host, and the reply names that host. A saved chat model that is not in the current list stays on the model chip, labeled with its host.
- `/extract`: task extraction (below).

### Chats from another device

A chat belongs to the device that started it. On any other device it opens read-only: where the composer was, a line says `Started on <device>. Any reply appears here after <device> syncs.` You can still read, copy, branch from a message, and clip to a note or task. Delete is refused while that device is still paired, and also when the paired-device list did not load. When the list has loaded and the device is not on it, Delete asks you to confirm and names the device. Title, project, Pin and Archive are off, and the message actions that change the chat (Edit, Regenerate) are hidden. Its attachments are read-only with it. New messages the other device adds appear in the open chat after sync.

Press **Continue on this device** to get your own copy: every message and branch, the sources its messages hold (copied, so deleting the original never takes them), the title and the context. The copy opens at once and you can send in it. The original stays exactly as it was, and deleting either one leaves the other whole. Damaged messages are left out and a notice says how many.

### Chat Task Extraction Mode

The mode picker at the bottom of the composer switches between:

- Chat: normal assistant behavior.
- Extract tasks: the next submitted text is treated like transcript discussion input.

Extract tasks mode uses the official task extractor TOML, current date, and ranked people context. The extractor returns YAML task suggestions. Poutine parses those suggestions and shows editable task drafts in the chat with actions to create all, create one, edit, or dismiss.

`/extract` without text switches the chat into extraction mode. `/extract <text>` runs one extraction immediately.

Object panels for tasks, people, projects, notes, and transcripts include a chat action. Use it to start a new chat or choose a recent chat, then Poutine opens or focuses that chat and sets the clicked object as chat context.

## People

People are TOML records with a first and last name and, optionally, email addresses, phone, organization and title. Email is what identifies a person: two people may share a name (the person panel notes it and suggests adding an email to tell them apart), while two people with the same email become one person after the next sync. People without an email are fine. Typing an email where you add a person (for example `casey@example.com` in a people picker) links the person who already has that address or creates one for it; if the vault index can't say yet who has it, nothing is created and the field says the index is unavailable — try again in a moment. Each **New person** opens its own panel, so starting a second one never clears the first. Saving a person keeps the First and Last name exactly as they are in their fields ("Mary Ann" stays the first name).

When a name you dictate (into Assignees, People, team Members or Leads) fits several people, it stays as text and the field says several people match: pick the one you mean. While the vault index is unavailable, people fields say so instead of showing partial names.

The person panel's Email, Organization, Title and Phone fields save as you go. The Integrity panel (the local integrity check) lists people that share an email and "possible duplicates" — a Gmail address written two ways, or a person without email named like exactly one person with an email; those are only suggestions and are never merged for you. To merge people yourself, select two or more people in a list, right-click and choose **Merge**: one person is kept, and every reference to the others (task assignees, note people, project owners and members, participants, links in notes) is rewritten to it. Something saved on another device before it heard of the merge (a note naming the merged-away person, say) shows under the kept person right away and is pointed at them after the next sync. A kept person can't be deleted while such references still name someone merged into them.

Person panels show related tasks, projects, notes, and transcripts. Person pickers appear for assignees, project members, note people, transcript participants, owners, and chat context. In multi-person pickers, selected people appear as chips. Hover a person chip to open that person in a panel.

### People directory

If your organization has a people directory with a REST API, Poutine can fill in a person's name, title, organization, phone and photo link from it — only when you enter an email (adding or linking a person by email, or typing into a person's Email field). It never looks people up in the background, while you search, or on a schedule.

Set it up in Settings → People directory:

- **Directory URL** — a GET URL with `{email}` where the address goes, for example `https://directory.example.com/people?email={email}`. It must use https unless the host is this device or on your local network.
- **Request headers** — optional, one `Name: value` per line. They sync with the vault, so never put a password or token here.
- **Token on this device** — optional. Saved in this device's secure storage (Mac) or Keychain (iPhone/iPad), sent only to the directory's host, never synced; each device saves its own. **Token header** and **Token scheme** say how it is sent (default `Authorization: Bearer <token>`). If the URL later moves to another host, the token is not sent there until you save it again.
- **Field mapping** — where each field is in the JSON answer: `name.first`, `results[0].title`, `phones[*].number`, `["odd.key"]`; use `|` for alternatives (`nickname | name.first`). **Response root** picks the person inside the answer (a top-level list uses its first entry). **Full name** is split into first and last name when those are not mapped.
- **Timeout** and **Reuse answers for** — how long to wait, and how long this device reuses an answer for the same email.
- **Test lookup** shows what the mapping produces for one email without changing any person.

The first time, Poutine asks before any email address is sent, naming the host; each device asks once. Fields filled from the directory are read-only on the person, with a "From <host>" badge; **Detach** makes them editable again. Notes, favorites, tags and pins are never changed by the directory. If a lookup fails (no answer, wrong token, time-out) the person stays as it was and stays editable, and the panel says why. If the directory no longer knows an email, the fields it filled become editable again and keep their values.

## Projects

Projects are TOML records with name, description, owner, members, and optional parent project.

Project panels show child projects, related tasks, notes, and transcripts. Project list previews show non-done task counts, subtask counts, subproject counts, participants/members when present, and transcript counts when nonzero.

Project owners and members are person references. Project and task pickers support name lookup and ID lookup.

A project can be linked to a Jira, Asana or GitLab project so tasks mirror both ways (Settings → link the project, enter per-device credentials); see `docs/tracker-mirror.md` for what mirrors, what doesn't (task descriptions, Asana priority, GitLab teams), and how conflicting edits are resolved. Mirroring runs on a Mac only, for every vault that window has mounted. With two windows on the same vault, one window polls and "Sync now" works in that window.

A tracker project mirrors into one Poutine project: a vault can't link the same tracker project twice. To mirror it into another Poutine project, unlink it and link it again there; on the next sync its tasks move into the new project (nothing is archived). An issue that leaves the link's filter for a while (a label, milestone or JQL filter) keeps mirroring; only an issue deleted on the tracker archives its task. Two vaults may link the same tracker project: each keeps its own copy of the tasks.

**Linking a GitLab project** (a self-hosted GitLab or gitlab.com; you don't need to be an administrator):

1. In GitLab, create a personal access token with the **api** scope (your avatar → Edit profile → Access tokens). If GitLab says personal access tokens are disabled, ask its administrator.
2. In Poutine: Settings → Tracker mirror → **Add link** → Tracker **GitLab**. Paste the project's link (or type the address and `group/project`), optionally a filter such as `labels=team-garden`, pick the Poutine project and this Mac as the runner, paste the token (it stays on this Mac) and **Save link**.
3. If your company's GitLab uses its own certificate authority and Poutine says the certificate is not trusted, add the company's root certificate to the system certificate store (the Keychain on a Mac, the Windows certificate store on Windows) and trust it. If it says the host can't be reached, check the VPN.
4. **Mapping**: open issues get their Poutine status from labels — by default `status::in-progress` = open; change it under Mapping (e.g. `workflow::doing=open, opened=new`). Closed issues are done. The urgent label (default `priority::high`) and "Multiple assignees" (Premium or Ultimate GitLab) are there too.
5. **People**: GitLab doesn't show you other people's email addresses, so open **People** on the link and pick the Poutine person for each GitLab member once. You, and anyone who made their email public in GitLab, are matched automatically. Until someone is mapped, their GitLab assignments stay on GitLab and the link reports "not mapped"; after mapping, the next sync assigns their tasks.

## Tasks

Tasks support name, status, urgency, due date, completion date, assignees, project, parent task, transcript link, notes, and subtasks.

A task can also be assigned to one or more **teams** (`team/` records: name, members, an optional lead, and optional sub-teams) instead of, or alongside, individual people. Team membership is transitive — a member of a sub-team counts as a member of its parent team — and grants no vault access by itself. "My tasks" and the "My teams" filter include tasks assigned to any team you belong to; **Claim** on a team-assigned task assigns it to you personally.

Task status values are:

- New, stored as `new`.
- Open, stored as `open`.
- Done, stored as `done`.

Changing a task to Done sets `completedAt` to the current date. Changing a Done task back to New or Open clears `completedAt`. If a task changes to Open and has no assignees (people or teams), Poutine assigns you (the current user set on this device) when one is set; a task owned by a team stays with the team until someone claims it.

Use a task panel to edit fields, add assignees, create subtasks, create linked notes, open references, clone the task, view history, or delete when no blockers exist. Cloning copies the task itself and does not clone related objects or its recurrence, so the copy is not a recurring task.

Task search and filters include status, due bucket, priority, project, assignee, and sort. Structured search tokens also work:

- `@name` searches assignees.
- `#project` searches projects.
- `~date` searches due dates.
- Plain terms search task name and relevant text fields.

Task list previews show status, due date, overdue state, urgency, project, assignees, and the number of non-done subtasks.

## Notes

Notes are Markdown files with TOML frontmatter. A note can link to a task, project, transcript, source chat, and multiple people.

The note body uses a Markdown editor with rich editing plus source/diff escape hatches. Drag or paste an image into the note body to copy a compressed image and thumbnail into the vault and insert Markdown for the thumbnail. Hover an image for Open and Delete actions. Delete removes both the full image and thumbnail from disk and removes the Markdown reference. A note keeps its images in its own folder: cloning a note copies its images to the clone, and image Markdown pasted from another note brings a copy of the image along the first time it is shown.

If a note changed while you were away from it (another window, a sync, an AI edit), opening it again shows the newer version; edits you had not saved yet are kept and merged with it when they save. When a note's saved copy changed under unsaved edits, **Discard Changes** throws your edits away and shows the note as it is on disk. A note Poutine can't read from its file shows as unavailable instead of as a new empty note.

Notes can be cloned. Cloning copies the note itself and does not clone related tasks, people, projects, transcripts, or chats.

### Source files

**Import file** and **New Source** open a file picker (a file-open dialog on the Mac, the Files picker on iPhone and iPad) and save the chosen file as a source, copying it into the vault at `assets/<sourceId>/<fileName>` (names with accents or other non-ASCII characters are kept). Dropping a non-image file into a note body also saves it as a source and links it. The source panel previews images and PDFs. Deleting a source removes its file from the vault too.

### Checklists

A Markdown checklist item (`- [ ] text`) in a note body mirrors to a linked task: checking it off marks the task done (unchecking restores the status it had before, on any device: the task file keeps it), and completing or reopening the task anywhere in the app updates the note's box right away — whether or not the note is open. Use the toolbar's Promote to task command, the checklist item's right-click/long-press menu, or the caret-anchored hover icon on desktop to turn a checklist item into a real, linked task; the item keeps its formatting and the task is named with its plain text. This mirroring only applies to notes; checklists in report bodies render normally but do not mirror or offer Promote.

Poutine writes notes back the way they were written: `-` or `*` bullets, `_` or `*` emphasis and Windows (CRLF) line endings are kept when you edit a note.

### Linking objects while typing

Type `[[` in a note body to search every task, note, project, person, transcript, page, source and chat by name and content; titles that match what you typed are listed first, and archived objects are left out. Arrow keys move through the results, Enter or Tab inserts the link, Escape closes the list. `[[` inside inline code or a code block is left as text, and Enter used to confirm an input-method composition (CJK typing, for example) never picks a result. While the search is still answering the list says Searching…, and when the vault index is unavailable it says so instead of No matches.

### Edits made in two places at once

If another app, a sync or another window changes a note while you are typing in it, Poutine merges both versions when they touch different lines or different words of the same line. Only edits to the same words go to the sync conflict inbox.

## Transcripts

Transcripts are TOML records with name, date, optional project, optional task, participants, transcript text, task suggestions, and linked tasks. New transcript IDs use `transcript_YYMMDD_HHMMSS` (the local time it was created), with a numeric suffix for duplicates. Transcripts are labelled by date and name, such as "Sun, May 10, '26 · Standup", in pickers and wherever another object refers to them; an unnamed one shows its date alone.

Start recording in a transcript panel. Poutine transcribes on your device (Apple Speech on a Mac, iPhone or iPad; whisper.cpp on Windows) while you talk: the words it is still working on appear in lighter italics after the transcript, and each finished sentence is added with punctuation. It autosaves after recording starts and runs the official task extractor for task suggestions. Recording status shows when it is recording, paused, transcribing, extracting tasks, complete with zero tasks, or failed.

On iPhone and iPad a recording keeps going when you switch apps or lock the screen (the microphone indicator stays on). A phone call, Siri or an alarm pauses it and it resumes afterwards; it stops only when you tap Stop, when another app keeps the microphone, or when the device is almost out of storage. If iOS closes Poutine while it records in the background, the sentences it had already recognised are added to the transcript the next time you open the app. Poutine never keeps the audio: it is deleted as soon as its transcript is saved, and it is never stored in your vault or synced. On iPhone and iPad, a transcript recording is also kept briefly while it records. If it ends on an error, or it heard audio for a couple of seconds and finished no sentence, Poutine keeps that recording on the device (never in your vault) for one day, the transcript shows "[audio not transcribed]" where it was, and the transcript offers the same **Retry transcription** button. Each failed recording retries its own audio, the recovered text goes where the marker is, and the kept audio is deleted only after that text is saved. A recording that went well is deleted as soon as you stop. After a day the audio is gone and the retry says it can no longer be retried. Dictating into a field on iPhone or iPad keeps no audio. The Apple Speech fallback recognizer, used only where the newer recognizer is unavailable, keeps no audio either. On the Mac, if MLX Whisper, whisper.cpp, Distil-Whisper, Canary, or Granite Speech fails on part of a recording, the transcript shows how many segments failed and a **Retry transcription** button; the transcript shows "[audio not transcribed]" where that part was, and a retry puts its text back in that place. That audio waits in a temporary folder (never your vault) until its retried text is saved, and is deleted after 7 days. If the microphone (or Speech Recognition) is turned off for Poutine, the error says which one and offers Open Settings.

Task Suggestions is a list, not a textarea. Each suggestion has a title input, due date picker, urgent checkbox, plus button to create a real linked task, and dismiss button. A suggestion you dismiss, edit or turn into a task is remembered, so extracting tasks again later only adds new ones.

Transcript task extraction and chat Extract tasks mode use the official extractor prompt and deterministic due-date normalization. They do not use the normal chat system prompt.

## Quick Entry And Sharing (Mac)

Cmd-Shift-Space opens Quick Entry from anywhere, prefilled with the clipboard; choose Note, Task or Tasks (one per line), pick a project (Inbox by default) and Save. For a task, each title reads a due date from words such as "tomorrow", "fri", "next week", "in 3 days" or "Nov 3" (`*` makes any short form a date, as in `*sat`). It reads urgent, asap or a lone `!` as Urgent, and assigns an `@name` that matches exactly one person (`@me` is you). Chips under the text show what will be read; removing a chip keeps its words as plain text. Promote to task reads checklist items the same way. Sharing to Poutine from another app's Share menu opens Quick Entry with what you shared: text and its link are kept together, and shared rich text with no plain text arrives as readable text.

**Send to Inbox** (Cmd-Option-Shift-Space, from any app) opens Quick Entry with what you have selected in the app you are in. It needs the Accessibility permission for Poutine (System Settings > Privacy & Security > Accessibility). Your clipboard is left exactly as it was, files and formatting included. When your clipboard holds a password (copied from a password manager) or other private item, Send to Inbox leaves it alone and asks you to select the text and use Share > Poutine instead.

A share is kept until you save it or press Cancel: if Poutine quits, crashes or has no vault open yet, the share is shown again the next time. Several shares, or a Quick Entry press while you are typing, never replace what you are writing: they wait and open one after another (the dialog shows how many are waiting). If a save fails or is refused (no vault yet, a project typed but not picked), Quick Entry shows why and stays open so you can fix it and save again, or cancel.

## Quick Capture (iPhone, iPad, Apple Watch)

Capture never waits for the app to be ready: the Action button, a Control Center or Lock Screen control, the Home Screen widget, the in-app capture button, or the paired Apple Watch (press the Record button, Double Tap, or the Ultra Action button) all start a voice or typed capture immediately, even from a locked phone. What you say or type is saved durably on the device first; nothing is lost to a kill or a crash. Voice and typed captures become **tasks** by default (the first sentence becomes the title, the rest becomes a linked note); sharing a link becomes a web source, sharing text becomes a note, and sharing an image or file becomes a source. The phone saves the file and does not extract its text. The audio itself is deleted as soon as it is transcribed — Poutine never keeps it. On the Watch, a capture shows Saved on Watch → Sent to iPhone → In Poutine as it moves across.

Captures go to the **Capture vault** you pick in the capture sheet (or the vault you used last), even when Poutine wasn't open when you captured. If that vault can't be opened yet, the capture waits in the pending list and says why; only if the vault is gone from the device does the capture go to the main vault, and its row says so. If the pending list cannot be read, the sheet keeps the captures it already showed and shows an alert. A failed save or recording shows an alert; a successful save stays a status.

## Paper (iPad)

A paper record (`paper/`) is a portrait digital-paper page: a metadata row (date, name, project, task, participants) followed by task or note rows you write into with Apple Pencil. Like transcripts, papers are labelled by date and name ("Sun, May 10, '26 · Standup") in pickers and wherever another object refers to them. Handwriting is recognized per row and mirrors into the linked task or note's text.

Freeform mode turns a row into an unconstrained ink canvas: draw anywhere, lasso-select a group of strokes, and tag the selection to turn it into a region backing a real task or note row. Recognition reruns only for regions whose ink actually changed.

## Calendar

Calendar can show Tasks, Transcripts, Notes, and Papers. Unchecking Tasks removes tasks. Kind filters, the open-tasks choice, and search apply in month view, list view, and date tabs.

Tasks appear by due date. Transcripts appear by transcript date. Notes appear on the day they were created, in your time zone. Open tasks are shown by default, and date cells can show overdue not-done tasks for that day. Month view and list view show the weeks of the month on screen (move to another month to see its dates). A day opened from a month whose list was cut off uses the same kind filters, open-tasks choice, and search as the checkboxes. A day outside that month shows everything on that day.

Dates throughout the app use friendly labels when possible: Today, Tomorrow, weekday names for the current week, and Next weekday names for the following week. Current-year dates omit the year.

## Scheduler And Reports

A routine object (`routine/`) names a cron-like recurrence, a prompt, and a target model, and produces a report object (`report/`, a Markdown file like a note) each time it runs. A new schedule is created **Off**: write its prompt, then turn it on; a schedule with an empty prompt never runs. Every schedule names the device that runs it. Schedules run on a Mac: the panel's **Runs on** picker lists this Mac and your paired Macs by name, each paired Mac with when it was last seen; pick one and save to move the schedule there. A paired device shows up as a Mac after its first sync. A new schedule runs on the device that created it; a schedule with no device runs nowhere, and its picker is empty until you choose one. A device that can't run it shows with a warning and when it was last seen: "⚠ Unknown device" (not paired here), an unpaired Mac, or an iPhone or iPad; pick a Mac instead. The panel's **Model** line shows the model it runs with ("Default — provider · model" when none is chosen), and on the Mac that runs it, a missing API key for that model right there ("⚠ Anthropic API key is not set…"). **Recent runs** lists the newest 10; **Show all** lists every run kept. On a Mac, closing the last window hides it (the Dock icon shows it again) so routines keep running; quit the app to stop them. Only that device runs it: it checks roughly once a minute, and also right away when the app opens or the Mac wakes / the app returns to the foreground. If the Mac was asleep or the app closed at the scheduled time, the **latest** missed slot runs once when it wakes, and its report says so ("Missed 5:00 AM run (ran 7:24 PM)"); when the next run is less than an hour away (half the interval for schedules that run more often than every two hours), the missed slot is recorded as skipped instead, so you get one report, not two a minute apart. Turning a schedule on never runs slots missed while it was off. **Last run** is the newest report. Each schedule keeps its 30 newest reports that nothing links to, plus every pinned report and every report something still links to (those do not count toward the 30); older unlinked ones are deleted after a run. If two windows on the same device are open, only one of them runs schedules; nothing about this is written to the vault. Reports get an id from the schedule and the time slot, so a second run of the same slot (another window or device) finds the report already there: it never adds a duplicate and never writes over the first run's report. **Test run** writes its own report and never takes a scheduled slot's. If a report can't be saved, the Jobs panel shows the error and the slot is tried again a few times, minutes apart, then skipped. Report titles use the local date of the slot. Schedules run for every vault open in the window, not only the one in front; a sandbox schedule runs only from a window where its vault is the main vault (the agent's tools act on that vault), and otherwise its report says so.

The schedule panel lists its **Recent runs** (newest first; failed, skipped, catch-up and test runs are marked) — open one to read that report. On the device that runs the schedule, **Test run** runs it immediately, On or Off (the schedule must be saved and have a prompt).

Recurring tasks create their next occurrence when the current one is done or its due date passes, with the same assignees and owning teams. When an occurrence's due date passes and it was never done, it is archived with the status Skipped as the next one is created, so an ignored series only ever has one open occurrence. A task with a status Poutine does not know (for example one another tool set) never recurs, and a recurrence rule or due date that can't be read (such as `weekly:monkey` or February 30) shows as invalid on the task and creates nothing. Every device with the vault open does this, and they agree on the same next task, so two devices never create it twice. Archiving or deleting an occurrence skips it for good: it is not recreated, and the series continues with the first occurrence after its date. To stop a series, clear the recurrence on the newest occurrence: no further occurrence is created, even after its date passes (deleting that stopped occurrence lets the series continue from the one before it). Delete whole series (the task's right-click menu, or the choice Delete offers on a task in a series) removes every occurrence, finished and archived ones included, as one delete you undo once; the first occurrence can't be deleted alone while later ones exist, so Delete offers the whole series or Archive instead. A deleted series makes no new occurrences.

## Flashcards

A flashcard (`card/`) has a front and back and is reviewed with a spaced-repetition schedule: FSRS-5. The review panel reveals the back and grades your recall Again/Hard/Good/Easy, which reschedules the card; Hard is never scheduled later than Good, nor Good than Easy. Each review is added to the card's review history; two devices that review the same card offline keep both reviews, and the later one sets the schedule. A card whose history can't be read is not reviewed (fix it from its raw file) rather than losing that history. A card forgotten 8 times while in review is a leech. A card you grade **Again** comes back about five cards later in the same session ("4 / 12 · 1 relearning") until you get it, and the summary counts the cards you relearned. Every review badge (the sidebar, the command palette, Learn's Review button) counts all due cards; the Review panel's All / Learn / Other filter narrows only the session and says so ("2 due · 1 in this deck"). Show answer moves focus to the answer, so a screen reader reads it. Extract flashcard suggestions from a note, source, or transcript's text and create the ones you want; extraction guards against re-adding a card you already created from the same text.

## Learn

**Learn** in the sidebar is a course on how GPT-2 and ChatGPT work, with Python, algorithms and math. It works offline on the Mac, iPhone and iPad. Its views are **Path** (the course in order), **Map**, **Browse**, **Glossary**, **Listen** and **Library**. Each concept page has a **Read** tab, a **Run** tab, and a **See** tab with visualizations. On a Mac, Run uses the same CPython runtime as Settings → Sandboxed Agents, with no in-app Pyodide fallback. On iPhone and iPad, Run uses the Pyodide worker inside the app. A cell whose printed result, error, or test message exceeds the output limit stops the kernel.

Courses come with the app as packs. **Library** installs or removes a pack; installing on one device installs it on every device that syncs the vault, and removing a pack keeps your progress. Your progress, notebook, review cards and daily activity (streak and daily goal) are saved in the vault and sync. Learn opens on the course you last worked in, or last chose if that is later, on every device. Learn cards are reviewed in **Review** with your other flashcards.

### Listening mode

**Listen** plays Learn without looking at the screen — on a walk with headphones, or with the Mac. Pick a walk length (15, 30 or 45 minutes); the walk plays your **Up next** pages, then the cards due today, then the next new pages. A page is read in the order of its Read tab, and a fill-in blank is read as "blank". Pages with nothing to hear (only code or visualizations) are listed as **Read later**.

- **Cards:** the front is read, then a pause for you to answer, then the back. Answer **Got it** or **Missed it** on screen, on the Watch, or with your headphones' next/previous track buttons during the pause. Grades count like answers in Review.
- **Controls:** play/pause, previous/next, **Repeat sentence**, **Speed**, **Didn't get it** (its cards come back sooner and the page goes to Up next) and **Add to queue** (adds the page to Up next).
- **Resume:** **Resume** continues where you stopped, on any of your devices; the position syncs with the vault.
- **Offline narration:** the narration is recorded ahead of time in one voice and ships with the app, so listening needs no network. A page whose recording is missing is read by the system voice.
- **Apple Watch:** the Watch's Listening screen shows the chapter and controls the iPhone: play/pause, Got it / Missed it, Repeat, Didn't get it and Add to queue. Double Tap plays or pauses, and the **Listen in Poutine** complication resumes playback.
- On the Mac, the keyboard's media keys control playback.

## Command Palette And Search

Press Cmd-K to open the command palette. Type to find objects in every mounted vault (archived ones are left out), recent objects, commands, panels, settings and create actions; when semantic search is set up it adds results by meaning, and pages from the in-app browser's history show up too. Enter or a click opens the result in a new tab group; Cmd-Enter or Cmd-click opens it in the current group, and Opt-Enter or Opt-click replaces the current tab, as on a list row. Escape closes the palette.

**Search** (Cmd-Shift-F) opens a search list over the whole vault, with a filter button to narrow it.

### Keyboard shortcuts (Mac)

<!-- shortcut-table:begin (generated from the shortcuts registry in menu-actions.yaml; do not edit) -->
| Shortcut | Action |
|---|---|
| Cmd-T | New Tab |
| Cmd-W | Close Tab |
| Cmd-Shift-W | Window: close |
| Cmd-Option-W | Close Other Tabs |
| Cmd-Shift-T | Reopen Closed Tab |
| Cmd-[ | Back |
| Cmd-] | Forward |
| Cmd-Shift-] | Next Tab |
| Ctrl-Tab | Next Tab |
| Cmd-Option-Right | Next Tab |
| Cmd-Shift-[ | Previous Tab |
| Ctrl-Shift-Tab | Previous Tab |
| Cmd-Option-Left | Previous Tab |
| Ctrl-Cmd-Shift-Right | Move Tab to Next Group |
| Ctrl-Cmd-Shift-Left | Move Tab to Previous Group |
| Cmd-1 | Tab 1 |
| Cmd-2 | Tab 2 |
| Cmd-3 | Tab 3 |
| Cmd-4 | Tab 4 |
| Cmd-5 | Tab 5 |
| Cmd-6 | Tab 6 |
| Cmd-7 | Tab 7 |
| Cmd-8 | Tab 8 |
| Cmd-9 | Last Tab |
| Cmd-Shift-\ | Show All Tabs |
| Ctrl-Cmd-S | Show/Hide Sidebar |
| Cmd-Option-N | New Window |
| Ctrl-Cmd-1 | Open Chats |
| Ctrl-Cmd-2 | Open Tasks |
| Ctrl-Cmd-3 | Open Notes |
| Ctrl-Cmd-4 | Open Projects |
| Ctrl-Cmd-5 | Open People |
| Ctrl-Cmd-6 | Open Transcripts |
| Ctrl-Cmd-7 | Open Papers |
| Ctrl-Cmd-8 | Open Sources |
| Ctrl-Cmd-9 | Open Calendar |
| Cmd-N | New Task |
| Cmd-Shift-N | New Note |
| Cmd-Shift-C | New Chat |
| Cmd-Shift-P | New Project |
| Cmd-Shift-U | New Person |
| Cmd-Shift-D | New Source |
| Cmd-Shift-M | New Transcript |
| Cmd-Shift-E | New Paper |
| Cmd-Shift-Space | Quick Entry |
| Cmd-Option-Shift-Space | Poutine: Send to Inbox |
| Cmd-Shift-K | Make card |
| Cmd-Shift-A | Attach Files… |
| Cmd-Shift-F | Open Search |
| Cmd-L | Open Search |
| Cmd-K | Command Palette |
| Cmd-F | Find… |
| Cmd-G | Find Next |
| Cmd-Shift-G | Find Previous |
| Cmd-E | Use Selection for Find |
| Cmd-D | Pin |
| Cmd-Option-U | Raw file |
| Cmd-Shift-I | Copy ID |
| Cmd-Option-Y | History |
| Cmd-S | Save |
| Cmd-, | Settings… |
| Cmd-O | Choose Vault… |
| Cmd-Z | Undo |
| Cmd-Shift-Z | Redo |
| Cmd-B | Note editor: bold |
| Cmd-I | Note editor: italic |
| Cmd-Option-2 | Note editor: heading |
| Cmd-E | Note editor: code |
| Cmd-Shift-9 | Note editor: check-list |
| Cmd-Option-Enter | Note editor: promote-task |
| Cmd-K | Note editor: link |
| Cmd-Z | Note editor: undo |
| Cmd-Shift-Z | Note editor: redo |
| Cmd-F | Code editor: find |
| Cmd-G | Code editor: find next |
| Cmd-Shift-G | Code editor: find previous |
| Cmd-Shift-L | Code editor: select matches |
| Cmd-[ | Browser panel: back |
| Cmd-] | Browser panel: forward |
| Cmd-R | Browser panel: reload |
| Cmd-L | Browser panel: focus address |
| Cmd-Z | Flashcard review: undo grade |
| Cmd-Y | Chat: preview attachment |
<!-- shortcut-table:end -->

Quick Entry works while Poutine is in the background. In the note editor Cmd-K inserts a link when text is selected or the caret is in a link, and opens the command palette otherwise. Letter shortcuts follow your keyboard layout. The same commands are in the menu bar's File, Edit, Navigate, Object, Sync and Help menus. New is in the File menu.

## Models And Usage

Use Settings to choose the active provider/model. The default model on a Mac or Windows PC with 16 GiB or more is `gemma4:12b` through Ollama. A device with 12–15 GiB starts on `granite4.1:8b`. A device with 8 GiB, or one whose memory is unknown, starts on `granite4.1:3b`. Any other configured model can be chosen.

Poutine supports:

- Ollama and MLX local models.
- Anthropic, OpenAI, and Azure API keys (stored in the OS secret store, never in the vault: the Keychain on a Mac, DPAPI on Windows).
- Any OpenAI-compatible endpoint (vLLM, LM Studio, llama.cpp, …) — shown as "OpenAI-compatible endpoint".
- Claude Code, GitHub Copilot, and OpenAI Codex on a Mac or Windows PC. Sign each one in under **Settings → Coding agents**, which shows each agent as signed in (with the account when the agent names it), signed out, or unknown, and **Check again** reads them again. **Claude Code**: **Sign in** opens Claude's sign-in page in your browser; paste the code the page shows into **Paste the code from the browser** and choose **Submit code**. Poutine keeps the long-lived token Claude gives it encrypted on this Mac and passes it only to Claude Code runs. Claude Code runs inside the macOS sandbox, which cannot use the Claude login in your Keychain, so a login made in Terminal does not reach it. **Paste a token** saves a token from `claude setup-token` instead, and **Sign out** deletes the saved token. **GitHub Copilot** uses your own Copilot or `gh` login; a GitHub token with Copilot access saved in its row is used instead (**Get a token** opens GitHub's new fine-grained token page: add the Copilot Requests account permission, create it, and paste it into **GitHub token**), and **Remove token** goes back to your own login. **OpenAI Codex** uses your own Codex login: **Sign in** finishes in your browser and **Sign out** signs your own Codex out too, after Poutine asks. A login variable exported in the environment the app started from (for example `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `COPILOT_GITHUB_TOKEN` or `OPENAI_API_KEY`) is used before a saved token. Copilot and Codex run as your own copies of those tools: their history, saved sessions and usage-reporting settings are the ones you set in them, and a Poutine run shows up in their history like any other session (the conversation itself lives in the vault chat, and each turn sends it again). Claude Code keeps nothing outside Poutine, with its usage telemetry off. Every run gets only the tool servers listed in **Settings → MCP servers for Poutine runs** (by default, Poutine's own chat tools): the tool servers and plugins you set up in Copilot or Codex are switched off for a Poutine run, and a run stops if any other server is on. Poutine asks before a server you add there can start, and then starts it itself for each run, so Claude Code, Copilot and Codex all reach it through Poutine. A tool of an added server asks you before it runs, unless you mark that server **Trusted**. For an added web address, **Sign in** opens its sign-in page in your browser after Poutine asks you (naming the site); if that site does not let apps register themselves, register Poutine there with the redirect address `http://127.0.0.1/callback` and enter its client id next to **Sign in**. Poutine keeps that client id (or the one it registered) for the site until a sign-in with it fails or you forget the last sign-in there, so a wrong id never comes back. **Save header** keeps a header such as an API key. Both stay on this Mac, are sent only to that address, and are forgotten when you change the address or remove the server. A server you add as a command runs on your Mac with your account's access to files and the network, outside the Claude Code sandbox, in Claude Code runs too. They share Poutine chat's read and write tools (people, tasks, projects, notes, and the rest of the vault). A write shows the tool, the target, and a diff, and it runs after you choose Approve. Approve and Deny stay clickable. A second click does not approve the next write, and Escape in another open popup does not deny this one. Deny, or waiting out the prompt, leaves the vault unchanged. Inbox cannot be archived or unpinned. Any system project, including Inbox, cannot be renamed, moved, or deleted. A description-only update stays allowed. The sandboxed agent uses the read tools, and it can create, patch, and delete the writable kinds, delete an attachment, `append_note`, `run_python`, and `attach_file` (`shared/contracts/sandbox-agent-tools.json`).
- Poutine's own sandboxed agent (Mac): a tool-calling agent that runs in an OS sandbox with no network and no access to your files except the vault through its tools. It can read the whole vault, create, change and delete objects, run Python (numpy, pandas, matplotlib) and save files it produced — a chart, a CSV — as attachments. Install its Python runtime once: **Install…** in Settings → Sandboxed Agents opens its row in Settings → Components. Poutine keeps it in its own `components` folder; a `sandbox-runtime` folder left by an earlier build is no longer used and can be deleted.

**Agent runs are always undoable.** Everything one agent run changes — from chat or a schedule — is saved as one commit named after the agent, the run and what started it. Settings → Sandboxed Agents → **Agent runs** lists recent runs with the prompt, outcome, duration, model, the tools it called and the files it changed. **Revert this run** (there, or on the run's commit in History) puts every file the run changed back the way it was, as a new commit. Before it changes anything it lists every file it will change back, create again or delete, and who made the run. If you edited one of those files after the run, the revert stops and changes nothing instead of overwriting your edit. Only runs this Mac recorded can be reverted; a commit that just looks like an agent run cannot. Changed your mind? **Undo this revert** on the revert's commit in History puts the run's files back. Scheduled agents (a schedule with the Sandbox action) have the same abilities, run only on the schedule's "Runs on" device (once, even with several windows open), and show a system notification when a run fails.

**Settings → On-device models** (Mac) lists the chat, embedding and speech models that can run on this device, with download size, estimated memory, licence and languages. One model per kind is marked **Recommended** for this device's memory; models that need more memory than this device can spare are flagged. Download and Delete manage this Mac's Ollama models (with progress and Cancel); **Download models from** picks Ollama or Hugging Face for all of them, with a per-model choice on each row (see [Using a mirror](#using-a-mirror)); models the OS manages (Apple speech, Apple Foundation Models) ask before the system downloads them. Apple Foundation Models shows as ready on a Mac with Apple Intelligence turned on; otherwise the row says why (not supported, turned off, or still downloading). A row says **In use** when the selected chat model is that name on this Ollama URL; the same name on another host still offers Use. On iPhone and iPad, Settings → Components shows the same size/memory/licence details and recommendation for the MLX models. Apple's speech model is in that same Settings → Components list. It is not on the device until you tap **Allow download**. A recording that could not be transcribed stays on the phone and offers that same tap. To save memory, only one chat model stays loaded in the local Ollama. On battery, and when the Mac does not report whether it is plugged in, an idle model is unloaded after 5 minutes (30 minutes on power).

**On iPhone**, the on-device model list is Qwen3.5 2B (the default: small, fast, good at turning notes into tasks), Gemma 4 E2B, Qwen3.5 4B, Gemma 4 E4B (needs a phone with lots of memory), Qwen3.5 0.8B (for small or older phones; fine for chat, weak at extracting tasks), Apple Foundation Models (on supported devices), plus the previous Qwen3 4B, Gemma 3n E4B, Llama 3.2 3B and Gemma 3 1B. If you had picked a model that is no longer listed (Llama 3.2 1B, Qwen 2.5 1.5B), Poutine switches to the default. A download that stops before every required model file is present stays not installed.

**Your Mac's models on iPhone and iPad.** A paired iPhone or iPad can use the Mac's Ollama models, listed in its model picker as "ollama · *model* (Mac)", once the Mac shares them. Sharing is off by default; turn it on in Settings, AI, "Share this Mac's Ollama models with paired devices". Ollama keeps listening only on the Mac itself (127.0.0.1); nothing opens it to the network. A shared model is reached only by devices you paired, over the same encrypted link LAN sync uses, so no other device on the network can use it. The vault stays on the phone, but a local-model prompt, including the vault text the chat sends with it, goes to the paired Mac over that encrypted link. The first time, iOS asks for Local Network access; allow it. If the Mac goes to sleep, leaves the network, or stops sharing while one of its models is selected, the phone says the Mac isn't reachable and suggests a downloaded on-device model instead.

**Semantic search** indexes automatically while the Mac is plugged in when the embedding Ollama runs on this Mac. If the Ollama URL points at another machine, vault text would leave this device, so background indexing waits until you allow sending it to that host (Settings → Semantic search names the host); changing the URL to another host asks again. Search queries follow the same rule: what you type in Cmd-K goes to that host only after you allow it, and until then the palette shows keyword results only.

For Ollama, Poutine checks installed and loaded models, can warm/unload models, and serializes model switching for workflows that need a stable loaded model. Model comparison and Eval can use workers for concurrent calls, while coordinating JSON writes and ranking decisions.

Each model invocation records provider, model, source, prompt/response character counts, input/output/cached token estimates or provider values, latency, duration, Ollama load/prompt/generation timings, open parallel request counts, options, status, and errors. Chat responses show elapsed response time near the message time.

The Jobs panel's model log counts provider-backed chat, Pairs, Eval, and model-comparison calls. Local slash commands are not counted as model token usage.

## Components

**Settings → Components** (Mac) is one table of every optional part Poutine can use, grouped as runtimes and model weights Poutine installs, tools you install yourself, and what macOS or the app provides. Each row shows its status, the installed and pinned version, where it downloads from (**Default**, your mirror's host, **Ollama's registry**, **Installed by you**, **macOS** or **Built in**), the download size and size on disk, and for MLX chat and Ollama whether it is running and when that was checked.

- **Install**, **Update** (the app now pins another version: the new one is downloaded and checked first, then swapped in), **Cancel**, **Verify** (re-checks every installed file against what was installed), **Show in Finder** (**Show in Explorer** on Windows) and **Remove** (asks first, says how much space it frees, and stops what runs on it first).
- Tick several rows and choose **Install selected**: they install one after another in one queue, after a check that this device has room for all of them; **Cancel all** stops the queue.
- Rows for what you install yourself (Ollama, ffmpeg, whisper.cpp, git) show the version and path found and how to install them; **Check again** looks again. Poutine never runs Homebrew and never installs or removes anything outside its own folder.
- Sandboxed Agents, On-device models and the transcription backend show what they still need with **Install…**, which opens their rows here, ticked.
- **Status** below the table shows every optional service in one place (Ollama, MLX chat, Sync and the LAN sync helper): **Not set up**, **Starting**, **Running**, **Stopped** (with the reason) or **Unreachable**, and when that was last checked. A service that is down never stops Poutine from starting.

On iPhone and iPad, **Settings → Components** lists the on-device models, their Hugging Face download source, and Apple's speech model. **Allow download** is the tap that lets the system install that speech model. Nothing downloads it before that tap.

## Using a mirror

Everything Poutine installs for you (the Python runtimes, MLX and speech weights, Ollama models downloaded from Hugging Face, the GitHub release downloads, container images) comes from a public default unless you point it at a mirror, for example a company JFrog Artifactory.

Set them in **Settings → Components → Download sources**: each of npm, PyPI, Hugging Face and Generic downloads is **Default** or a custom URL, with an optional token, **Save** and **Test source** (downloads one small pinned file and checks its checksum; for Docker it checks the mirror answers the registry API). **Fill from Artifactory…** takes your Artifactory base URL (for example `https://acme.jfrog.io/artifactory`) and one repository key per source and fills and saves every URL below. The line under the sources says where Ollama models come from: Ollama has no download-source setting of its own. On iPhone and iPad the Hugging Face row is the only one; the models then download from that mirror.

The sources are saved in this app's component sources file on this device; you never need to edit it. Each key is optional; a missing key is the public default:

```json
{
  "npm": "https://artifactory.example.com/artifactory/api/npm/npm-remote",
  "pypi": "https://artifactory.example.com/artifactory/api/pypi/pypi-remote/simple",
  "huggingface": "https://artifactory.example.com/artifactory/hf-remote",
  "generic": "https://artifactory.example.com/artifactory/github-remote"
}
```

A source URL must use https (plain http only to this device), with no user name, password, query or fragment; Poutine adds every request path under the URL you give, never at the host root. Whatever the source, every file is checked against the checksum and size this app pins, so a mirror can change where bytes come from but never what gets installed.

**With JFrog Artifactory**, create one remote repository per source and paste its URL:

A custom Hugging Face source must serve `<base>/<repo>/resolve/<rev>/<file>`, because Poutine asks for exactly that path under the URL you give. On Artifactory the base is `https://<host>/artifactory/<repo-key>`, not `/api/huggingfaceml/<repo-key>`: that API path answered 404 for the pinned files. This was verified on Artifactory OSS 7.161.26 only.

| Source | Artifactory repository | URL to paste |
| --- | --- | --- |
| `npm` | npm remote of `https://registry.npmjs.org` | `https://<host>/artifactory/api/npm/<repo-key>` |
| `pypi` | PyPI remote (default upstream `https://files.pythonhosted.org`) | `https://<host>/artifactory/api/pypi/<repo-key>/simple` |
| `huggingface` | Hugging Face remote: package type **Hugging Face ML**, URL `https://huggingface.co` | `https://<host>/artifactory/<repo-key>` |
| `generic` | Generic remote of `https://github.com` | `https://<host>/artifactory/<repo-key>` |

For the Hugging Face remote on Artifactory OSS, the admin screen's **Create a Repository** is not available (`PUT /api/repositories` is Pro only); create it with `PATCH /api/system/configuration`, sending YAML such as `remoteRepositories: {hf-remote: {type: huggingfaceml, url: https://huggingface.co}}`. On a licensed Artifactory use **Administration → Repositories → Create a Repository → Remote → Hugging Face ML**, set the URL to `https://huggingface.co`, give it a key (say `hf-remote`), and allow anonymous read or give your user read access to it. Some model repos on Hugging Face are gated; the ones this app pins are not, so the remote needs no Hugging Face token of its own.

**Tokens.** If the mirror wants a login, create an Artifactory **identity token** (your user menu → **Edit Profile** → **Generate an Identity Token**) or an access token. Poutine sends it only to that source's host: a token alone goes as `Authorization: Bearer <token>`; written as `user:token` (your Artifactory user name, a colon, the token) it goes as Basic, which every Artifactory API accepts. Paste the token in the source's token field and Save: it is kept in the Keychain, tied to that URL's host, and cleared when you point the source at another host or back to Default; the token field never shows it again. The probe below takes its token from the environment.

**Check your mirror.** In a clone of the Poutine repo, run `npm run mirror:probe` (or `POUTINE_HUGGINGFACE_SOURCE_TOKEN='user:token' npm run mirror:probe` with a token). It reads your `sources.json`, asks the `huggingface` source for every file of every Ollama model with a HEAD request, and prints one line per model: **OK**, **missing** (the mirror answered 404 or could not be reached), **mismatch** (the mirror reports a different size than the pin) or **auth** (401 or 403: a token is needed, or this one may not read the repo), then a summary. A mirror that has not cached a file may download and cache the whole file to answer its HEAD, so the probe refuses a mirror (anything but Hugging Face itself) unless you add `--allow-cache-fill`; it says so and sends nothing. `--sources <file>` probes another sources file. `npm run mirror:olah:smoke` does the same against a local [Olah](https://github.com/vtuber-plan/olah) mirror it installs into a temporary folder, then installs nomic-embed-text through it into this Mac's Ollama.

**Where each Ollama model comes from.** **Settings → On-device models → Download models from** chooses, for this Mac, between **Ollama** (Ollama downloads the model from its own registry, the default) and **Hugging Face** (Poutine downloads the model's GGUF file(s) from the `huggingface` source: huggingface.co, or your mirror when one is set, which the setting names; checks every checksum, and hands them to Ollama with Ollama's own template and settings). Each model row has its own choice too (**Use default**, **Ollama** or **Hugging Face**); changing the device-wide choice changes every model left on Use default, and **Reset all to default** clears every per-model choice. A download uses the choice in force and never quietly switches to the other way when it fails. There is no mirror route for Ollama's own registry: behind a mirror, choose Hugging Face.

Every Ollama model has a Hugging Face download at Ollama's quantisation. The file comes from the model maker when it publishes one, else from ggml-org, else from unsloth, bartowski or lmstudio-community (the plain instruct model, never a fine-tune or a merge); `src/config/onDeviceModelCatalog.json` says for each which uploader and why. Sizes can differ a little from Ollama's own download:

| Model | Hugging Face repo | Notes |
| --- | --- | --- |
| qwen3.6:27b, qwen3.8:27b | `ggml-org/Qwen3.6-27B-GGUF`, `ggml-org/Qwen3.8-27B-GGUF` | Q4_K_M plus the vision projector; the file is about 2 GB larger than Ollama's |
| gemma4:26b | `bartowski/google_gemma-4-26B-A4B-it-GGUF` | Q4_K_M plus the vision projector; no draft model (Ollama's is on no Hugging Face repo), so replies are not sped up by one |
| gemma4:12b | `lmstudio-community/gemma-4-12B-it-GGUF` | as for gemma4:26b |
| nemotron3:33b | `ggml-org/NVIDIA-Nemotron-3-Nano-Omni-30B-A3B-GGUF` | Q4_K_M plus the vision projector (Ollama ships one file with its encoders inside) |
| granite4.1:8b, granite4.1:3b | `ibm-granite/granite-4.1-8b-GGUF`, `ibm-granite/granite-4.1-3b-GGUF` | IBM's own file, identical to Ollama's |
| nomic-embed-text | `nomic-ai/nomic-embed-text-v1.5-GGUF` | Nomic's own F16 |

## Dictation

Microphone buttons record locally and insert transcribed text into the active field at the cursor. In chat, dictation can send immediately or respect the prompt queue when dequeuing is paused.

Settings lets you choose the speech-to-text backend and language. Apple Speech is the only backend on iPhone and iPad. On Windows the only choice is whisper.cpp: Settings → Components installs whisper.cpp and the ggml-base.en model, and Poutine runs `whisper-cli.exe`. On a Mac the choices are:

- Apple Speech (`apple-speech`, the default): on-device, with live text while you speak; on the Mac it needs macOS 26. It is the only backend on iPhone and iPad. Uses the microphone permission. macOS manages the language model download.
- MLX Whisper (`mlx-whisper`, optional). Poutine installs mlx-whisper and the pinned mlx-community/whisper-large-v3-turbo weights (Apple silicon; Install… below). Needs ffmpeg: run `brew install ffmpeg`.
- whisper.cpp (`whisper-cpp`, optional). Poutine downloads the pinned ggml-base.en model (Install… below). Needs whisper.cpp and ffmpeg: run `brew install whisper-cpp ffmpeg`.
- Distil-Whisper (`distil-whisper`, optional). On Apple silicon Poutine installs mlx-whisper and the pinned mlx-community/distil-whisper-large-v3 weights (1.51 GB); on other Macs it downloads the pinned ggml-distil-large-v3.bin for whisper.cpp (1.52 GB). Install… below. iPhone and iPad have no Whisper runtime, so they stay on Apple Speech.
- NVIDIA Canary (`canary`, optional). Poutine installs mlx-audio and the pinned Mediform/canary-1b-v2-mlx-q8 weights (Q8 of nvidia/canary-1b-v2, CC-BY-4.0, 1.14 GB; Apple silicon). Install… below. iPhone and iPad have no Canary runtime, so they stay on Apple Speech.
- IBM Granite Speech (`granite-speech`, optional). Poutine installs mlx-audio and the pinned ibm-granite/granite-speech-4.1-2b-plus weights (Apache-2.0, 4.23 GB; Apple silicon). Install… below. A Mac with 8 GB of RAM cannot spare that much. iPhone and iPad have no Granite Speech runtime, so they stay on Apple Speech.
- English or Auto detect language. English is the default to reduce short-recording language mistakes.

Under the backend list, **Install…** opens Settings → Components with what the selected backend still needs already selected; **Install selected** downloads it, checks every file against its pinned checksum, and keeps it in Poutine's own folder. MLX chat models in Settings → On-device models have the same Install… (on an Intel Mac that group says MLX needs Apple silicon). Poutine never uses a Python you installed yourself. Model files you placed by hand in `~/Library/Application Support/Poutine/models/` are no longer read; you can delete them.

## In-App Browser (Mac)

Choose **Open browser** in the command palette to browse the web in a panel. Type an address, or words to search the web (DuckDuckGo). The toolbar has Back, Forward, Reload and Stop.

- **Clip** (scissors) saves the page as a web source with a readable copy and a screenshot, plus a linked note; with several vaults mounted it asks which vault to save into. Clipping a page you already clipped refreshes that source's readable copy and screenshot and keeps its name, project and your other edits. The page's note is found again and the new text is appended under a heading "Clipped again" with the date, once; it does not add a second note. A clip with no page address does not invent one: the source's address stays empty and the same text finds the same source.
- **History** lists the pages you visited and searches them; **Clear browsing data** erases the history file (not only hides it) and the browser's cookies, site storage and cache (press twice to confirm). History stays on this device: it is not stored in the vault and never syncs. Visited pages also show up in command palette results.
- Chat can look up your browsing history only if you allow it in Settings → **Browser history in chat**.

## Browser Clipper Extension

Poutine includes a browser extension for Chrome-compatible browsers and Safari.

The extension saves the current page as a web source with a linked note, a Markdown link and a compressed screenshot. Clipping the same page again refreshes the source and appends to its note, the same way as Clip in the in-app browser. The popup can also create an optional task with title, urgency, due date, owner, and New status. Owner starts as you (the vault's current user); type to search the vault's people and pick one from the list. Text that matches exactly one person is accepted as that person; text that matches nobody or several people is marked and the clip waits until you pick someone or clear Owner. The right-click menu version includes selected page text as an excerpt.

On startup, Poutine checks extension status for supported browsers and shows install or update actions in the sidebar when needed.

## History, Raw, Schema, SQL, And Rebuild Index

Raw shows the exact backing file.

History opens a Git-backed object history viewer when the vault has commits. It can compare two versions, compare a version to the current worktree, and restore an older version as the latest file content.

Schema shows object schemas and relationships.

SQL runs read-only queries against the derived SQLite index. Use the table picker to generate `select * from <table>`.

Rebuild Index rebuilds the SQLite index from vault files and reports the last run time and change count.

## Settings

Vault settings sync with the vault: the system prompt, the official task extractor, and the People directory settings (URL, headers, field mapping). Everything else is kept on each device and does not sync: the current user, appearance, model selection, transcript backend/language, notification preference, browser extension status, API keys and tokens, and the permission to send email addresses to the People directory. Basic/Advanced mode is remembered on this device and does not sync.

**Current User** (in Settings) names which person in the vault you are, on this device. Each device sets its own, so two people sharing a vault each see their own tasks. It is used for defaults such as "My tasks" and assigning an Open task with no assignees.

The system prompt is sent for normal model-backed chat turns. It is not sent for transcript extraction or chat Extract tasks mode.

## Locked-down Macs

Poutine needs no admin rights. Drag it into the Applications folder in your home folder if you can't write to the main one. It installs no login item or helper that needs your password.

- **Company proxy and certificates.** Poutine follows the proxy in System Settings → Network, including an automatic proxy configuration (PAC) file, and trusts the company root certificate your IT department installed in the Keychain (Mac) or the Windows certificate store. This covers model providers, MCP servers, tracker sites, component downloads, Remote Sync, and the Claude Code, Codex and Copilot runs. You set nothing up. A proxy or certificate setting you made yourself (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`) is kept for the coding agents. A proxy that asks for a password (or signs in with your Windows account) is not supported for Remote Sync and the coding agents yet.
- **A company model gateway.** Set `ANTHROPIC_BASE_URL` to your gateway's `https` address. Claude Code may reach it on a private network address. Loopback and link-local addresses are still refused.
- **Tools without admin rights.** Settings → Components finds ffmpeg, whisper.cpp and git in `~/.local/bin`, `~/bin` or a Homebrew unpacked into your home folder, and Ollama, Docker Desktop and Xcode in the Applications folder in your home folder.
- **The Safari clipper.** It needs Xcode, but not `sudo xcode-select`: Poutine uses Xcode for that step itself.
- **What still needs your IT department.** Accessibility access for Send to Inbox (use Share → Poutine instead), Bluetooth and local-network access for LAN Sync (Remote Sync works without them), and a firewall that lets the Mac accept incoming connections for LAN Sync.

## Security And Encryption At Rest

Vault files are protected at rest by the operating system, not by app-level content encryption (see `docs/vault-encryption-design.md` for the threat analysis behind this decision).

- Windows: BitLocker whole-volume encryption protects the vault on a lost or stolen PC. Settings → Security shows the current BitLocker status, or says it could not be determined.
- Mac: FileVault whole-volume encryption protects the vault on a lost or stolen machine. Settings → Security shows the current FileVault status and, when it is off, a shortcut to the FileVault pane in System Settings. If the vault lives on an unencrypted external drive, Settings warns that FileVault does not cover it.
- iPhone/iPad: vault files, the git store, and the derived index carry the iOS Data Protection class "complete until first user authentication" — content is encrypted while the device is powered off or has not been unlocked since boot, and background sync keeps working after the first unlock.
- Backups: a Git repo backup can optionally be protected with a password (Settings → Backups, on a Mac, iPhone or iPad; each opens the others' backups). Backups are listed by date. Password-protected backups are authenticated AES-256-GCM, saved as `.tgz.enc`, and require the password to unpack; there is no recovery if the password is lost. An unprotected backup is a plain `.tgz`. The safety copy made before a restore is encrypted the same way when the backup being restored is encrypted, and stays a plain `.tgz` when it is not. On a Mac, a password-protected backup from an earlier Poutine still opens when the password is correct and the file is intact. Restoring an encrypted backup removes the decrypted unpack when it finishes, fails, or is cancelled.
- A backup, a backup status check, a restore, a folder copy, and a diagnostic export save unsaved work first. If that save does not succeed, Poutine stops and writes nothing. A finished backup also posts a notification. A restore keeps device-only files (open conflicts, conflict copies, this device's settings, the agent-run log, the pairing audit, usage data, logs, and local-backup copies); an open conflict is marked "From before restore". Any other file the backup does not hold (a hidden file, a file added outside Poutine) is moved, never deleted, to a dated folder in the vault's `.poutine/restore-leftovers` on every device (never next to the vault or in the backup folder, which may be in iCloud Drive), and the result names that folder and how many files it holds. That folder is not synced or backed up: move what you want to keep back into the vault. A restore keeps each file's executable bit but no other permission, and does not bring back empty folders. A conflict on an attachment or any other non-text file shows each side's size: keep one side; it can't be merged by hand.
- File → Back Up Vault copies the vault into a new folder in a location you choose. Poutine names that folder and does not change a folder that is already there. A second copy leaves the first one as it was. The copy includes the vault's Git history and leaves out this device's working area, caches, logs, and usage data. Open it later with Choose Vault. It is not one of the dated backups in Settings → Backups. While it copies, the Jobs panel shows how many files and bytes are copied so far, and Stop cancels the backup without keeping a partial folder. When the copy finishes, a notification names the folder, and choosing it shows the folder in Finder.
- Restoring a dated backup on a Mac (Restore, not Restore Fresh) adds one commit, "Restore vault to <date>", on top of the vault's history: nothing after the backup is lost from History, and your other devices receive the restore as a normal change (a device asks before it applies a restore that deletes most of the vault).
- Remote Sync: vault content pushed to the repository is not encrypted by Poutine — use a private repository (see Remote Sync).
- Shared-machine hardening (advanced): a vault is a plain folder, so it can be kept inside an encrypted APFS sparse bundle (`hdiutil create -type SPARSEBUNDLE -fs APFS -encryption AES-256 ...`) and opened from the mounted volume for at-rest protection against other users of the same Mac.

## Privacy

Poutine does not start analytics, auto-updaters, Electron crash reporting, or app telemetry. Network use is limited to actions you trigger, such as model provider calls, local Ollama, browser extension communication with the local app, People directory lookups when you enter an email (after you allow the host), or downloads/install commands you run outside the app.
