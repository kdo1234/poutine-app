# GitLab multi-user test plan (Remote Sync + tracker mirror, Mac only)

A plan for one long test on this Mac: three people, seven vaults, each vault backed by its own
GitLab project, which holds both the vault's git history and its issues. Every person works in
their own copy of every vault they can reach and pushes their own changes to GitLab with their
own GitLab account. The test answers one question: does Poutine hold up for what real users do
with shared vaults, and does access stay where it belongs? Issues must land in the right
project, commits must merge without lost work, and nobody may see a vault they are not in.

Mac only: no iPad, no iPhone, no simulators.

Status: the design is built. This long test is not built yet. It tests the design in
[shared-vaults-design.md](shared-vaults-design.md): git server access is the trust, one shared
`main` on the remote, each person pushes their own commits and issue changes with their own
token, and a member opens a shared vault from its address with no pairing.

## The setup

### People

| Person | GitLab user | Email | Poutine app |
|---|---|---|---|
| Ana | `ana` | private | temp profile A, DevTools port 9341 |
| Ben | `ben` | public | temp profile B, DevTools port 9342 |
| Cai | `cai` | private | temp profile C, DevTools port 9343 |
| Ana's second Mac | `ana` | private | temp profile A2, DevTools port 9344 |

Ana's second Mac is paired with her first over the local network (the only pairing in the
test) and has `team` and `ana-solo`. Both of Ana's Macs push to GitLab with Ana's token, so the
test checks that LAN sync and the git remote agree.

Three separate GitLab users in the container, none of them an admin (like a company GitLab),
each with their own personal access token (`api` + `write_repository`). The email mix covers
all three ways the connector matches people: the token's own user, a public email, and a hidden
email that has to be mapped by hand.

### Vaults and projects

| Vault | Who is in it | GitLab project (private) | Created by |
|---|---|---|---|
| `team` | Ana, Ben, Cai | `poutine-test/team` | Ana |
| `ana-ben` | Ana, Ben | `poutine-test/ana-ben` | Ben |
| `ben-cai` | Ben, Cai | `poutine-test/ben-cai` | Cai |
| `ana-cai` | Ana, Cai | `poutine-test/ana-cai` | Ana |
| `ana-solo` | Ana | `poutine-test/ana-solo` | Ana |
| `ben-solo` | Ben | `poutine-test/ben-solo` | Ben |
| `cai-solo` | Cai | `poutine-test/cai-solo` | Cai |

Each person has four vaults. Who is in a vault is decided by the GitLab project's members
(Developer) alone. Creators are spread out, so a bug that
only shows up for "not the creator" has to show.

Each GitLab project carries two things:

- the vault's history: one shared `main`, protected on GitLab (Developers push, force push
  off), which every member's app pushes to and fetches from;
- the vault's issues: every member links the vault's "Work" project to the GitLab project's
  issues with their own token (docs/tracker-mirror.md).

## Environment

### GitLab container

- Colima + the pinned `gitlab/gitlab-ce:19.4.1-ce.0` image already used by
  `npm run tracker:gitlab:live`. Colima is not running right now. Start it with `colima start`
  and give it at least 6 GB of memory. The script never pulls the image, so check it is present
  first.
- The live gate's container is throwaway (`--rm`, stopped when its tests end). This test runs for
  hours and is resumed across sittings, so it needs a long-lived variant: a new
  environment script (env.mjs, planned) with `up`, `status` and `down`. It reuses
  `omnibusConfig`, `railsRunner` and the boot wait from `gitlab-live-test.mjs`. It adds a named
  container and a volume so a restart keeps the data, still published only on `127.0.0.1`.
- Provisioning runs as Ruby through `gitlab-rails runner`: the group `poutine-test`, the three
  users, the seven private projects with the memberships above, and the tokens. It is idempotent,
  so `up` can run again.
- Credentials are written to a folder beside the repo only
  (`poutine-gitlab-multiuser/credentials.json`, mode 0600, beside the repo and never in it)
  and are never printed. `down` deletes the container, the volume and that file.
- Remote Sync accepts the plain `http://127.0.0.1:<port>/poutine-test/<vault>.git` address. The
  privacy check asks GitLab's `GET /api/v4/projects/:path` like any other server, and only
  `private` passes.

### Three people (four Macs) on one Mac

- Each person is one `npm run dev:temp -- --profile <run>/profiles/<person> --port 934x` app.
  A temp profile keeps its own device keys as files in its userData
  (`electron/lanSyncHelperPath.ts` → `POUTINE_HELPER_TEST_TRUST_DIR`) and uses Chromium's mock
  keychain. So the four apps are four separate devices, and the Keychain, the real profile and
  the developer's own `npm run dev` app are never touched.
- Local-network sync is on only between Ana's two Macs. The three people's apps never pair,
  so every change between people has to travel through GitLab, as it would between people at
  different sites.
