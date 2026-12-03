# Speed of the everyday journeys

**PERF-1.** Starting the app, opening a note, typing, saving and searching are timed in the real built app on a large vault, and each system has limits that a change must stay within.

## Measure

Close other heavy programs first: another build or test run changes every number.

```
npm run test:journeys
```

It builds the app, seeds a temporary 10,000-object vault (`scripts/lib/largeVault.mjs`), drives it, prints a table and writes `test-results/journeys-<system>.json`. It fails when a journey is over its limit in `config/journey-budgets.json`, or when the system has no limits yet. `POUTINE_JOURNEY_RECORD=1` records without judging. `POUTINE_JOURNEY_SAMPLES` (default 12) and `POUTINE_JOURNEY_OBJECTS` change the run; limits apply to 10,000 objects only. It never touches a real vault or profile.

It is the `journeys` suite of `config/test-platforms.json`: it runs on all three systems and is not part of the landing check (`"landing": false`), because a busy computer would fail it for no fault of the change. Run it before landing a change to the editor, saving, search, lists or startup, and say the numbers.

## What each number means

Every time but the start is taken inside the page, from the key press or click Chromium stamped to the first frame painted with the result (`tests/journeys/journeyMeter.ts`), so the test tool's own delay is in none of them. "Slow" is the 95th percentile; with 12 samples that is the slowest one.

| Journey | From | To |
| --- | --- | --- |
| start the app | the launch (timed by the test; the index already built) | the workspace ready |
| show the notes list | the click on Notes | rows on screen |
| search the notes list | the last key of a note's number | the new results on screen |
| open the first note after start / open a note | the click on a row | the note's text in the editor |
| type a character | the key press | the next paint |
| save work, without the waits | the last key, less 2.3 s of deliberate waiting | the note's file holds the text |
| last key to saved on disk | the last key | the note's file holds the text |
| longest freeze while typing / around a save | | the longest stretch of 50 ms or more in which the window could not answer; 0 when none |
| open the command palette | the shortcut | the palette on screen |

The two waits before a save are on purpose: the editor passes typing on after 300 ms of quiet (`src/domain/largeNoteBudget.ts`, longer for a note over 1 MB), and the autosave then waits 2 s (`src/app/uiText.tsx`). Shortening them would put typed text on disk sooner and write and commit more often. That is a design choice, so they are measured apart from the work.

## Targets and limits

A **target** is what a journey should take on any system (`targetsMs`). A **limit** is what fails a run on one system (`limitsMs`), set from that system's own recorded runs with room for ordinary variation, about 1.5 times the slow number. Lower a limit when a fix makes the journey faster. Raise one only with the reason in the commit.

## Linux baseline, 2026-11-29

WSL 2 Ubuntu on a Windows 11 PC, 12 processors, window drawn through WSLg, 10,000 objects. Milliseconds, typical / slow, the worst of three runs. A bare-metal Linux computer will differ.

| Journey | Before | After | Target (slow) |
| --- | --- | --- | --- |
| open the first note after start (one sample a run) | 576 | 231 | 150, missed |
| open a note (later ones) | 122 / 154 | 124 / 153 | 150, just over in the worst run |
| search the notes list | 71 / 82 | 67 / 86 | 150, met |
| type a character | 22 / 27 | 21 / 26 | 32, met |
| save work, without the waits | about 46 / 67 | 47 / 55 | 200, met |
| last key to saved on disk | about 2,346 / 2,367 | 2,347 / 2,355 | none |
| start the app | 1,709 / 1,845 | 1,899 / 2,002 | none |
| open the command palette | 48 / 55 | 48 / 59 | none |

"After" is commit `180a51d`: three runs, all within the Linux limits. Earlier runs of the same fix had later opens as slow as 173. The start is slower in "After" than in "Before", partly because of the editor preload below.

No typing or save sample froze the window for 50 ms or more.

**What was fixed.** The first note opened after a start waited for the editor's code, which loaded only once a note panel was on screen. It now loads with the other everyday panels while the app is idle (`src/main.tsx`).

**What it costs.** At commit `f60689f`, four runs with the preload and four without, taken in turn on the same idle computer:

| Median | With preload | Without |
| --- | --- | --- |
| start the app (12 starts each) | 1,910 | 1,805 |
| open the first note after start (4 each) | 231 | 590 |

The start is about 100 ms slower and the first note about 360 ms faster. The preload is kept.

**What is left of the first open.** A processor profile found no one cause: the time is the editor's first-time setup spread over its own code, layout and style work. Later opens do not pay it.

**Not measured:** macOS has no numbers and no limits. Startup on the first open of a vault, which builds the index, is in `npm run test:perf` instead.

## Windows, 2026-11-29

Windows 11 PC with the repository and the vault on a spinning hard disk, commit `180a51d`, **1,000 objects**, one recorded run. Milliseconds, typical / slow where there are both. **Windows has no limits yet:** limits apply to 10,000 objects, and a run that size did not finish its first open on this disk. These numbers cannot be compared with the Linux ones.

| Journey | Time |
| --- | --- |
| open the first note after start | 202 |
| open a note (later ones) | 90 / 118 |
| show the notes list | 112 |
| search the notes list | 28 / 40 |
| type a character | 17 / 23 |
| save work, without the waits | 196 / 211 |
| last key to saved on disk | 2,496 / 2,511 |
| start the app | 4,230 / 4,351 |
| open the command palette | 30 / 48 |

No typing or save sample froze the window for 50 ms or more.

**The first open of a vault is slow on a hard disk.** The workspace is not ready until the first commit has added every file. With 1,000 objects the first open took 164 s and with 3,000 it took 455 s; opening 1,000 again took under 5 s. `git add` of 1,000 files took 43 to 75 s on this disk and about 4 s on an SSD, with the app's Git settings or without. On a 10,000-object vault the first `git add` ran past the command's 5-minute limit and the app showed an error before a retry succeeded; the limit now grows with the number of files (`gitPathspecCall`). The wait itself is unchanged.

To set Windows limits, record runs with 10,000 objects on an SSD.

## Known gaps (PERF-1)

- The first open of a vault waits for its first commit.
- Only the notes list's search is timed, not the Search panel or search by meaning.
- Tasks, projects and the other kinds are not opened or edited.
- Nothing runs the journeys on a schedule.
