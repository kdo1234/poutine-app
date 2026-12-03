# Tracker mirror (Jira / Asana / GitLab)

Two-way mirroring between the tasks of one Poutine project and the issues or tasks of one
external tracker project (built in three phases: J1 the engine, J2 the Jira connector, J3 the
Asana connector; then the GitLab connector, I1). Decisions: tasks ↔ issues/tasks and people/teams matched by email
(for GitLab, by GitLab user id — see "GitLab"); only
linked projects are mirrored; different fields changed on both sides both apply, and the
same field changed on both sides goes to the conflict inbox; a delete archives on the other
side and nothing is hard-deleted; every member's device that holds their own token for the
site mirrors the link with that token (docs/shared-vaults-design.md: no runner
device); polling every 5 minutes while the app is open, plus "Sync now".

## Pieces

| Piece | File |
|---|---|
| Vocabulary: link, canonical fields, `RemoteItem`, `TrackerConnector`, records, run summary | `src/domain/trackerMirror/mirrorTypes.ts` |
| Field-level three-way merge | `src/domain/trackerMirror/mirrorMerge.ts` |
| One run for one link | `src/domain/trackerMirror/mirrorEngine.ts` |
| Poutine task ↔ canonical fields, imported-task ids | `src/domain/trackerMirror/mirrorPoutineFields.ts` |
| Ports (tasks, people, teams, conflict inbox, records) | `src/domain/trackerMirror/mirrorPorts.ts` |
| Clash → conflict inbox entry | `src/domain/trackerMirror/mirrorConflicts.ts` |
| Links + records files | `src/domain/trackerMirror/mirrorLinks.ts`, `src/services/trackerMirror/trackerMirrorFiles.ts` |
| Poller (5 min, backoff, Sync now, devices with a token) | `src/services/trackerMirror/trackerMirrorService.ts` |
| HTTP policy (retries, 429, typed errors) | `src/services/trackerMirror/trackerHttp.ts` |
| Main-process relay + per-device credentials | `electron/trackerRelay.ts`, `src/services/trackerMirror/trackerRelayTransport.ts` |
| Connector registry (lazy) | `src/services/trackerMirror/connectorRegistry.ts` |
| Mock tracker server + reference connector | `src/test/mockTracker/mockTrackerServer.ts`, `src/services/trackerMirror/mockTrackerConnector.ts` |
| Jira connector (Cloud v3 + Data Center v2) | `src/services/trackerMirror/jiraConnector.ts`, `jiraAdf.ts`, `jiraWiki.ts` |
| Mock Jira (both flavours) + recorded fixtures | `src/test/mockTracker/mockJira.ts`, `src/test/mockTracker/fixtures/jira-*.json` |
| Link mapping (status map, Jira team groups) | `src/app/trackerMirrorMappingModel.ts`, `src/components/TrackerMirrorMappingForm.tsx` |
| Asana connector (J3) | `src/services/trackerMirror/asanaConnector.ts` |
| Mock Asana server + recorded Asana exchanges | `src/test/mockTracker/mockAsanaServer.ts`, `src/services/trackerMirror/fixtures/asana-recorded.json` |
| GitLab connector (REST v4) | `src/services/trackerMirror/gitlabConnector.ts` |
| Mock GitLab server (a non-admin's view) | `src/test/mockTracker/mockGitLabServer.ts` |
| GitLab live gate (real GitLab in a throwaway container) | `scripts/gitlab-live-test.mjs`, `src/services/trackerMirror/gitlabLive*.live.test.ts`, `src/test/liveTrackerHarness.ts` |
| People mapping (tracker user id → Poutine person, by hand) | `src/app/trackerMirrorPeopleMapping.ts`, `src/components/TrackerMirrorPeopleMapping.tsx` |
| Relay network stack (Chromium, keychain CAs, system proxy) | `electron/trackerRelayFetch.ts` |
| App runtime (lazy) and ports | `src/app/useVaultBackgroundServices.ts`, `src/app/vaultBackgroundPorts.ts`, `src/app/trackerMirrorRuntime.ts`, `src/app/trackerMirrorPorts.ts` |
| Settings UI | `src/components/TrackerMirrorSettings.tsx`, `src/app/trackerMirrorSettingsModel.ts` |

## Storage

- **Links** — `settings/tracker-mirror.json` (synced). A link names the Poutine project, the
  tracker site and project (Jira: project key + optional JQL; Asana: project gid), an optional
  status map, and its options. Every device that has a token for the link's site mirrors it.
- **Records** — device-local `.poutine/tracker-mirror/records/<linkId>.json` (each device keeps
  its own merge base, so no two devices write one file; one record per line, sorted, rewritten
  only when a record changed). A device with no records yet adopts every pair by marker and
  deterministic id. Per task: the
  tracker id and key, the tracker's `updated` stamp, the last-synced value of each field (the
  merge base), open clashes, and the `localGone` / `remoteGone` tombstones.