- Each app opens its person's vaults (four each, two on Ana's second Mac). With the design's
  step 4 the mirror runs for every open vault, so one window per app is enough. Before that,
  the mirror only runs for a window's primary vault, so it takes one window per vault (14). Launch them through `scripts/heavy-run.sh --window-heavy`, which checks the
  IOSurface count, on the secondary display.
- Record every PID (apps, helpers, container). Stop them by exact PID only.

### Driving it

- Each step is a `scripts/cdp-run.mjs` steps file against the person's DevTools port. They
  click through the real UI (Playwright over CDP) rather than writing vault files, so that what
  is tested is what a user does.
- Edits a person makes on the GitLab website go through the REST API with that person's token.
  The web UI is used only for spot checks.
- A checker script (check.mjs, planned) runs after every round and writes a
  JSON report. Its checks are listed under "What is checked after every round".

## Phases

### Phase 1 — set up

1. `env.mjs up`: container, users, projects, tokens.
2. The creator of each vault creates it, sets who they are in it, adds the other members to the
   GitLab project, connects Remote Sync to the vault's GitLab project with their own token, and links
   the vault's "Work" project to the same project's issues with their own token. The first push
   stamps the vault marker.
3. Every other member opens the vault from its GitLab address with their own token ("Open
   shared vault"), then links its issues with their own token.
4. Ana pairs her second Mac with her first over LAN. It gets `team` and `ana-solo` that way,
   then connects both to GitLab with Ana's token.
5. Whoever links first maps the hidden-email GitLab users to people under People. The mapping
   is stored on the person in the vault, so it syncs to the others.

Check after setup: each project has one `main` and no other branches, every
member's copy of each vault is the same, and every member's tracker link names the same numeric
project id.

### Phase 2 — normal work, one person at a time (rounds 1–3)

Each round, each person does every item below in each of their vaults and pushes ("Sync now").
The others then sync, and the checker runs.

Notes:
- create a note, edit it, rename it, add a heading and a checklist
- paste and drag in an image
- link to a task and a person in the same vault
- delete a note made in an earlier round (the delete confirmation must mention remote history)

Tasks:
- create a task in the linked project, with an assignee (self, then another member), a due
  date and urgent on
- change its status new → open → done, then reopen it
- add a subtask, clone a task, archive a task, unarchive one
- create a task outside the linked project (it must not reach GitLab)

On GitLab (through the API, as that person):
- create an issue, edit its title, add and remove a status label, set a due date, assign another
  member, close it, reopen it
- delete an issue (the task must be archived in every copy, never deleted)

### Phase 3 — at the same time (rounds 4–6)

This is where real use hurts. Everyone works before anyone syncs, then they all push.

- **Same note, different lines**, by two or three people → all edits stay.
- **Same note, same words** → a conflict, the same result in every copy, and resolving it in
  one copy clears it everywhere.
- **Same task, different fields** (Ana the due date, Ben the title, Cai the status) → all three
  stay, in every copy and in GitLab, each written to GitLab by the person who made it.
- **Same task field, two people in Poutine** → one result in every copy and in GitLab, with no
  back-and-forth writes to the issue on later rounds.
- **Same task field, Poutine and GitLab**: Ben changes the title in Poutine while Cai changes
  it on GitLab → a conflict shown in Poutine, and nothing is overwritten silently.
- **Two people create a task while offline from each other** → two issues, each created once,
  never duplicated by the other person's app.
- **Delete vs edit**: Ana deletes a note that Ben edits.
- **Rename vs edit**, and **two people creating a note with the same title**.
- **Burst**: each person makes 50 quick edits across their four vaults, then all push within the
  same 30 seconds.

### Phase 4 — real life

- **Offline person**: quit Cai's app for a round while the others work, then start it again.
  Cai catches up in every vault, and Cai's own offline edits reach GitLab under Cai's name.
- **Someone always away**: Ana's app stays closed for a whole round. Ben and Cai's task edits and
  GitLab's changes still flow between them and GitLab.
- **Two transports at once**: Ana edits on both Macs while they are paired, then both push.
  One history on GitLab, nothing duplicated, no conflicts from the same change arriving twice.
- **Push race**: all four apps push `main` within the same second. Rejected pushes fetch, merge
  and retry. Nothing is lost.
- **Re-link**: Ben unlinks `ana-ben`'s issues and links them again. Issues are adopted, not
  duplicated.
- **Restart in the middle of a push** (kill the app by PID during "Sync now"), then start it
  again.
- **GitLab down**: `docker stop` for 10 minutes while people work. The apps show errors and
  back off, then recover on their own. No work is lost.

### Phase 5 — access (who can see and change what)

| Case | Expected |
|---|---|
| Cai opens `ana-ben` from its address with Cai's token | refused: GitLab answers 404 to Cai, nothing is fetched |
| Cai links `poutine-test/ana-ben`'s issues into one of Cai's vaults | refused (not a member) |
| Cai links `ana-cai`'s issues into `cai-solo` by mistake | refused, or at least warned: that GitLab project is already another vault's |
| Ben made Reporter on `team` | Ben's app shows `team` as read-only for Ben, fetches and merges but never pushes, and keeps Ben's local edits local, marked as such |
| Ben made Reporter while Ben has unpushed edits | GitLab refuses the push; Ben's app says why and switches to read-only without losing the edits |
| Ben removed from `ana-ben` (from the GitLab project) | Ben gets no later changes and can't push; Ben's earlier history stays on GitLab, as documented |
| Ben force-pushes an old `main` with plain `git push --force` | GitLab refuses it (main protected). With protection off, the others refuse the backwards `main` and report it |
| `team` project set to `internal` | the next push is refused |
| Expired, revoked and `read_api`-only tokens | readable errors in Remote Sync and the tracker; nothing pushed |
| A task in `ana-solo` | never in any other project's issues, and its id appears in no other vault |

### Phase 6 — soak (optional, overnight)

The Phase 2 actions are run randomly by all three people every few minutes for 8 hours, with
the checker every 15 minutes. This is where slow leaks show: growing logs, repeat writes to
GitLab, rising memory, and the IOSurface count.

## What is checked after every round

The checker reads only the vault folders, the GitLab API and the app logs. It never trusts the
UI's own status.

1. **Copies match**: for each vault, every member's copy has the same object files (hash of
   the tree minus `.poutine/` device-local state) once all have synced.
