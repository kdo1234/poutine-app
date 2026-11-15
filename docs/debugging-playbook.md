# Debugging Playbook

How to find bugs, diagnose root cause, and verify fixes in this repo with the
least wasted effort.

## The one rule that matters most

**Get evidence before changing code.** Do not rebuild, reinstall, restart the
app, or edit a file until you can point at the specific line/commit/state that
is wrong. Every evidence-free "try a fix and see" cycle on a device costs ~2
minutes and real tokens. A `git diff` or a one-line probe costs seconds.

If you've made two changes without new evidence in between, stop and gather
evidence.

---

## Step 1 — Classify the bug first

The classification decides the tool. Ask the user (or infer) which this is:

| Symptom | Class | First move |
| --- | --- | --- |
| "Used to work", "worked yesterday/last week", "you broke it" | **Regression** | `git diff <known-good> HEAD` — do NOT re-derive the system |
| Never worked / new feature | **Greenfield** | Read the code path end to end |
| Works sometimes | **Flaky / environmental** | Suspect the test environment before the code |

Getting this wrong is the single biggest time sink. A regression is a *diff*
problem, not a *system* problem — don't go spelunking the architecture when the
answer is "what changed since it worked."

---

## Step 2 — Regressions: bisect by diff (the fastest tool in this repo)

When the user gives a known-good reference (a date, a commit, "last Wednesday"),
that is gold. Convert it to a commit and diff.

```bash
# Find the last commit on/before the known-good day
git log -1 --before="2026-06-04 00:00" --pretty='%h %ad %s' --date=format:'%a %m-%d %H:%M'

# Which files in the suspected feature changed since then
git log --since="2026-06-04" --date=format:'%a %m-%d %H:%M' --pretty='%h %ad %s' -- <file> <file>

# Find the exact commit that added or removed a symbol
git log -S openPageEditorViaWebKit --oneline -- <file>

# See what a known-good version actually did
git show <good-commit>:src/path/file.ts | sed -n '1,120p'
git diff <good-commit> HEAD -- src/path/file.ts
```

Heuristic: the feature's own files often did not change. Look at what changed
*around* it (bridge wiring, a shared coordinator, a refactor of a parent).

---

## Step 3 — Build the cheapest observability channel for the layer

Pick the channel that actually reaches the failing layer. Don't guess at a
mechanism you can't see.

### Renderer / React (the fast path)
Most "UI does X wrong" bugs are renderer bugs and reproduce in the **Electron
dev app** — far faster to drive and inspect than a device.
- Reproduce in Electron, use DevTools (Elements/Console/React).
- For "input loses focus / component resets" suspicions, add a temporary
  mount/unmount log and watch it:
  ```ts
  useEffect(() => { console.log('MOUNT', id); return () => console.log('UNMOUNT', id) }, [])
  ```
  If you see UNMOUNT→MOUNT, it's a **remount** (almost always a changing React
  `key` or a changing ancestor `key`). If you don't, it's a blur/value issue.
- Remount-by-key is a recurring cause here. Watch for keys built from volatile
  data (`key={panel.id}` where the id changes, or
  `key={items.map(i => i.id).join(':')}` which remounts a whole group when any
  child id changes). Keys must be stable identities, not data hashes.

### Capacitor JS↔native bridge (iOS)
- The JS side is observable; lean on it. A temporary on-screen status string or
  a `globalThis.__log` array read back via a probe is enough to localize a hang
  to a specific `await`.
- Compare paths: call the plugin **directly** (`Capacitor.Plugins.X.method()`)
  vs through the app's wrapper. If direct works and the wrapper hangs, the bug is
  in the wrapper (this is how the `openPage` hang was localized to
  `paperEditorPlugin()`'s dynamic import).
- The native plugin can push to JS without the bridge round-trip via
  `window` CustomEvents (`dispatchPaperEditorEvent`) and
  `window.webkit.messageHandlers.*` — fire-and-forget paths that can't hang.

### What does NOT work on this iPad setup (don't waste time)
- **`NSLog` is invisible** through `idevicesyslog` on iPadOS 26 — native logs do
  not surface. Don't add `NSLog` and expect to read it (raw `NSLog` also fails
  `npm run native-logging:check-final`; see `docs/logging-architecture.md`).