- **Device-local** — `.poutine/tracker-mirror/state.json` (incremental cursor, last full
  listing, backoff, last run summary), `.poutine/tracker-mirror/runs.jsonl` (runs that changed
  something or failed), and `.poutine/tracker-mirror/<linkId>-teams.json` (external ↔ Poutine
  team refs a run has matched by name — see "People and teams"; `createFileMirrorTeamMapStore`
  in `trackerMirrorFiles.ts`), and `.poutine/tracker-mirror/<linkId>-creates.json` (the creates
  in flight: task id → when its create was first sent, written before the create — see "A
  run"). Polling never produces a sync commit.
- **Credentials** — per device, per tracker site, in the main-process secret store
  (`trackerCredential_<tracker>-<host>`; a tracker under a path is keyed by host and path,
  `jira-tools_corp_example_jira`, so two trackers on one host never share a token or a tracker
  account namespace — `trackerConnectionId`). Tokens are never synced and never reach the renderer.
  The relay sends requests through Chromium's network stack in a dedicated in-memory session
  (`electron/trackerRelayFetch.ts`, `net`/`session.fetch`): certificates are verified by the OS,
  so a self-hosted GitLab or Jira Data Center behind a company's private CA works once that CA
  is trusted in the macOS keychain, and the system proxy settings apply. A redirect fails the
  request (the token never follows one); `credentials: 'omit'` keeps a tracker's session cookie
  out. Failures are typed: `network` (host not reachable — VPN off, DNS, refused, timeout;
  retried, then the run backs off), `tls` (certificate not trusted; the run stops with a hint
  to trust the company CA), `invalid` (a redirect: check the address).
  SEC-1: the relay sends only to a site a link in a mounted vault names
  (`settings/tracker-mirror.json`, read by main; `not-linked` otherwise), so it is no proxy
  to any host a renderer picks; adding a link stores it first, checks the project through
  the relay, and takes the link out again when the tracker refuses it.

## A run

1. List the tracker scope — in full, or incrementally from the last remote cursor (full at
   least hourly and on "Sync now"). Full listings include archived/closed items.
2. Each listed item: reconcile its record; or adopt it (an item carrying a Poutine task marker,
   or whose deterministic task id already exists); or import it as a new task. Archived items
   with no record are not imported. Adoption never archives anything: a found task in another
   Poutine project is moved into the linked one when no other link of the vault mirrors that
   project (a re-link: unlink the tracker project from P1 and link it to P2, and its tasks move
   to P2), and skipped with an item error when another link does; a marker that names no task of
   this vault (another vault mirroring the same tracker project) imports the item like any other.
3. Records not listed: on a full listing the item is read by id (`getItem`) — only the
   tracker's "not found" archives the task; an item outside the link's filter for now (a JQL, a
   label or milestone filter, or offset pages that shifted) keeps mirroring by its record. On an
   incremental listing the item is unchanged, unless the pair has a local edit: then the item is
   read by id first, so a push never lands over a tracker edit the listing missed.
4. Tasks of the project with no record (and not archived) are created in the tracker with the
   Poutine task id as a marker. Every create of a run is written to the device-local creates log
   before the first is sent; a task already in it is first looked up by its marker
   (`findCreatedItem`, the project's items created since the attempt, ignoring the link's
   filter) and adopted if found. A log that can't be read creates nothing that run (READ-2).

The next incremental cursor is the latest `updated` stamp the listing saw minus the run's
length and a minute (the tracker's clock, not this device's), so an edit made while the run was
listing or writing is listed again; re-listed items reconcile without writes.

A task file that exists but can't be read or parsed is never "deleted": its pair is skipped for
the run with an item error, nothing is written on either side (`createAppMirrorTaskStore` throws;
READ-2). Imported tasks get ids derived from the tracker site and item id, so a run that stopped
before saving its records — or a link re-created after an unlink — adopts both copies instead of
duplicating them. Per-item failures are logged and the run continues; auth, rate-limit and
network errors stop the run and back off (5, 10, 20 … minutes, capped at an hour; at least as
long as a 429 asks). The HTTP client resends only idempotent requests (GET, PUT, DELETE, and
POSTs that only read or set a state — searches, GraphQL queries, Asana's addTag) after a 5xx or a
network failure; a create is sent once, since it may have landed (429s are retried for every
request: the tracker did not apply it).

One tracker project mirrors into one Poutine project per vault: Settings refuses a second link
to the same tracker, site and project (whatever its filter — filters can overlap), and of two
such links an older vault already has only the first one created runs. On one Mac, one window
per vault runs the mirror: the poller takes the device-local run lease (the scheduler's lease
owner, `electron/routineLeaseOwner.ts`, purpose `tracker-mirror`) before each link and renews
it while a run is in flight; another window runs nothing, and its "Sync now" says so. The mirror
runs for each window's primary vault only; a mounted secondary vault's links run where it is the
primary vault (where the mirror starts is wired by `useTrackerMirrorService`).

## Every member mirrors with their own token

In a shared vault every member's app mirrors the link with that member's own token
(docs/shared-vaults-design.md "Tracker mirror in a shared vault"):

- **Changes made on GitLab** are applied by every member's app to its copy. They are the same edit
  in every copy, so the vault's git merge takes them without a conflict.
- **Changes made in Poutine** are pushed by the app of the device that made them, with that
  person's token. The engine asks `localChangeOwner` (`src/domain/trackerMirror/mirrorEngine.ts`;
  the app's `createGitMirrorChangeOwner` in `src/app/trackerMirrorPorts.ts` reads the task file's
  latest commit, whose subject names the device that saved it). A change another device made
  waits `mirrorOthersChangeGraceMs` (10 minutes) for that device; if the tracker still doesn't have
  it then, this app pushes it, so an author who went offline doesn't lose the change.
- **Creates** follow the same rule: the creating device's app creates the item; the others wait
  the grace period, then look it up by its marker before creating it.

## Merge

Per field, with B = base, L = Poutine, R = tracker: equal → nothing (base follows); only one
side changed → that side wins; both changed differently → clash. Lists (assignees, labels) are
sets. `archived` never clashes: archiving wins. Fields merged are those both Poutine and the
connector hold: title (`name`), status, assignees, due date, urgent, archived. Description and
labels exist in the vocabulary for connectors; Poutine tasks do not carry them yet.

A connector must round-trip what it accepts (e.g. a status it maps back to the same Poutine
status); a value it silently drops is pushed again on the next run.

A skipped recurring occurrence (status `skipped`, archived by the scheduler) is never pushed as
done (S28): the mirror compares and pushes `skipped`, and each connector closes the
item as done AND marks it with the `poutine-skipped` label (`trackerSkippedLabel` in
`mirrorTypes.ts`), so the tracker tells a skipped occurrence from a done one. GitLab closes the
issue and adds the label; Jira transitions it to a done-category status and adds the label;
Asana completes the task and adds a `poutine-skipped` tag; the mock tracker sets `done` and the
label. Reading back, a closed/done item with that label is `skipped` (`trackerReadStatus`), so
the status round-trips; the label is never mirrored as a plain label, a labels edit keeps it,
and pushing any other status removes it. On an item reopened on the tracker the label means
nothing (its open status wins). No tracker status maps to `skipped` (a status map naming it is
refused): the label is the only way a tracker says skipped. There is no GitHub connector yet;
one would follow the same rule (close as completed with the label).

A status pulled from the tracker runs the task save transforms (`[[saveTransforms]]` in `kinds/task.kind.toml`) for
`completedAt` (stamped once when the task becomes done, cleared on reopen) with no current user,
so `assignCurrentUserWhenInProgress` never assigns the mirror's runner to a task the tracker left
unassigned (`poutineTaskPatch` in `src/domain/trackerMirror/mirrorPoutineFields.ts`).

Trackers that hold one person per item (Asana; Jira's assignee) declare
`capabilities.maxPersonAssignees`, and trackers with one team slot (Jira's team field)
`capabilities.maxTeamAssignees`. The engine then mirrors only the first mirrorable people (teams) of
a task (in task order) up to the limit and keeps the others Poutine-only, like a person without
an email; when the tracker reassigns, the tracker's person goes first in the task's assignees so
it stays the mirrored one. Without the limit, a two-person task would lose its second assignee
on the next poll.

## Clashes

A clash writes one field-level entry to the existing conflict inbox
(`.poutine/sync/conflict-inbox.json`, entry id `tracker-mirror:<link>:<task>:<field>`, with a
`ConflictRecord` copy whose values are TOML literals). Neither side of that field changes while
the entry is open; the other fields keep syncing. "Keep local" leaves the task as it is and the
next run pushes it; "keep remote" writes the tracker value into the task and the next run
settles without writes (the engine rebases the field on the tracker value at clash time once the
entry is gone). If the tracker changes the field again while the entry is open, the entry's
remote value is refreshed.

## Deletes

Never a hard delete, either way. Poutine task archived → tracker item archived; task deleted or
moved out of the project → tracker item archived and the pair stops mirroring (only for a pair
this link has mirrored — never for a task it is about to adopt). Tracker item archived → task
archived; item deleted (the tracker answers "not found" when it is read by id) → task archived;
an item merely outside the scope is not deleted. When an item the mirror took for deleted shows
up again (a record an earlier build marked `remoteGone`), the pair is restored and the task the
mirror archived is unarchived — the archive is never pushed to the tracker.
Connectors decide what "archive" means: Jira closes or archives, Asana completes and tags.
Unlinking stops mirroring and leaves both copies.

## People and teams

People are matched by email through the H1 resolver (`resolvePersonReference`); an unknown
tracker user becomes an email-keyed person (email-born id, name from the tracker). That create
never replaces a file (`createAppMirrorPerson`): an absent file is created create-only, and a
file already at the id — an email-born person whose primary address changed since, or one
another device just created — is read and updated (the mirror's addresses and tracker accounts
unioned in, every other field kept), also when the create loses that race. The people
port asks its person lookup one question at a time (`MirrorPersonLookup`; the app's
`readModelMirrorPersonLookup` answers each with a bounded read-model query — a person by id, an
address's holders, a name's matches — never the whole person table), so its email, name and
account lookups are asynchronous; only merge redirects are prefetched for the run. A question
the read model can't answer throws (READ-2): the item (or, for the run's tracker-account and
redirect reads, the run) is deferred, never read as "nobody", which would create a person over
one the index can't see. A person
without an email is not mirrored and is kept on the Poutine side. When People directory lookups
are configured for the vault (H2), a person the mirror creates triggers a lookup the same way
adding a person by email does — `createMirrorPeoplePort`'s `onPersonCreated` hook calls H2's
`requestPeopleDirectoryLookup` (debounced/cached/deduped by its coordinator), fire-and-forget so
a slow or failed lookup never delays or fails the mirror run.

**Trackers that hide emails** (Jira Cloud shows most users by `accountId` only). For a connector
that offers `accountForEmail` (Jira) — and only then; other trackers mirror people by email only
and write nothing extra on people — the people port keeps tracker accounts on the person, in H1's flat `[external]` table as
`trackerAccounts = ["<connection id>:<tracker user id>"]` (e.g.
`jira-acme_atlassian_net:557058:f581…`; the connection id is the credential's, so per site),
indexed by the read model table `person_tracker_accounts`. An account seen next to an email (a
listing that shows the email, or the create/update response for an assignee the connector found
by email) is remembered on that email's person. An account listed *without* an email and on no
person yet is resolved by asking the tracker (`connector.accountForEmail`, Jira's exact-email
user search, which works on hidden emails) for the accounts of likely people — same first name,
or assigned in the linked project — and remembering every exact match: names only choose whom to
ask, matching stays by email. Failing that, the mirror keeps a person keyed by the account
(`person_t_…`, name from the tracker, no email) with canonical token `account:<id>`. Auto-merge
keeps every account of a merged group; detaching the People directory keeps them. Polling an
unchanged scope writes nothing (no task, person or tracker writes).

Teams go through `MirrorTeamPort` (`src/app/trackerMirrorPorts.ts`,
`createReadModelMirrorTeamPort`), wired to T1's team read model in `trackerMirrorRuntime.ts`. An
inbound tracker team maps to the one Poutine team whose title is **exactly its name** (folded:
case and accents ignored; an active team first, else an archived one) — the only identifier both
sides share, since Poutine teams carry no tracker id and there is no "look up a team by name"
tracker capability to invent one. The lookup is the choosing module's bounded exact-title query
(`chooseByExactTitle` in `src/app/referenceChoosing.ts` over `objectIdsWithTitle`, KIND-3 /
READ-1), asked once per name per run; a name two teams share is left unmapped (never the first
match), and a lookup the read model can't answer defers the item. **Design decision:** an external team
with no matching Poutine team name is left unmapped — the mirror never creates a Poutine team
from a tracker group (teams are a first-class object with members/leads; auto-creating one from
a bare name would be a guess, not a match). Its assignee is simply dropped from that field, the
same as a person with no email; nothing else about the item fails.

The push direction (a Poutine team assignee → a tracker ref to write) only has an answer for a
team the tracker has actually shown this device — this run (having just matched it while
processing that same item; the engine computes the remote side before the local side so this
works even within one item) or an earlier one, via the device-local
`.poutine/tracker-mirror/<linkId>-teams.json` cache. A team never seen inbound is not pushed and
stays a Poutine-only assignee. Re-polling an unchanged team assignment writes nothing on either
side (idempotent), and matching never creates duplicate mappings or teams.

## Connector contract (J2 / J3)

Implement `TrackerConnector` over a `TrackerTransport` (site-relative paths; the relay adds the
site and the token) and register it in `connectorRegistry.ts` as a lazy import:

- `describeProject` — check access and return the project name (Jira: also detect `cloud` vs
  `datacenter` from `serverInfo` and return it as `flavor`).
- `listItems` — page through every item of the scope including closed/archived ones; honour
  `since` when `capabilities.incremental` (Jira: `updated >= …` in JQL; Asana: `modified_since`).
- `getItem` — one item by id wherever it is (inside the link's filter or not); null only when
  the tracker answers "not found".
- `createItem` — store the Poutine task id as a marker (Jira: entity property; Asana:
  `external.gid`; GitLab: a hidden comment in the description) and return it as
  `poutineTaskId` on later listings. Sent once: never retried after a failure in transit.
- `findCreatedItem` — the item a create for a task made, by its marker, among the project's
  items created (or, Asana, changed) since a day before the attempt, ignoring the link's filter.
- `updateItem`, `archiveItem`, `unarchiveItem` — never delete.
- `capabilities.maxPersonAssignees` (optional, added by J3) — how many people one item holds.
- Throw `TrackerHttpError` codes (the shared HTTP client does this for you).
- `capabilities.maxTeamAssignees` (optional, added by J2) — the same for team assignees.
- Optional (added by J2, additive): `accountForEmail(link, email)` when the tracker may list
  users without their email (see "People and teams"); person assignees carry the tracker's own
  id as `externalId` (and an `email` whenever the tracker shows one, including the address the
  connector assigned by in a create/update response).
- Optional (added by I1, additive): `capabilities.unknownAccounts: 'mapping'` — a tracker user
  with no visible email that no person holds is never made a person; it stays a tracker-only
  `unmapped:<id>` assignee until mapped by hand (see "GitLab" → People); `listPeople(link)`
  lists the project's people for that mapping; `capabilitiesFor(link)` gives capabilities that
  depend on the link (the engine reads them through `connectorCapabilities`);
  `describeProject` may return a canonical `projectKey` and `options` the link stores.

Authentication types in the relay: Jira Cloud = account email + API token (`basic`); Jira Data
Center = personal access token (`bearer`); Asana = personal access token (`bearer`); GitLab =
personal access token with the `api` scope (`bearer` — GitLab accepts `Authorization: Bearer`
for personal access tokens). Tests run against the mock tracker servers and recorded fixtures —
never a real Jira or Asana; GitLab additionally has an opt-in live gate against a throwaway
local GitLab (see "GitLab" → Tests).

## Jira

`createJiraConnector` (`jiraConnector.ts`), loaded on demand. Sign-in per device: Jira Cloud =
account email + API token (`basic`); Data Center / Server = personal access token (`bearer`) —
the Settings form sends Basic when an account email is entered. `describeProject` reads
`/rest/api/2/serverInfo` (`deploymentType` "Cloud" → `cloud`, anything else → `datacenter`) and
the link stores `flavor`; Cloud then uses REST v3, Data Center REST v2.

| Poutine | Jira |
|---|---|
| title | `summary` |
| description (markdown; not merged — Poutine tasks have none yet) | Cloud: ADF (`jiraAdf.ts`); DC: wiki markup (`jiraWiki.ts`) |
| status | the status, changed only through **workflow transitions**: the link's `statusMap` (Jira status name → new/open/done, edited under "Mapping") first, else the status category (To Do → new, In Progress → open, Done → done). With no direct transition the connector walks up to 4 steps toward the target; no path → item error. |
| assignees | `assignee` (one person: Cloud `accountId`, DC the user's stable `key` — a rename keeps it; pushed by the user's current `name`, `GET /user?key=` — found by exact email) + one team: Cloud's Atlassian Teams field (auto-detected, or `options.teamField`), or a group-picker field mapped by `options.teamGroups` (`"Poutine team=jira-group"`, edited under "Mapping") |
| due date | `duedate` |
| urgent | `priority` in `options.urgentPriorities` (default Highest/High/Blocker/Critical); pushes `options.urgentPriority` (High) / `options.normalPriority` (Medium) |
| labels | `labels` (minus the archive label) |
| archived | label `poutine-archived`; archiving also transitions to a Done-category status, and an archived issue's status is not read (it never reads back as done). Unarchive removes the label. Never a delete (Jira's own issue archiving hides issues from search, so it is not used). |
| create marker | entity property `poutine` = `{ taskId }`, read back with `properties=poutine` on search |

Listing: Cloud `POST /rest/api/3/search/jql` with `nextPageToken`; DC `POST /rest/api/2/search`
with `startAt`; JQL `project = "KEY" [AND (link JQL)] [AND updated >= "yyyy/MM/dd HH:mm"] ORDER
BY key ASC`. JQL dates are minutes in the Jira user's time zone, so incremental listings start a
day before the cursor (re-listed items reconcile without writes). An issue the mirror created
that the link's JQL does not match keeps mirroring by its record (read by id), and a lost create
is looked up with `project = "KEY" AND created >= …` (no link JQL). An assignee Jira has no user for
(`user/search` finds nobody) pushes the other fields and fails the item with a message; the next
run tries again. Tests: `jiraConnector.test.ts` (both flavours against the mock),
`jiraFixtures.test.ts` (recorded Cloud/DC exchanges, plus a check that the mock answers in the
recorded shapes), `mirrorJiraEngine.test.ts` (the engine end to end over the mock Jira) and
`tests/electron/tracker-mirror-jira.e2e.ts`.

## Asana (J3)

`src/services/trackerMirror/asanaConnector.ts`, Asana REST API 1.0 through the relay with a
personal access token (bearer). A link names the Asana project by gid (Settings also accepts a
pasted project link, classic `/0/<project>/…` or current `/1/<workspace>/project/<project>/…`, and
fills the address `https://app.asana.com` when it is left empty). Fields:

| Poutine | Asana |
|---|---|
| title | `name` |
| status | `completed` → done; otherwise the task's section in the linked project, through the link's `statusMap` (section name → status, case-insensitive) or common names: To do / Backlog / Untitled section → new, Done / Complete → done, anything else → open. Writing a status completes or reopens the task and moves it to the first section that maps to that status when its section does not already (no such section: it stays, and the task settles on what Asana shows). |
| assignees | `assignee` — one person, by email (`maxPersonAssignees: 1`); teams — see below |
| due date | `due_on` |
| archived | the archive tag (`options.archiveTag`, default "Archived") |
| (description) | `notes` — mapped by the connector; Poutine tasks do not carry it yet |
| (labels) | tags other than the archive tag — mapped by the connector; not merged yet |
| urgent | not mirrored (Asana has no priority field; stays Poutine-only) |

- **Teams.** An Asana task has no team assignee, so a team assignment lives in an enum or
  multi-enum custom field of the project, named by `options.teamField` (default "Team"), whose
  option names are Asana team names. Options resolve to the workspace's teams by name (their gid
  is the external team id; a personal workspace with no teams keeps the option gid), and J1's
  team port maps them to Poutine teams by name. Without such a field the project mirrors people
  only; a Poutine team assignment stays Poutine-only.
- **Archive = complete + tag, never delete.** Archiving adds the tag first (a run stopped in
  between still reads as archived), then completes the task. While archived, the status is left
  out of the listing, so completing on archive never reads back as "done" in Poutine. Unarchive
  removes the tag. A task deleted in Asana (trash) disappears from full listings → the Poutine
  task is archived.
- **Create marker.** `external = { gid: "poutine:<task id>", data: "<task id>" }`. Asana documents
  `external` as OAuth-only; if it refuses the field for a personal access token (400 naming
  `external`), the connector creates without it for the rest of the run. Imported tasks still have
  deterministic ids; only a Poutine-created task whose run stopped before its record was saved could
  then be created twice.
- **Listing.** `GET /api/1.0/tasks?project=…` with `opt_fields`, `limit=100` and Asana's opaque
  `offset` (`next_page.offset` is the cursor), completed tasks included; incremental runs add
  `modified_since`. Section, custom-field and team lookups are cached per run; workspace tags are
  listed once when an archive or label write needs them. Tags change only through
  `addTag`/`removeTag`; sections only through the section's `addTask`.
- **Errors.** 429 + Retry-After and 5xx retries come from the shared HTTP client; an assignee
  email Asana does not know answers 400 and is reported as an item problem (the run continues).
- **Tests** — never a real Asana: `asanaConnector.test.ts` (connector against the mock Asana
  server), `asanaConnector.fixtures.test.ts` (replays `fixtures/asana-recorded.json` request by
  request — Asana-shaped exchanges written from the API reference, not captured from a live
  account — and checks the mock answers the same task shape), `asanaMirror.test.ts` (engine +
  connector + mock end to end) and `tests/electron/tracker-mirror-asana.e2e.ts` (link from
  Settings, both ways, quiet "Sync now").

## GitLab

`createGitLabConnector` (`gitlabConnector.ts`), loaded on demand: GitLab REST API v4
(`/api/v4`) of a self-managed GitLab (CE or EE, **15.0 or later** — the connector uses only
APIs stable across 15–19: issues with `add_labels` / `remove_labels` / `state_event` /
`assignee_ids`, `updated_after`, `members/all`, `/version`, `/user`, `/users/:id`) or
gitlab.com. Written for this setup: a self-hosted **GitLab Enterprise** where the user is
**not an admin**.

**Linking.** Settings → Tracker mirror → Add link → GitLab: the address (`https://<host>`, or
the full path when GitLab is not at the root of the host; a pasted project link fills it), the
project (`group/sub/project`, its numeric id, or the project link), an optional issue filter
(`labels=a,b; milestone=<title>; search=<text>`), and a **personal access token with the `api`
scope** (stored per device in the secret store). `describeProject` reads `GET /version` (the
server version and edition, stored as `options.serverVersion` / `options.edition`; older than 15.0
is refused), `GET /projects/:id-or-path` (the link stores the **numeric project id** as
`external.projectKey`, so a renamed or moved project keeps mirroring; the path is display only,
`options.projectPath`; a Guest role is refused — the mirror needs at least Reporter) and
`GET /user` (the token works). It also asks GitLab's GraphQL work items, best effort, whether an
issue can hold several assignees (Premium/Ultimate) and stores `options.multipleAssignees`.

| Poutine | GitLab |
|---|---|
| title | `title` |
| description (not merged — Poutine tasks have none yet) | `description` (Markdown, carried as is; the marker comment is stripped on read and kept on write) |
| status | closed → done. An open issue's status comes from labels through the link's `statusMap` (label → new/open/done, case-insensitive; the most advanced wins; the key `opened` names the status of an open issue with no status label, default new). No status map = `status::in-progress` → open. Writing new/open reopens if closed, adds that status's first label and removes the other status labels; done closes. A status no label stands for (e.g. "open" with a map that only names `opened=new`) is reported per item. GitLab's paid-tier work-item status is not used. |
| assignees | `assignee_ids` — people only (see People). One assignee unless `options.multipleAssignees` (Premium/Ultimate; "Multiple assignees" under Mapping): a one-assignee link mirrors the issue's first assignee and keeps any others GitLab holds; GitLab CE / Free silently keeps only the first of several — a multiple-assignee link reports that per item. |
| due date | `due_date` (`null` clears) |
| urgent | the label `options.urgentLabel` (default `priority::high`; "Urgent label" under Mapping) |
| labels | `labels` minus the managed ones (status labels, the urgent label, `poutine-archived`, `poutine-skipped`) — mapped, not merged yet |
| archived | label `poutine-archived` + closed, in one request; unarchive removes the label and reopens. Never a delete; while archived, the status is not read (closing on archive never reads back as done). An issue deleted in GitLab disappears from full listings → the task is archived. |
| teams | not mirrored (`capabilities.teams: false`): GitLab groups are not issue assignees, so there is no clean mapping; a Poutine team assignment stays Poutine-only |

**People: the GitLab user id, not the email.** For a non-admin, GitLab hides other users'
private emails: member and assignee lists carry `id`, `username` and `name` only; `GET /users/:id`
shows `public_email` only if the user set one; `GET /users?search=<email>` matches only an exact
**public** email; (EE shows enterprise users' emails only to group owners). So:

1. The token's own user: `GET /user` shows it its own `email`, and the connector attaches it to
   that user's assignee refs → the Poutine person with that email.
2. A user with a public email: the connector reads `public_email` (`GET /users/:id`, cached per
   run) → matched by email like any tracker (an unknown address becomes an email-keyed person).
3. Everyone else: **mapped by hand once**, in Settings → Tracker mirror → **People** (any
   member's device with a token): the project's members (`GET /projects/:id/members/all` — name and @username, marked
   "you" for the token's user) next to the Poutine person each is mapped to; the user picks a
   person with the shared person picker, and the GitLab user id is stored on that person as a
   tracker account (`[external] trackerAccounts = ["gitlab-<host>:<user id>"]`, the same J2
   mechanism and read-model table `person_tracker_accounts`; `setTrackerPersonMapping` moves the
   key off any other holder; unmap removes it). Names are never matched automatically (KIND-3:
   the name search happens only while the user chooses; the stored value is the id), and
   `@username` is mutable, so it is display only.

Matched ids are remembered on the person (an account seen next to an email). An assignee GitLab
lists with no visible email that no person holds is **unmapped**: the engine keeps it as a
tracker-only `unmapped:<id>` token (`capabilities.unknownAccounts: 'mapping'`) — it is never made
a person, never dropped from the issue, and carried on the Poutine side so polling never churns —
and the item reports it once ("GitLab user Cy Diaz (@cy) is not mapped…"). Once it is mapped, the
next full sync adds the person to the task without writing to GitLab. In the push direction a
Poutine person goes by their stored GitLab id, else by email (the token user's, or an exact
public email); nobody → the issue's assignees are left as they are (on a multiple-assignee link
too, when only some of the people match: writing the matched ones alone would unassign someone),
the other fields are saved and the item reports it ("GitLab has no user for … that this token can
see"), and the next run tries again from the same merge base. A create assigns the people it
matches. A person with neither an email nor a stored GitLab id is not mirrored at all ("People and
teams" above), so replacing the mirrored person with one reads as an unassign. Unmapping a user drops them from
the mirrored tasks on the next full sync (the GitLab user no longer stands for that person).

**Create marker.** GitLab issues have no hidden per-issue properties, so the Poutine task id goes
in a hidden HTML comment at the end of the description, `<!-- poutine:<task id> -->` (invisible
in rendered Markdown, carried through edits). A restarted run adopts an issue carrying it instead
of creating it twice; imported issues have deterministic task ids as for every tracker. A label
was considered and rejected: labels are visible and shared by the whole project and carry no id.
Deleting the comment in GitLab only matters before the pair's record is saved.

**Listing.** `GET /projects/:id/issues?scope=all&state=all&per_page=100&page=N` (closed issues
included), offset pages with `x-next-page` as the cursor; full listings in creation order
(`order_by=created_at&sort=asc`, stable while issues change), incremental ones
`updated_after=<cursor>&order_by=updated_at` (GitLab's own stamps, "on or after" — re-listed
items reconcile without writes). The link's filter adds `labels` (all of them), `milestone` and
`search`; Poutine-created issues get the filter labels so they stay in scope. An item's id is
`<project id>:<iid>` (iids are per project; every issue call needs both); its key is `#<iid>`.

**Errors.** 401 / 403 become readable `auth` errors that stop the run: token expired, token
revoked, token without the `api` scope, a refused token (mistyped, expired, revoked — or
personal access tokens disabled by the administrator), a role that cannot edit issues. 429 +
`Retry-After` and 5xx retries come from the shared HTTP client (a long 429 stops the run with
how long to wait). Unreachable host and untrusted certificate: the relay's `network` / `tls`
codes (see Storage → Credentials).

**Tests.**
- `gitlabConnector.test.ts` — the connector against the mock GitLab (`mockGitLabServer.ts`: a
  non-admin's view of REST v4 — private emails hidden, public emails via `/users/:id`, exact
  public-email search, `members/all`, label writes, `state_event`, CE's silent one-assignee
  truncation or Premium's several, token states expired/revoked/scope/PATs-disabled, 429, paging
  headers, the GraphQL multiple-assignees probe); `gitlabMirror.test.ts` — the engine end to end
  over the mock (both ways then quiet, self/public-email matching, the unmapped user reported and
  kept, mapping adds the person, pushes by stored id, unknown person reported, adoption by
  marker, archive, delete, 429); `src/app/trackerMirrorPeopleMapping.test.ts`;
  `tests/electron/tracker-mirror-gitlab.e2e.ts` (link from Settings through the relay, both ways,
  People mapping with the person picker, push by GitLab id, quiet "Sync now").
- **Live gate** — `npm run tracker:gitlab:live` (`scripts/gitlab-live-test.mjs`; opt-in, not in
  `npm test`; also `npm run native:nightly -- --with tracker-gitlab-live`): starts the pinned
  `gitlab/gitlab-ce:19.4.1-ce.0` image (by digest; never pulled — it must be present) in a
  throwaway container (`--rm`, no volumes, a random `127.0.0.1` port, low-memory Omnibus settings,
  a random root password through the environment), waits for it (~2–10 min), provisions with
  `gitlab-rails runner` only — three non-admin users (the token user with a private email, one
  with a public email, one without), a private project with them as members, and api / read_api /
  expired / revoked personal access tokens for the **non-admin** token user — then runs
  `gitlabLive.live.test.ts` through the real tracker relay as that user (describe, members,
  create/update/close/reopen, labels, due dates, urgent, one assignee on CE, people by self /
  public email / hidden, incremental listing with paging, archive/unarchive, token errors, the
  engine both ways + quiet + mapping + adoption), turns on GitLab's authenticated-API throttle
  and runs `gitlabLiveRateLimit.live.test.ts` (a real 429 + Retry-After), and removes the
  container, also on failure or Ctrl-C. Credentials live only in the container and the
  processes' memory and environment — never printed, never written to the repo. The container is
  a test fixture only: nothing in the app installs or ships GitLab.

## Mock tracker

`npm run mock-tracker -- --port 4010 --seed 3` starts the mock server (project `MOCK`, token
`mock-token`). The Settings UI offers "Mock tracker" in development builds, in a build made
with `VITE_POUTINE_MOCK_TRACKER=1`, or after the device-local opt-in
`localStorage['poutine.trackerMirror.mockTracker'] = '1'` (used by
`tests/electron/tracker-mirror.e2e.ts`, which links the seeded vault's garden project to the
mock server from Settings and checks both directions and a no-write "Sync now"). Items can
carry a team assignee (`{ kind: 'team', id, name }`) alongside people — a group referenced by
id or name becomes known the same way an unknown email becomes a user — and the connector
declares `capabilities.teams: true`, so team mapping tests run against it like everything else.

The same server also speaks Jira under `/rest/api/` (`mockJira.ts`, controlled through
`server.jira`), one flavour per server: `cloud` (Basic `email:token`, REST v3, ADF, users by
accountId with emails hidden unless `emailVisible`, `search/jql` + `nextPageToken`, an Atlassian
Teams field) or `datacenter` (bearer PAT, REST v2 only, wiki markup, users by name, `search` +
`startAt`, a group-picker field). Status changes only through a restrictive workflow (To Do →
In Progress → In Review/Done, Done → Reopen). `npm run mock-tracker -- --flavor jira-cloud` (or
`jira-datacenter`) serves it: link it as "Jira", address `http://127.0.0.1:<port>`, project MOCK;
Cloud signs in with account email `mock@example.com` + the token, Data Center with the token.

`npm run mock-tracker -- --flavor asana --port 4010 --seed 3` starts the **Asana flavour**
(`src/test/mockTracker/mockAsanaServer.ts`; token `mock-token`, the project gid is printed): a
subset of Asana REST 1.0 under `/api/1.0` — `{ data }` envelopes and `{ errors }` bodies, PAT auth,
project, sections and custom-field settings (a "Team" enum field), workspace teams and tags,
tasks with `completed`, `due_on`, assignee by gid or email (unknown email → 400), tags via
`addTag`/`removeTag` (not writable through PUT), `external` markers (unique; can be refused like
an OAuth-only field), limit/offset paging with `next_page`, `modified_since`, deletes by Asana
users, and 429 + Retry-After / 5xx switches. Link it in Settings as "Asana" with the mock's
address; Asana needs no mock opt-in.

`npm run mock-tracker -- --flavor gitlab --port 4010 --seed 3` starts the **GitLab flavour**
(`src/test/mockTracker/mockGitLabServer.ts`; token `mock-token`, project `mock-group/mock-project`
= id 42; the first seeded issue is assigned to a user who hides their email, for the People
mapping). Link it in Settings as "GitLab" with the mock's address; no mock opt-in either.

## Not done yet

- A create whose answer was lost is found again only by its marker: an Asana token that can't
  set `external` leaves none, so such a create can be made twice; and the lookup starts a day
  before the attempt, so a device clock more than a day ahead of the tracker misses it.
- Items outside a link's filter that the mirror keeps by record are read one by one on each full
  listing (no batch read yet); an issue moved to another tracker project keeps mirroring by id.
- A tracker under a path (`https://host/jira`) is keyed by host and path. A credential or a
  person-account key that is only the host does not match: save the credential again, and people
  the tracker shows without an email are mapped again.
- Only a window's primary vault runs the mirror (see "A run").

- Mobile: the relay is Electron-only, so only Macs mirror a link; iOS (Keychain + a native
  relay) is future work.
- Team mapping is name-only: a tracker team renamed differently from its Poutine counterpart
  (or vice versa) stops matching. Jira Data Center's group mapping (`options.teamGroups`) maps a
  group to a Poutine team *name*; connectors don't yet offer a "list teams" capability to match
  by tracker-side id.
- Jira descriptions convert both ways but are not mirrored: Poutine tasks have no description
  field yet.
- The status map (any tracker) is typed as text under "Mapping"; there is no picker listing the
  project's statuses or sections.
- Asana: `archiveTag` and `teamField` have no Settings UI yet (defaults apply); `urgent` is not
  mirrored; full listings import every completed task of the project; the connector's behaviour
  against a real Asana account (notably `external` with a personal access token) is unverified by
  design — tests only use the mock and recorded exchanges.
- GitLab: the multiple-assignees probe needs at least one issue (an empty project stays one
  assignee until "Multiple assignees" is turned on under Mapping); a Poutine-created issue a
  milestone or search filter leaves out keeps mirroring by its record but is read by id on every
  full listing (prefer a labels filter, whose labels new issues get); public emails are read per run
  (`GET /users/:id`, which GitLab rate-limits for large projects); iOS cannot run GitLab links
  (relay is Electron-only, as for every tracker).
- Un-archiving doesn't propagate: when one side is archived and the other isn't,
  `decideMirrorField` always resolves `archived` toward archived (J1's merge keeps archived), so
  an item un-archived on one side is archived again on the next poll.