2. **History is right**: each project has one `main` and nothing else, it only ever moved
   forward (no force push), and its `settings/settings.yaml` has the vault's id. Ana's two Macs and
   GitLab agree on `main` once all have synced.
3. **Nothing leaks**: no object id, note title or task title from one vault shows up in
   another vault's files, its GitLab project's issues or its repository. In particular,
   nothing from the solo vaults shows up anywhere else.
4. **Tasks and issues match**: for each vault, every task in the linked project has exactly one
   issue in that vault's project and no other, with matching title, status, due date, urgent and
   assignees. Every issue has one task. No duplicate `<!-- poutine:<id> -->` markers.
5. **Right author**: each GitLab change (issue notes and events, and the pusher of each push to `main`)
   is by the person whose app made it, never by another member.
6. **Who is shown**: assignees resolve to the right person in every member's copy, including
   the hand-mapped hidden-email users.
7. **A quiet round is quiet**: a round with no edits makes no new commits, no GitLab writes
   (issue `updated_at` unchanged) and no new conflicts.
8. **Conflicts**: the conflict records (`<vault>/.poutine/sync/conflicts/`) are counted per
   vault, with device ids, fields and values, and compared with what the round meant to cause.
   Anything unexpected is a finding.
9. **Health**: `npm run invariants:check -- --vault <each copy>`, errors in each profile's app log
   and helper log, `window.__poutineInvariantViolations`, and memory per app.

## Building it

In one folder, `scripts/dev/gitlab-multiuser/`. Built: `env.mjs` and `check.mjs` (with tests);
the rest is planned.

| Piece | What | Size |
|---|---|---|
| env.mjs (built) | long-lived container, provisioning (3 users, 7 private projects, `main` protected), credentials in a folder beside the repo, `up`/`status`/`down` | small, reuses `gitlab-live-test.mjs` |
| profiles.mjs | start/stop the four apps by PID; LAN pairing only between Ana's two | small |
| steps/ | CDP steps per action: note, task, open a shared vault, Remote Sync connect, tracker link, People mapping | medium; reuses the selectors of `tests/electron/tracker-mirror-gitlab.e2e.ts` and `trackerMirrorSteps.ts` |
| gitlabActions.mjs | GitLab-side actions per person through REST | small |
| check.mjs (built) | copies match, one protected `main`, nothing leaks, one issue per task in the right project; JSON report per round | medium |
| run.mjs | runs the phases in order, resumable per round | small |

Order: the environment script and the checker first, then a first run of Phases 1–2 on
today's Poutine to see exactly where it fails. Then the design's build order, then the full run.
Findings go to `poutine-gitlab-multiuser/findings.md` as they appear, each with the round, the
vault, the evidence (conflict record, issue id, log line) and a proposed fix.

None of this goes in `npm test` or the commit gate. It is an opt-in run, like
`npm run tracker:gitlab:live`.

## Decisions to make

1. **Scripted or partly by hand?** Fully scripted CDP steps can be rerun after each fix, but
   take about two days to build. By hand with the checker script takes about half a day to set
   up, but every rerun is manual. Recommended: script Phases 1–3, and do Phases 4–5 by hand the
   first time.
2. **Keep the container** between sittings (named container + volume, as planned), or make it
   throwaway each time like the live gate.