- **Remote WebView debugging is unavailable**: `ios-webkit-debug-proxy` (1.9.x)
  fails against iPadOS 26's RemoteXPC tunnel; Safari Web Inspector requires UI
  clicks that the computer-use browser tier blocks.
- `idevicescreenshot` needs a Developer disk image that isn't mounted → use
  **QuickTime → New Movie Recording → select the iPad** to see the device screen.

---

## Step 4 — Isolate before you fix

Narrow the failure to one layer with a *test*, not a guess:
- Bisect the call chain: stub/short-circuit one stage (e.g. make a native method
  resolve immediately without presenting) to prove whether the hang is in
  dispatch vs. the work after it.
- A/B the inputs: drop one argument, swap one collaborator, and see if the
  symptom moves.
- Confirm the layer with a single decisive observation before writing the fix.

---

## Step 5 — Test the fix in a known-clean environment

Most "the fix didn't work" moments here were environmental, not code:

- **Live-reload (`POUTINE_CAP_LIVE=1`) caveats:**
  - JS hot-reloads, but **non-component modules and orchestrators created once in
    the app composition do NOT reliably Fast-Refresh** — relaunch the app to load
    them.
  - The native binary never hot-reloads. Swift changes require a rebuild +
    reinstall.
  - Confirm the dev server actually serves your change:
    `curl -s http://<lan-ip>:<port>/src/path/file.ts | grep <marker>` (HTTP 200 +
    your marker = the transform is clean and current).
- **One clean process.** `devicectl install` + `launch` can leave a *stale
  duplicate* process running the old binary. Always: terminate all, then launch
  one, then verify exactly one:
  ```bash
  for pid in $(xcrun devicectl device info processes --device <id> 2>/dev/null \
      | grep -E "App\.app/App" | grep -v "appex|PlugIns" | awk '{print $1}'); do
    xcrun devicectl device process terminate --device <id> --pid "$pid"; done
  xcrun devicectl device process launch --device <id> app.poutine.mobile
  # then re-list and confirm a single process
  ```
- **Verify running == built.** Check the built binary timestamp is newer than
  your edit and that the build actually succeeded — a failed bundle/`tsc` step
  can leave the *previous* `.app` installed so your change never ships. (This
  silently defeated several "fixes" before it was noticed.)
- **Don't trust `grep -E "^error:"` as a build-success check** — assert on
  `BUILD SUCCEEDED` / the process exit code, not on a grep of stdout.

---

## Step 6 — Confirm with the real symptom, then clean up

- Reproduce the *exact* user symptom on the fixed build (one tap, one clean
  observation). For things you can't drive yourself (a physical iPad touch),
  ask the user one precise question with the candidate outcomes spelled out.
- Rip out all diagnostic scaffolding (probes, `__log`, temporary timeouts,
  `NSLog`, version markers) so the commit holds only the real fix. Revert
  scaffolding by hand or from your own diff; do not discard files you have not
  identified as yours.
- Stage all intended changes and commit them (AGENTS.md: add and commit every
  changed file before finishing). Review `git status --short --branch` first:
  this repo often has concurrent agents in the same tree, so if it shows files
  you did not change, stage your own paths explicitly instead of `git add -A`.

---

## Anti-patterns this playbook exists to prevent

- Editing/rebuilding before you can name the broken line. (Evidence-free fix loops.)
- Re-deriving the architecture for a regression instead of diffing the
  known-good commit.
- Adding `NSLog` on iPadOS 26 and waiting for output that never appears.
- Debugging a renderer bug on the device when Electron + DevTools is faster.
- Declaring "fixed" after one success without a clean-environment re-test.
- Trusting a hot-reload for an orchestrator/native change that actually needed a
  relaunch/rebuild.
