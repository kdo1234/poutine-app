# Conflict Convergence Design (B1 + B3)

The fix for the deepest gap: resolutions that **converge across peers** instead of
oscillating, and an auto-merge that doesn't depend on wall-clock skew.

## B3 — auto-merge is already content-deterministic (with a stable tiebreak)

`mergeObjectFields(policy, base, ours, theirs)` decides each field from **content**, not
local time, and is **symmetric** (A-merges-B == B-merges-A).

### One merge engine

ONE engine merges every object file, in TypeScript: `mergeVaultFile`
(`src/domain/vaultFileMerge.ts`: base, ours and theirs of one file in, the merged text or the
conflicts out, pure) over the field merge in `src/domain/objectThreeWayMerge.ts`. The save
boundary (`vaultSaveBoundary.ts`, a file changed on disk under an in-app edit) calls it
directly. The sync resolver (`PoutineGitCore`, LAN and relay sync on the Mac helper and iOS)
runs the same code through JavaScriptCore:

- **Bundle:** `npm run merge-bundle:generate` (`scripts/build-merge-bundle.mjs`) bundles
  `src/domain/mergeEngineBundleEntry.ts` and everything it imports (the engine, the generated
  policy, the TOML reader, smol-toml) with esbuild, `platform: 'neutral'` (no Node or DOM API
  is reachable), into one script embedded as a Swift raw string in
  `swift/PoutineGitCore/Sources/PoutineGitCore/PoutineMergeBundle.generated.swift`. A string, not
  a SwiftPM resource, so it reaches the single-binary Mac helper and the iOS app as it is.
  `merge-bundle:check` (in `generated:check`) fails when it is stale (RULE-2), and
  `src/domain/mergeEngineBundle.test.ts` runs the bundle in a bare VM context against every
  shared case.
- **Bridge:** `MergeEngine` (`PoutineGitCore/MergeEngine.swift`) evaluates the bundle once in a
  `JSContext`, guarded by a lock (one context, calls serialized), calls
  `PoutineMerge.mergeVaultFileJson` with the request as JSON and the B1 resolution lookup as a
  JS function, and decodes the result. A JavaScript exception, an engine that fails to load or
  a result that doesn't decode is a whole-file conflict, never merged text (STORE-4).
- **Swift keeps the plumbing:** the index conflicts libgit2 leaves, writing the merged or partial
  file, the resolution store, the audit log and the conflict inbox
  (`StructuredPoutineGitConflictResolver`, `StructuredVirtualBase`). It decides nothing about
  fields.
- **Kept sides go through the engine too:** when the user keeps a side of a field conflict (or
  edits its value), the inbox asks the engine for the object file with that field set
  (`PoutineMerge.writeObjectFieldJson`, `writeVaultObjectField`; contract
  `shared/contracts/merge/field-writes.json`): the value keeps its TOML type, a Markdown body or
  frontmatter field is set like any other, and the write is refused (`stale`) when the file no
  longer holds the local side the conflict recorded. A whole-file resolution is recorded in the
  resolution store keyed by the two files' git blob OIDs, so a merge that runs again (before the
  resolution's merge commit, or on the peer) settles it the same way (SYNC-1).
- **Binary files are sides, never text (SY1):** each side of a whole-file conflict is a
  `ConflictSide` (`swift/PoutineSyncCore/Sources/PoutineSyncCore/ConflictSide.swift`): blob OID,
  size, binary, and `deleted: true` for a side that removed the file (never a missing value). A
  text side's text is the record's `localValue`/`remoteValue`. A binary side is never
  text-merged: the conflict copy writes the remote side's raw bytes beside the record
  (`<copy>.remote.<ext>`), keep remote writes those bytes after checking their blob OID, keep
  local checks the file is still the local blob, and a manual merge is refused. The dialog shows
  a binary side by its size. A copy with no sides (a raw file, or a record without sides) is never
  applied: it asks for a re-sync, which records the conflict again.

The policy:

- **Source:** the kind files `kinds/*.kind.toml` — a field's `merge` (a strategy, `keys` inside a
  table, or `rowKey` for a rows field) and `[merge.clockGroups]`; the defaults per field type
  (`mergeTypeDefaults`) and for every kind (`mergeAllKinds`) are in `scripts/generate-kinds.mjs`;
  settings/*.settings.toml (a vault file) holds the non-object files (`files`); object rules are the kind TOML (field `merge`). Most fields need no
  annotation.
- **Generated:** `npm run rules:generate` resolves it into `src/domain/mergePolicy.generated.ts`;
  `rules:check` (in `generated:check`) fails when it is stale, when a kind file names a field it
  doesn't have, when a schema uses a field type without a default, or when a `rows` field
  has no row key.
- **Kind:** from the vault folder, else from `format` (`poutine.<kind>.v<n>`); a file of no
  known kind gets the object-base clocks only and is written back with every key.
- **Reader:** one TOML reader, `src/domain/tomlReader.ts` `parseSpecToml`: smol-toml (TOML 1.0)
  and nothing else (D6). A multi-line string reads as the spec says, and a bare date or time is a
  TOML date (`Date`), which crosses to Swift as its RFC 3339 text in milliseconds and compares as
  an instant. The old `"""` dialect is not read as it was written (a clean break, no conversion).
  Literal strings, inline and nested tables, multi-line arrays, dotted keys and comments after
  values read as TOML says.
- **Writer:** a merged object is written by the app's canonical writer (`objectYaml.ts`), the
  same bytes a save writes; keys the schema doesn't declare keep our file's text when their
  values didn't change and are written from their values when they did. The result is read back:
  one that would not read back as exactly the merged values is a whole-file conflict. Keys are
  written in an order both sides compute alike (the base's keys, then the rest by code point),
  so two devices merging the same pair write the same bytes.
- **Proof:** `shared/contracts/merge/cases.json` (objects), `files.json` (settings.yaml) and
  `shared/contracts/toml/parse-shapes.json` (reader shapes after the toml-test valid
  categories) run against the TS engine (`src/domain/objectMergeContract.test.ts`,
  `src/domain/tomlSharedContract.test.ts`) and, the same files, through the bridge (Swift
  `MergeContractTests`). Every case runs both ways round and reads the merged file back with the
  real reader; `expected.rendered` pins the bytes.

Every strategy first keeps the shared value when both sides agree (also when they only differ
in serialization: `5` vs `5.0`, a set in another order) and takes the changed side when only
one side changed. The strategy decides only a field **both** sides changed differently.
A `scalar` field a side (or the base) lacks holds its schema default for these decisions (see
"Defaults" below):

| Strategy | Used for (default by type) | Both sides changed it |
| --- | --- | --- |
| `scalar` | `id`, `string`, `number`, `boolean`, `enum`, `date`, `datetime`, card `reviewLog` (one JSON value) | conflict |
| `text` | `text` (bodies, descriptions, transcripts), plus the free-text names and titles the kind files list | line-level diff3, word-level inside a region both sides edited; edits to the same words conflict |
| `set` | `id[]`, `string[]` | base items both sides kept, then every addition sorted by code point; a removal on either side wins; conflict only when a side dropped the whole field |
| `rows` | `paperRow[]` (by `rowId`), `taskSuggestion[]` (by `title`) | row by row: rows added, removed or edited on different sides merge; a row both sides edited merges by its fields' strategies; a row removed on one side and edited on the other conflicts (the whole file, since the inbox applies one field value) |
| `latest` | `updatedAt`, person `external.fetchedAt` | the later instant |
| `earliest` | `createdAt` | the earlier instant |
| clock group | study `listenedAt` + `listenedUnit` + `listenedSentence` | the side with the later clock takes the whole group |
| `fields` | `table` (person `external`) | merged key by key as dotted fields (`external.etag`) |

Details the vectors pin:

- **Clocks** (`latest`, `earliest`, clock groups) compare the **instant** each value names —
  quoted or bare, with or without milliseconds, `Z` or an offset — by one strict RFC 3339
  parser (`parseTimestampMillis`; a date that doesn't exist is not a time). Equal instants fall
  back to the text, so every device picks the same value. A missing side takes the other.
  Never a conflict.
- **Clock groups** (`[merge.clockGroups]` in the kind file): fields that only mean something together,
  stamped by one clock field. When both sides changed the group, the newer clock takes the
  whole group (equal clocks: the larger member values, compared by a canonical text, so both
  sides agree); a group changed on one side only merges field by field. Today: a study's Learn
  listening position (docs/learn/listening-mode-design.md).
- **Rows** (`kinds.<kind>.rows`): an array of tables merges row by row, rows matched by their
  key field. The order: both sides' moves and additions merged as one sequence (two additions
  at one place in code-point order of their keys); when moves cross, the side whose key list
  sorts first keeps its order. Rows without a unique key merge as one value.
- **Sets** compare and sort the **decoded** strings by code point (never by Unicode canonical
  equivalence), so every device writes the same list.
- **Text** (`mergeText3`) is symmetric: two same-point insertions are kept in code-point order
  (not "remote first"), and a choice between two equivalent regions (a Markdown bullet
  re-styled, an emptied vs a blanked region) is made by content, never by which side is local. A
  Markdown body is the kind's body field and merges by the same rule.
- **Fields the schema doesn't declare** are never dropped: they merge as `set` when every side
  holds a list of plain strings, else as `scalar`. (At the save boundary the in-app copy never
  holds them — the serializer carries every undeclared key and table over from the file on
  disk, checked by reading the copy back — but `mergeObjectFields` merges any it is given.) A
  key holding a dot (`"127.0.0.1"`) stays one key.
- **Exact comparison (Unicode).** Every merge decision compares strings code unit by code unit,
  as JS does, never by canonical equivalence (NFC `é` and NFD `e` + U+0301 differ): a value
  re-normalized from NFC to NFD is a change; two spellings of a new value conflict on both
  devices; a set keeps both spellings in code-point order. Vectors "unicode: …".
- **Defaults.** A `scalar` field with a schema default (`pinned = false`, `status = "new"`,
  `reviewLog = "[]"`) that a side or the base lacks holds that default for every decision. So a
  base without `pinned`, ours `pinned = false` and theirs `pinned = true` merge to `true` (ours
  never changed the value), and a side that dropped the field holds the default. When the sides
  agree and only one wrote the value, the written value is kept. Text and set fields keep their
  own rules (a missing text merges as empty; dropping a whole list still conflicts).
- **A table and a plain value of one name** (one side made `meta` a string, the other added
  `meta.b`) can't both be written: every such key conflicts and keeps our value
  (`tableShapeCollisions`; a virtual base marks the plain key unknown and drops the table
  keys).
- **Whitespace-only line edits.** Text lines align modulo Markdown re-serialisation noise (a
  re-styled bullet, trailing whitespace). A re-styled bullet stays noise, but a line a side only
  gave new trailing whitespace (a Markdown hard break, `"  "`) keeps that side's text when the
  other side edited elsewhere; both sides: the code-point smaller.
- **Size caps (DoS bounds).** A text value over 1 MiB of UTF-8 on any side is never diffed: when
  both sides changed it, it conflicts (a one-sided change still merges). One text merge fills at
  most 16M LCS cells over all its line and word regions (each region at most 4M); running out
  conflicts the whole merge, so the result never depends on which side was diffed first
  (`maxMergeTextBytes`, `maxTotalLcsCells`). A conflict over the size cap carries `reason: "text-too-large"` on its
  field (the merge result, the stored conflict record, the inbox entry's field change), and the resolve dialog says so.
  A copy of an object file (`entryKind: "object-copy"`) has an empty `device`: its kind is `entryKind`, never text there.
- **What the conflict reports.** Each conflicting field with every side's value as the TOML
  text the writer writes (the inbox applies it as `key = value`; the B1 key is built from the
  same text), the Markdown body as `$body` with the body texts, and the partial working copy
  (merged fields at their merged value, conflicting ones at ours). A file the engine can't read
  (invalid TOML, a Markdown file without frontmatter), a conflicting array of tables, or an
  engine failure is one whole-file conflict.
- **settings.yaml** (a vault file in settings/*.settings.toml, `format: yaml`): merged by top-level key block.
  Equal blocks are kept; with a base, a side that left a key unchanged takes the other side's
  change; `createdAt` is the earliest instant; `vaultId` and `name` follow the primary side (the
  older vault: earliest `createdAt`; equal: the smaller text); without a base (a device joining a
  vault) an empty value never beats a value and other keys follow the primary side; with a base,
  a key both sides changed differently is a whole-file conflict. The output is LF-normalized and
  the same bytes whichever side merges. No field is named in code.

**Why text merges instead of conflicting.** Free text (bodies, descriptions, transcripts, names
and titles) merges line by line and word by word, because that keeps both sides' words whenever
they touched different ones, and still conflicts when they changed the same words; every other
string is one value and conflicts (splicing two edits of an id, an email or a hash invents a
value neither side wrote). A conflict would keep both sides too, but would put every "I typed a
line, you fixed a typo elsewhere" sync into the inbox.

Because the inputs are content (the three versions, anchored by the git merge-base),
every device computes the same result regardless of sync order or who merges — it is
already convergent. The only residual is a *semantic* one: `updatedAt` max lets a
fast clock "win". It is still deterministic: equal instants fall back to comparing the
text (see "Clocks" above), so every device picks the same value. We do **not** silently
LWW genuinely divergent fields — those become conflicts, and a manual resolution of one is
recorded so every peer applies it (B1).

## Recovering git locks a killed writer left

git and libgit2 take a lock file for every ref or index write (`refs/heads/main.lock` while
`git_reference_create` moves `main` in a commit or fast-forward, `HEAD.lock`,
`packed-refs.lock`, `index.lock`) and rename it into place. A writer killed in between leaves
the lock, and every later commit or fast-forward then fails "failed to lock file" — forever.
Holding the repo writer lock proves no Poutine writer is live, but not that no other git is (a
terminal's `git add` of large files, `gc`, `rebase` in the vault). So under it such a file is removed
(`GitIndexLockRecovery.removeAbandonedWriterLocks`) only past a 2 s grace and only when one walk of
every process shows no process has it open (git keeps a lock open while it writes one) and no live
git that started before the lock was written may be working in the vault (SD4): git closes a ref
lock once written and renames it only when its transaction commits (a `git update-ref --stdin`
between `prepare` and `commit`), so sweeping such a lock let the next commit write its own lock
under that git's rename. A git counts when its working directory is in the vault or in a linked
worktree of it (each `.git/worktrees/<name>/gitdir`), a path in its arguments or environment (`-C`,
`--git-dir`, `--work-tree`, `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`) leads into one of those by
device and inode (so a spelling through a symlink counts), one of their paths appears there as
text, or this user can't read those (another user's git, e.g. root's). Shared cases:
shared/contracts/git-lock-sweep/repo-git-cases.json. The Mac walks every process through libproc (fds, `proc_pidpath`, a git's
working directory and `KERN_PROCARGS2`; no subprocess; not `proc_listpidspath`, which skips a
process whose mapped-region walk fails and so can miss a live holder; a git that exits during the
walk is skipped, as it renames nothing). On iOS no other process can open a file in the app's own
container, so every aged lock there is residue. A vault outside it (iCloud Drive, a File Provider)
is reached by other devices' gits, whose live locks sync in like any file: there the sweep removes
only a lock written while one of this app's own writers held the repo lock and died
(`RepoWriterJournal`: every hold of such a vault writes a marker it heartbeats and removes, and a
marker the next hold finds records the dead writer's span until a sweep has run). A live lock
another device's git wrote inside that span goes too: no walk sees the other device (SYNC-4 Known
gap). Electron's twin (`electron/openFileHolders.ts`) runs the same walk on a worker
thread so the main process never blocks on it, reads `/proc` on Linux, and where it can't tell
(win32) removes a lock only when the writer lock was just reclaimed from a dead Poutine owner. A
kept lock fails only the commit that needs it, and the write queue retries it (SD3); a git left
running in the vault (a pager over `git log`) keeps a really abandoned lock until it exits. The
walk knows a git CLI by its executable name (`git`, `git-*`): a libgit2 program counts only while
it holds a lock open, which libgit2 does until it renames the lock, so only the instant between its
close and its rename is missed (a SYNC-4 Known gap):

- **Mac helper:** right after `MacRepoWriteLock` is acquired — the first write after startup and
  before every write.
- **Every sync and save commit** (helper and iOS): at the start of `commitLocalChanges`, run on
  the libgit2 driver's actor so it never races the driver's own writes. On iOS, where the app is
  the only writer, the sync's whole exchange, the passive apply, conflict resolutions and the
  save commits share `InProcessRepoWriteLock` (one in-process lock per vault), so a save never
  runs between a sync's awaits.
- **Electron:** `removeAbandonedGitLocks` (`electron/gitIndexLockRecovery.ts`) under the
  same writer lock (`electron/repoWriteLock.ts`): the save and snapshot autocommits run through
  `withRecoveredRepoWriteLock`, and agent-run commits call it under `withRepoWriteLock`.

The writer lock itself has one protocol, `shared/contracts/repo-write-lock/protocol.json`, which
Electron, the helper and the soak's writer implement and whose cases their tests run (SYNC-3):

- **Acquire:** `mkdir .poutine/sync/.writer.lock` (atomic), then write `owner` with the pid, a
  fresh random token and the process start time.
- **Heartbeat:** the holder touches `owner` every 2 s while it holds the lock — a LAN sync holds
  it for the whole exchange.
- **Stale:** the heartbeat is older than 15 s AND the owner process is gone (no such pid, or the
  pid now runs a process that started at another time). A live lock is never reclaimed on a
  timer, however long it is held. A lock with no readable owner (its writer died between
  `mkdir` and the owner write) is stale after 5 s.
- **Reclaim:** create the sibling claim file `.writer.lock.reclaim` exclusively, re-read the
  owner under it and give up unless it is unchanged and still stale, rename the lock to a
  tombstone (atomic), re-check the tombstone, delete it. Two waiters can't both break one lock.
- **Release:** only while `owner` still names our token.

A lock younger than 2 s is left alone, the sync's own refs (`refs/poutine/`, `refs/remotes/`)
included: a git CLI outside the writer lock (a `git status` refreshing the index) may hold one
for milliseconds, and a live writer's lock is never crash residue.

## Bounding what a peer's bundle can cost

A paired peer's bundle is untrusted input, bounded before it touches the repository
(`BundledLibGit2RepositoryDriver`): the object count the pack header declares is checked before
indexing (at most 250,000), blob sizes come from object headers (`git_odb_read_header`, never by
inflating a blob) against a 256 MiB expanded-tree cap, the tree walk stops at 32 levels and
500,000 visited entries, and any rejection after indexing deletes the pack files the import
added, so a rejected pack never stays in `.git/objects/pack` (`PackImportLimitsTests`).

## B1 — manual resolutions are synced *data*, keyed by content

A manual resolution is a **resolution record**, so every peer applies the same decision.

**Key** = `sha256(objectPath ␀ field ␀ a ␀ b)`, where `a`, `b` are the local and remote
values sorted (`ConflictResolutionStore.key`). It deliberately leaves out the base, which
changes after a resolution (a criss-cross re-merge has a new merge-base), and is
order-independent, so device A's "A vs B" and device B's "B vs A" give the same key, and a
peer that meets the same divergence later finds the record. Stored in
the vault-root `sync-resolutions.json` (synced with the vault — NOT under `.poutine/`, which is git-excluded and never synced):

```
{ "<key>": { objectPath, field, resolvedValue, decision, deviceId, at } }
```

**Write:** when the user resolves a conflict, the resolved field value + decision are
recorded under its key.

**Consult:** before the resolver emits a field conflict, it looks up the key. If a
record exists, it **auto-applies** the recorded value — no re-prompt, identical on
every device. So: resolve once on any device → it propagates and is applied
everywhere → no re-conflict.

**Convergence of the records themselves:** two devices may resolve the same conflict
concurrently, producing two records for the same key. `sync-resolutions.json` is merged by
a **deterministic union** (not the normal conflict path): per key, keep the record
with the higher `(at, deviceId)`. So even concurrent resolution converges to one
winner applied everywhere — no oscillation. The merge driver special-cases this file
so it never itself lands in the conflict inbox.

**Prune (Y4):** the store does not grow forever or keep deleted content. Before every
local commit (`LibGit2VaultRepository.commitLocalChanges`),
`ConflictResolutionStore.pruneInWorkingTree` drops each record whose `objectPath` no
longer exists, or is not an object path under the current kind registry (a file left in
a folder that is no longer an object directory, as after a kind rename); root-level
files and the vault settings keep theirs. The prune is a function of the tree only, so
peers that reach the same tree drop the same records and the union still converges
(ThreeDeviceConvergenceTests). Git history keeps the dropped records; it is not rewritten.

## Held mass deletions (Y2)

A merge whose incoming side deletes at least 10 files and 80% of the local vault (the
incomplete-tree peer signature) no longer blocks sync. `BundledLibGit2RepositoryDriver`
applies every other change, keeps those files in the merge commit (never a fast-forward
to the peer's tree), and records the hold per peer in the device-local
`.poutine/sync/held-deletions.json` (`HeldDeletions`). The Sync panel's Conflict Inbox
shows "<Device> deleted N of M files" with the list, **Apply deletions** (after an
explicit confirm; removes only files still as they were held, then commits) and **Keep
mine** (drops the hold). The merge records the peer as a parent, so the next round does
not hold the same deletions again; each peer's hold is its own entry. Moves are not
deletions (Z8, P3): exact-content renames pair up first, an edited-and-moved file still
counts, and system files (root-level files, dot folders) count on neither side.

## Histories that share no commit (SY6)

A peer whose history of the vault was restored or started over shares no commit with this
device's, and the merge never makes a union of the two (`UnrelatedHistoryRule`,
`UnrelatedHistories`): sync with that peer pauses and each device asks its user which side to
keep. Both transports serve a bundle by one rule (`SyncBundleRequests.check`): up to the server's
head, from a base its history holds (an ancestor of that head) or from none. A request for a base the server's history no longer holds gets a
signed `unknownBase` refusal, and the requester asks for the whole history, which it keeps only
under `refs/poutine/unrelated-history/<peer>` until the user answers.

The ref a device tracks a peer at (`refs/remotes/<peer>/main`) only moves forward during sync:
an import that would move it backward or sideways is refused. So does the peer's head a merge
that stopped on a conflict holds pending (PENDING-FORK): a pushed or pulled head it holds, or an
older one, changes nothing, and one that forks from it (the peer's history was rolled back past
it, or the remote was restored or rewritten) is refused, so the commits the user has not
resolved are never dropped. A head that shares no commit with it still replaces it (the ref an
unrelated history's refusal left), and a note-history erase rewrites the remote's pending head the
same way as `main` first, so the erased head holds it. **Use the peer's** is the one
sideways move, made by the user's answer and not by a sync (`settleUnrelatedHistory`): main
moves to the peer's head (the replaced head stays under `refs/poutine/kept-history/`) and the
tracked ref moves with it, so the next pull asks from the head both devices now hold. This keeps
SYNC-1: after the answer the two devices hold the same head, and the other device's question
goes on its next sync because the histories share a commit again. Nothing merges by device
or time; the only device-specific input is the user's answer, which the other device sees as
plain history.

A paired peer's head that forks from the pending one asks the user which to keep (FORK-CHOICE),
through the same question and notice as an unrelated history: the record
(`.poutine/sync/unrelated-histories.json`) carries the typed cause `forked`, the parked head as
`localHead`, the peer's as `incomingHead`, and each side's commits and files since the commit both
share (`localSide`, `incomingSide`), and the refused head is held under
`refs/poutine/unrelated-history/<peer>` until the answer. Nothing changes until then. The answer
runs under the write lock (SYNC-3, `settleForkedHistory`) and keeps the dropped side's commits
under `refs/poutine/kept-history/` (STORE-1). **Keep the held changes** keeps the parked head
pending for the conflict; a head of that peer's that drops it is taken as no change (a stale
push), and the requester takes nothing from a peer that no longer holds the base it tracks, so
the sync pushes this device's head instead. Once the user resolves the conflict (which answers an
open question the same way), the peer merges that resolution and its next head holds the kept
commits, which forgets the question. Until the conflict is resolved, the kept question shows as
an informational notice with **Ask Again**, the declined-history re-ask path: it forgets the
question, so the next sync with that peer asks again about its forked head. The notice re-reads the
list when the answer returns, so it needs no conflict event or sync's end to show. Once the conflict is
resolved there is no choice left: the platform no longer lists the question
(`ConflictResolutionService.listUnrelatedHistories`) and refuses Ask Again, while the record stays
so the peer's forked head is taken as no change until it holds the kept commits. **Use the peer's** drops the parked head from the conflict:
the merge output it left (files unedited since) goes back to main's bytes, files the user edited
stay as local edits, the peer's conflicts settle and the pending ref goes, so the next sync
merges the peer's new head and both devices end on it. That answer is recorded before its first
step (`.poutine/sync/fork-take-pending.json`, `PendingForkTake`) and forgotten after its last:
the parked head goes under the kept ref first, and each step is one a rerun finishes or finds
done (a file still holding the merge's bytes goes back to main's; one already back or saved since
stays). A kill at any point leaves that record, and the next launch's `finishInterruptedCheckout`
(where every sync and save starts, and the Mac helper's start) runs the rest, so no parked commit
is lost and the question and conflicts settle as if never stopped (SYNC-4). A forked question is never one of the
declined histories a sync refuses unfetched: the forked head shares this vault's roots. The
remote relay is no paired device: its forked head stays only refused.

A note-history erase between LAN peers (ERASE-LAN) is the one sideways head a sync takes, and
only when it verifies. The erasing device records the erase in a sidecar and names it in the
bundle header (`erasures`). The receiver verifies first: what it holds of that peer (tracked head
or the pending import), with the note erased, must be history the incoming head holds, and so
must the erase's own head. Only then does it rewrite the tracked head, the held import and `main`
(each keeping its pre-rewrite pack), under the write lock; an erase that does not verify changes
nothing and the head stays refused. An erase this device took that the incoming head lacks is
rewritten into that head before the merge, so the note cannot come back, and the peer takes the
erase from this device's next bundle. A bundle may start from a base from before an erase whose
head the served head holds (`isSyncBase`), which keeps the old tracked head a valid base.

A first sync (ERASE-LAN-2) has no head of the peer to verify from, so the shared history stands
in: each named erase's own head must be history the incoming head holds, and a commit of `main`
the peer lacks, with all the named notes erased, must be too. Only an erase of exactly those
notes from this device's own history makes that commit, so the erased version of a shared commit
proves nothing about another note. An erase rewrites the heads the erases recorded before it
hold, so a second erase before the next sync leaves both named and verified together. The
erasing device rewrites the imports its LAN conflicts hold pending when it erases, after the push.
A peer head it rewrites with its own erases is recorded in `erased-peer-heads.json` (the newest
64 per peer): a pull asks from the head the peer holds (`peerHead`), and the next rewrite of that
peer's head reads only the commits after the last one rewritten. Over the bundle cap, a range's
cut holds the erase and is never history the receiver holds, such as this device's rewrite of
the receiver's own commits: the receiver's ref would move off the sender's line, and the sender's
own commits could then follow only in one range with the merge.

**Keep this device's** keeps the question as declined, with the head it declined. A later sync
with the peer whose head is still that one is refused before anything is asked for or sent, so a
declined history is not fetched again on every sync (32g); a peer head that moved is fetched once
more, refused without a question when every root of it was declined, and remembered as the new
declined head. **Ask again** forgets the declined question, so the next sync fetches and asks.

The same rule holds for a push from that peer (32h, 32j, S39). `SyncBundleRequests.checkPush` is the one
push rule both transports apply to a pushed manifest once it is verified as the peer's: when the
pushed head is the declined one, or it moved on and every root the manifest names was already
declined, or the manifest names no roots and that peer's history was already declined, the device
answers with a signed `BUNDLE_REFUSAL` that names the manifest's nonce and the reason
`declinedHistory`, before any chunk is taken (LAN), or before the manifest is acked so no chunk is
sent (Bluetooth, which sends the refusal before the receive ends). The pusher's send ends with
"<peer> did not take this device's changes: …". Those roots are the sender's signed claim of the
history's root commits. A push that names a root that was not declined is taken, and the merge
refuses it without a question when every real root was declined. A pull of a moved head is still
fetched once.

## Acceptance
- Resolve a conflict on one device → other devices auto-apply it (no re-prompt).
- Resolve the *same* conflict differently on two devices → all converge to the
  deterministic `(at, deviceId)` winner (no flapping).
- Auto-merge result is independent of sync order / which device merges.

## Status
A device that never merged a peer adopts the established vault's `vaultId` on its first
handshake (both fresh means the smaller id wins; `VaultJoinRule`). The adopt is automatic
only while the joining vault holds no user objects (`VaultJoinRule.hasUserObjects`: a file
under a kind folder that is not a `system = true` object). A never-synced vault with its
own notes refuses (`vaultJoinNeedsConsent`, event `vault_join` / `needs_consent`); the user
chooses Join (merge), a `sync` with `joinVault`, or Keep separate. A relay-only device never
adopts: a relay bound to another vault id is refused (`wrongVault`). LAN frames are
AEAD-sealed per pair (`LanFrameSecurity`). Membership changes are owner-signed.
Every merge first checks the incoming commit's and the vault's `settings/vault-format.json`
(`VaultFormatGate.checkMerge`), so a build that is behind refuses a newer format over
LAN, Bluetooth and the relay alike ("Update Poutine on <device>"); the LAN `pv` is
compared before a peer is dialed.
`ConflictResolutionStore` holds the key, the record and the deterministic union merge.
The resolver consults it in `mergeStructuredFields`, writes the record on a manual
resolve, and union-merges `sync-resolutions.json` on the import path.

Cleartext LAN frames are refused by default on both ends (test-only override
`acceptsLegacyCleartextForTesting`). A joiner's `settings/settings.yaml` merges per
top-level key (earliest `createdAt`, identity follows the older vault, empty never beats
a value on add/add). The merge is declared in `settings/*.settings.toml` and run by the
one engine. Merges of criss-cross histories use a recursive and structured virtual base
(`git_merge_commits` and `StructuredVirtualBase`).

Swift runs the TypeScript merge engine through JavaScriptCore (`MergeEngine`,
`PoutineMergeBundle.generated.swift`). `[[rows]]` merge row by row on the save boundary
and on sync.

## Tests
How convergence is verified (all Swift, loopback only, no real Keychain):

| Suite | Where | What it proves |
|---|---|---|
| `LanConvergenceSuite` | `swift/PoutineGitCore/Tests` | Every LAN case runs on BOTH backends: the git-CLI double and the production stack (`LanTcpSyncTransport` + `SyncCoordinator` + `LibGit2VaultRepository` + `StructuredPoutineGitConflictResolver`) over real TCP. |
| `LanProductionStackScenarioSuite` | same | TOML set-merge / field conflict, md body divergence, binary both-edited, delete-vs-edit, rename-vs-edit, CRLF, 3 devices over TCP. Quiescence oracle: identical `main^{tree}`, no conflict markers, no `MERGE_HEAD`/`index.lock`, empty incoming bundle dirs. |
| `LanFaultInjectionSuite` | same | `SyncFaultInjector` (test-only seam; nil in production) at `afterImport`, `afterMergeBeforeFinalize` (active + passive) and `midBundleChunk(n)` (either sender), plus crash residue (dead-owner `SyncLock`, truncated staged bundle, stale outgoing bundle, stale `.git/index.lock`, `refs/heads/main.lock`, `HEAD.lock`, `packed-refs.lock`, sync ref locks) → `git fsck` clean and the next sync converges; a fresh lock (a live git) is left alone. |
| `SettingsJoinMergeTests`, `CrissCrossMergeTests` | same | Join `settings.yaml` merge through the engine (incl. CRLF, different vaultIds, `createdAt` as an instant) and one-sided edits over criss-cross histories merge cleanly; a genuine same-key edit still surfaces. |
| `RemoteRelayHttpFailureTests` | same | Loopback smart-HTTP relay (`git http-backend` behind Basic auth): correct token converges; wrong token → `authenticationFailed` in ≤3 requests; missing token → "requires a token". A stalled server is a known issue (no libgit2 server timeout is set yet — deferred, `XCTExpectFailure`). Push rejection and concurrent `sync()` are in `RemoteRelayPushRejectionTests` / `RemoteRelayConcurrencyTests`. |
| `RelayLanInterleavingSuite` | same | A relay round racing a LAN round on one repo fails cleanly (lock / ref CAS), stays intact and converges; a relay head older than a LAN import is "nothing new", not an error. |
| `ConvergenceFuzzSuite` | same | Seeded model-based fuzzer: 3–5 devices, random ops (own files/binary/rename/delete, own TOML field, tag set-merge, own md line) and random syncs over direct libgit2 / LAN / relay, then full gossip. Oracle: no errors or spurious conflicts, identical trees, every own write and tag survives, deletions stay deleted. 25 seeds × 18 ops in `swift:test`; `npm run test:fuzz:nightly` = 1,000 seeds × 80 ops. Reproduce: `POUTINE_FUZZ_SEED_START=<seed> POUTINE_FUZZ_SEEDS=1 [POUTINE_FUZZ_OPS=n] [POUTINE_FUZZ_KEEP=1]`. |
| `MergeContractTests` | `swift/PoutineGitCore/Tests` | The bridge: `shared/contracts/merge/cases.json` and `files.json` and `shared/contracts/toml/parse-shapes.json` (the files the TS tests run) through `MergeEngine`, both ways round, the merged file read back and every field compared exactly, `expected.rendered` bytes and byte symmetry pinned; a JavaScript exception, a bundle that doesn't load and a result that doesn't decode are whole-file conflicts; the B1 lookup crosses the bridge; 64 concurrent calls agree; 500 file merges in under 5 s. |
| `PackImportLimitsTests` | `swift/PoutineGitCore/Tests` | A pack over the object cap, a tree with a non-syncable path and a 70-level tree are rejected before any ref moves and leave no pack behind; an ordinary bundle still imports. |
| `MacRepoWriteLockTests` | `mac/BluetoothSyncHelper/Tests` | Acquiring the writer lock sweeps the git locks a killed writer left; the shared lock protocol's cases; a live holder is never broken on a timer; a dead owner is reclaimed once its heartbeat ages out; racing waiters never hold it together; release leaves a lock that no longer names us; an ownerless writer lock is reclaimed after 5 s, a fresh one is not. |
| `HelperProcessE2ETests` | `mac/BluetoothSyncHelper/Tests` | Two real `PoutineLanSyncHelper` processes over the Electron stdio JSON protocol (`POUTINE_HELPER_TEST_TRUST_DIR`, `POUTINE_HELPER_NO_BONJOUR`, `set_peer_endpoint`): pair with a code, sync both ways, `list_conflicts`, `kill -9` mid-sync → respawn → converge with a clean `.git`. |
| `LanLegacyCleartextSuite`, `SyncLockDeadOwnerSuite`, `SyncLockExclusivitySuite` | `swift/PoutineSyncCore/Tests` | Cleartext refused on listener and dialer; a killed process's sync lock is recovered at once; racing syncs get exactly one holder, only the holder releases it, and a live holder whose heartbeat lapsed keeps it. |
