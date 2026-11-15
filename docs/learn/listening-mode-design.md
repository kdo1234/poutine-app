# Learn listening mode — design

Learn by ear with no screen: walking with headphones (iPhone, Apple Watch, AirPods), or lying in
bed with the Mac. The same experience on iPhone and Mac.

Status: built (see the "as built" sections). The committed manifest lists 5,114
units, 14.3 h of audio (457 MB at AAC-LC 64 kbps). What is left needs a real iPhone, AirPods
and Watch: headphone double/triple presses on iOS and macOS, and Watch → locked-iPhone latency
under 1 s.

## Decisions

| Topic | Decision |
|---|---|
| Voice | **Qwen3-TTS 1.7B Base** (Apache-2.0 weights), cloning a chosen narrator clip (a warm Australian teacher), **pre-rendered at build time on the Mac**. The audio ships inside the iOS and Mac apps, just as the Learn pack does: a content change already means a rebuild. No TTS model runs on any device. Apple's system voice is the fallback only for audio that's missing (a dev build with stale audio). |
| What is read | The Read tab's text, in the order the Read tab shows it (`conceptReadSections.ts`). Code (Run tab) and visualizations (See tab) have no audio. A concept with only those is skipped and marked "read later": at most the next five per walk (`readLaterLimit` in `buildWalk.ts`), never the whole course, since each is queued in Up next with a study file write. |
| Math | Deterministic LaTeX-to-words, **at build time only**. An optional per-equation spoken override in the pack source wins. No LLM. |
| Quiz | Read a card's front, pause, read its back, then **Got it / Missed it** (iPhone, Watch, Mac, headphones). The grade goes through the same review path as the on-screen flashcards: Got it = Good, Missed it = Again. |
| Didn't get it | Grades the concept's cards Again (which makes it a hard spot through the existing `hardSpots` logic) and adds it to **Up next**. |
| Add to queue | Adds the concept to **Up next**. |
| Walk playlist | Up next, then due review cards, then the next new concepts, sized to 15/30/45 min using the real audio durations from the manifest. Progress counts toward the learnday streak and goal. |
| Playback | Speed control with pitch preserved (AVPlayer `rate` with `.timeDomain` pitch on iOS; `playbackRate` + `preservesPitch` on the Mac). Auto-pause when an AirPod comes out or audio is interrupted, and resume where you left off. |
| Platforms | iPhone, Apple Watch (controls), headphones, and the Mac with the same interface. |

## Audio units and freshness

**The unit is one Read section of one concept**, plus **one card side** (front and back are
separate files).

- Today (`learnSpoken.generated.json`): 238 concepts × 9 sections (2,142 section units) plus 2,972
  card sides (1,486 cards) = 5,114 units, one file each.
- Section-sized units keep re-renders local: fixing a typo re-renders ~30 s of audio.
- Sentences live **inside** the section file as start-time offsets. "Repeat sentence" seeks to
  the offset, and nothing renders per sentence.
- Cards are separate because a walk plays due cards from many concepts.

**Three hashes, three stages** (`sourceHash` in `learn:spoken:build`; `renderHash` and `audioHash` in
`learn:audio:build`, `src/learn/listening/audioManifest.ts`):

```
pack fields (+ per-equation spoken overrides) + scriptRulesVersion
        ── sourceHash ──►  spoken text (math in words, markdown stripped, glossary
                           markup removed, sentences split)
spoken text + voice + engineVersion
        ── renderHash ──►  masters/<renderHash>.flac  (lossless master + timing; TTS)
spoken text + voice + engineVersion + encodeVersion
        ── audioHash  ──►  audio/<audioHash>.m4a  (encoded from the master; name = content)
```

**Generated, committed files:**
- `learnSpoken.generated.json`: per unit, `{ sourceHash, sentences[] }`. Runtime reads spoken text from here, so the math-to-words library never ships in the app (bundle budget) and every platform says exactly the same words.
- `learnAudio.manifest.json`: per unit, `{ audioHash, durationMs, sentenceOffsetsMs[] }`, plus voice and versions.

**Not committed:** the audio. Masters and app files live in one shared, content-addressed cache per
machine (`~/Library/Caches/Poutine/learn-audio/{masters,audio}/`), and each checkout's
`public/learn-audio/` (gitignored, like `public/pyodide`) holds clones of exactly the files its
manifest references.

**How the build stays incremental:**
1. Recompute `sourceHash` for each unit. Rebuild spoken text only where it changed.
2. Recompute `renderHash` and `audioHash`. Render only masters missing from the shared cache, and
   encode only app files missing from it, so nothing made on any branch or worktree is made again
   on this machine. A codec or bitrate change re-encodes from the masters without rendering.
3. Make `public/learn-audio/` hold exactly the referenced hashes (clone in, delete the rest). The
   cache itself is never pruned by "unreferenced on this branch", since other branches need those
   files; `--gc-cache` caps it by age and size instead.

Changing the voice or engine changes every `renderHash`, so everything re-renders (about 3 h with
Qwen3-TTS); changing only the encoding re-encodes (minutes).

**Checks:**
- `generated:check` (cheap, no TTS, runs in ci) fails if the spoken file doesn't match the pack, or if the manifest doesn't match the spoken file. Stale audio metadata can't be committed.
- Missing `.m4a` files are not a ci failure (ci never renders audio). `mobile:sync` and the Electron build warn and list them. Those units fall back to the system voice reading the same spoken text.

## Architecture

When the iPhone is locked its WebView is suspended, so on iOS **native code owns playback**.

```
 Build (Mac, dev): learn:pack:build ─► learn:audio:build
                   (spoken text + manifest committed, audio bundled)

 Runtime, TypeScript (both platforms)              Native / platform player
 ────────────────────────────────────              ────────────────────────
 buildWalk(due cards, up next, path, manifest) ─► ListeningProgram ─► iOS: ListeningPlayer plugin
   segments: { unitId, kind, title, file,              (JSON)              AVAudioSession .playback /
     sentenceOffsets, cardId? }                                            .spokenAudio, AVPlayer queue,
                                                                           remote commands, Now Playing,
 applyListeningEvents(log)  ◄──── event log ─────────────────────────────  route + interruption handling,
   (card grades, Up next adds,  { id, type, unitId, cardId?, at }          WatchConnectivity commands
    learnday, resume position)                                          Mac: renderer HTMLAudio +
                                                                           Media Session + powerSaveBlocker
```

**Event log:** events have unique ids and the reducer ignores ids it has seen, so a replay can't
double-grade a card. The iOS plugin persists the log natively and hands it over whenever the app
comes to the foreground.

**Mac in bed:** playback holds `powerSaveBlocker('prevent-app-suspension')` so the Mac doesn't
sleep mid-walk. The display may sleep. Closing the lid still sleeps the Mac, which is
expected.

### iOS player as built (slice D)

- **Where:** the pure core (program decoding, playback/quiz state machine, event log, Watch wire format) is the SwiftPM package `ios/PoutineListeningCore` (iOS, watchOS, macOS; `swift test`). The AVFoundation side is `ListeningPlayerRuntime` + `ListeningAudioDriver` in `ios/PoutinePlugins`, exposed as the Capacitor plugin `PoutineListeningPlayer` (contract `shared/contracts/native/plugins/PoutineListeningPlayer.json`, TS wrapper `src/learn/listening/listeningPlayerNative.ts`). The repo's plugin naming rule makes the jsName `PoutineListeningPlayer`; the wrapper exports it as `ListeningPlayer`.
- **Quiz pause:** begins when a card's front finishes. Next / previous track map to Got it / Missed it only in that pause; while the front is still being read they move between chapters as usual. On-screen Got it / Missed it are also accepted while the front is being read. After the 60 s timeout, an answer still grades and plays the back; play reads the question again.
- **Repeat sentence** always plays (also from pause); in the quiz pause it re-reads the question's last sentence.
- **conceptCompleted** is recorded only when a concept chapter plays to its end, not when it is skipped.
- **Position events** are throttled to one per 5 s, flushed on pause and at the end; the log keeps only the newest undrained position.
- **Watch:** commands arrive as `poutine.listening_command.v1` messages on the app's one WCSession (`WatchCapturePhoneBridge` hands non-capture messages to `ListeningPlayerRuntime.handleWatchMessage`).

### Watch Listening screen as built (slice E)

- **State, iPhone → Watch:** `ListeningWatchState` (`poutine.listening_state.v1`, in `ios/PoutineListeningCore`): status, quiz pause, program id, chapter index / count, chapter title, section ("How it works", "Question", "Your answer?", "Answer") and the iPhone's send time. No elapsed time, so playback progress sends nothing. `ListeningPlayerRuntime.publishWatchState` sends one whenever what the Watch shows changes (`ListeningWatchStatePublisher`); at app launch, before any walk is loaded, it sends an idle state so a walk left by a killed app doesn't linger. `WatchCapturePhoneBridge.sendListeningState` makes it the session's **application context** (latest wins, delivered in the background, read by the Watch at launch) and also sends it live while the Watch app is reachable. The application context belongs to listening; captures don't use it.
- **Commands, Watch → iPhone:** `ListeningWatchMessage` via `sendMessage` (wakes the iPhone app). The reply's status updates the screen before the next state arrives. Nothing is queued when the iPhone can't be reached: the screen says so, because a late `play` would be wrong.
- **One session owner on each side:** iPhone `WatchCapturePhoneBridge`; Watch `WatchCaptureController`, which hands listening payloads to `WatchListeningController`. The screen's rules (buttons, stale states, replies) are the pure `ListeningWatchScreenState` reducer.
- **Screen:** chapter title, section, "n of m"; a big play / pause (sends explicit `play` / `pause`, never a toggle on a possibly stale state); **Got it / Missed it** only in the quiz pause, then Repeat, Didn't get it, Add to queue.
- **Double Tap** (`handGestureShortcut(.primaryAction)`) is play / pause on Listening; the Record button's shortcut is disabled while Listening shows.
- **Navigation:** when a walk is playing or paused, the app opens on Listening, pushed over the Record screen (Back is capture). It only opens within 5 s of launch or a return from the background, and not for a state older than 12 h. The headphones button on the Record screen reaches it in one tap. The Record and Type links (complications, intents) close Listening and go straight to capture.
- **Complication:** "Listen in Poutine" (`poutine-watch://listen/resume`) opens Listening and sends `play`. It's a launcher: it doesn't show the chapter.
- **Tests:** `swift test` in `ios/PoutineListeningCore` (`ListeningWatchStateTests`: wire format, publisher, reducer, deep links). XCUITest `WatchListeningUITests` (in the nightly `watch-ui` suite) runs on the Watch simulator with the DEBUG launch argument `-PoutineWatchListeningFixture playing|quiz`, which seeds the state an iPhone would send and answers commands locally; `watchListeningLastCommand` shows each command sent.
- **Needs a real iPhone + Watch (V5):** Watch → locked-iPhone latency, the application context arriving while the Watch app is closed, and Double Tap on hardware.

### Walk, events and the Mac player as built (slice B)

- **Up next** lives on the concept's `study` object: `upNextAt` (queued since; queue order, oldest first) and `upNextReadLater` (nothing to hear; read it on screen). Both are optional fields edited by hand into the study kind as `docs/creating-kinds.md` prescribes, so the queue syncs between Mac and phone. `studySetUpNext` hydrates the study from disk before writing, so an unloaded study is never overwritten. A completed concept leaves Up next only if it was queued before the walk began (one queued during the walk stays queued).
- **Resume position** (resume syncs). Two layers:
  - **This device** (`src/learn/listening/listeningState.ts`, local storage): the walk last loaded plus the newest `position` event, for a quick exact resume of that walk. The same state holds the applied event ids (and per-card part ids), events still waiting for a retry, and `listenedWritten` (the position last written to the vault from here).
  - **Synced** (`listeningResume.ts`): optional study fields `listenedAt` (ISO time), `listenedUnit` (the `ListeningUnitId`) and `listenedSentence`. Device-independent: a unit and a sentence, never a program or chapter index. Edited by hand into the study kind like `upNextAt`; `listenedAt` is a sortable, so indexed, read-model column.
  - **Writes are throttled.** The reducer records every `position` locally and writes the concept's study (`studySetListened`, one save, the study hydrated from disk first, never moving the position back) only for the first position, a chapter change, or a minute after the last write. `useListeningSession` flushes the newest position on pause, stop, the end of a walk, starting another walk, the app going to the background or coming back (iOS hands over what it logged while locked) and `pagehide` (Mac quit or reload). `conceptCompleted` writes the concept as heard to the end (`listenedAt` with no unit: nothing left to resume there). Review chapters are not written. A failed write is retried by the next due position or flush.
  - **Resume on any device.** The read model's study filter `listenedLatest` returns the study with the newest `listenedAt` (an indexed MAX, so pinned ordering can't win). The screen's **Resume <concept>** (with "Last listened 2 h ago"; the device isn't recorded) uses `chooseListeningResume`: this device's own walk when its position is at least as new as the vault's, otherwise a new walk built with `buildWalk({ startAt: { conceptSlug, unitId, sentenceIndex } })`, which starts with that concept's chapter and returns `startPosition` for the player's existing resume (a missing unit starts the chapter from the top; a sentence past the end is clamped).
  - **Sync conflicts:** two devices write different studies, so nothing conflicts. The same study changed on two devices merges with the clock-group rule in `swift/PoutineGitCore` (`clockFieldGroups`, docs/conflict-convergence-design.md): the newer `listenedAt` takes all three fields, symmetric on every device (`StudyListenedMergeTests`).
- **buildWalk** order: Up next (oldest first), then due Learn cards (interleaved by page, as review does; card types without spoken units stay due on screen), then new concepts in path order (the course on screen), then, only if there is still room, the most recently finished concepts. Chapters are added until the walk reaches 15/30/45 min, so the last one may run over. A concept chapter is its spoken sections in Read-tab order plus a quiz on its existing vault cards (each card plays once per walk). Missing or stale audio (offsets that don't match the sentences) → `file: null` and a 150 wpm estimate. Nothing to play → `kind: 'empty'`.
- **Events:** `graded` → `cardApplyReview` (Got it = Good, Missed it = Again) on the day it was answered, plus one learnday answer; `didntGetIt` → every active card of the concept Again, then Up next; `conceptCompleted` → one learnday page.
- **Mac player:** `ListeningPlayerCore` is a TypeScript port of the Swift core with the same test cases, driven by one `HTMLAudioElement` and `speechSynthesis` (also for a listed file that fails to load). Media Session carries play/pause/next/previous and the chapter title. While playing it holds `powerSaveBlocker('prevent-app-suspension')` via `setListeningKeepAwake` (preload) → `electron/listeningKeepAwake.ts`. Auto-pause on headphone removal is not wired on the Mac (Chromium gives no reliable output-route event); the core has `outputDeviceLost` ready for it.

### Wave-3 checks as built

- **Electron e2e** (`tests/electron/listening.e2e.ts`, in `npm run test:e2e:electron`): a seeded vault
  (gpt-overview in Up next, one due softmax card) and the real renderer player with the bundled
  `learn-audio` files. A 15 min walk loads with the Up next chapter's title, the HTMLAudioElement
  plays `dist/learn-audio/<audioHash>.m4a` (src and clock checked; muted by the test), pause writes
  `listenedAt` / `listenedUnit` / `listenedSentence` on the study, Repeat sentence seeks back, a
  relaunch offers "Resume <concept>", Next moves to the review card, and Got it grades the vault
  card and plays the back's file. The Mac app has no in-window reload (the renderer vetoes unloads
  while it flushes unsaved data), so the resume check relaunches the app on the same profile.
- **Mobile Playwright** (`tests/playwright/listening.mobile.spec.ts`, iPhone and iPad): the layout
  lint (44 pt targets, no overlap, axe) over the setup and quiz screens, Got it / Missed it in the
  quiz pause with the native player answered by the fake bridge, and the empty walk (a spoken file
  with no units: "Nothing to listen to", nothing sent to the player).
- **XCUITest** (`ios/App/App/AppUITests/ListeningUITests.swift`, in the nightly `app-ui` suite):
  "I already know this" on the first concept (its cards are due), Learn → Listen → 15 min, then the
  DEBUG probe (`--poutine-ui-test-listening-probe`; `--poutine-ui-test-listening-muted` keeps it
  silent) shows the native `ListeningPlayerRuntime` playing a bundled `.m4a` through AVPlayer with
  its clock moving, next track moving chapters, and Got it (on screen and as headphones send it)
  playing the answer's own file.
- **Found by these checks:** the iPhone never used the native player. `PoutineListeningPlayerPlugin`
  was missing from the `packageClassList` that `scripts/patch-ios-config.mjs` writes after
  `cap sync`, so `Capacitor.isPluginAvailable` was false and the screen fell back to the WebView's
  HTMLAudio player, which stops when the phone locks. The list is now
  `scripts/lib/iosPluginClasses.mjs`, tested against the native plugin contracts.
- **Bundling:** `ios/App/App/App/public/learn-audio` holds one `.m4a` per manifest unit (5,114
  files, 457 MB with the Qwen3-TTS pack). Measured with the earlier Kokoro pack (4,536 files,
  224 MB): `mobile:sync` took about 17 s with the audio and the Debug simulator `App.app` was
  about 400 MB. The Listening screen stays a lazy chunk (`test:perf`), and `dist/learn-audio` is
  outside the renderer budget.

## Script per concept (follows the Read tab)

1. Cue + `title`
2. `pretest` question, followed by a 3 s pause (not graded)
3. `sentence`
4. `picture`
5. `how`
6. `workedExample` (steps from `workedExampleSteps`)
7. `why`
8. `keyPoints`
9. `mistake`: "A common mistake: … Actually: …"
10. Quiz: the concept's audible cards

- Hidden check blocks are dropped (`stripHiddenCheckBlocks`).
- **Skipped:** `code`, `tryIt`, `breakIt`, `exercises`, `viz`, `explainers` and `paper`.
- **Card types:** the audit decides which are read. For example, a type whose answer is a picture is skipped. An `order` card reads its items, then the order.

## Spoken text (slice A, built)

`npm run learn:spoken:build` (`scripts/learn-spoken-build.mjs`, run by `learn:pack:build` right after
the pack) writes `src/learn/pack/learnSpoken.generated.json` from the committed pack and
`packs/ai/content/spoken.toml`. `npm run generated:check` runs `learn:spoken:check`, which fails
when the file is stale. The code is in `src/learn/listening/` (`spokenScript.ts`, `spokenText.ts`,
`mathToWords.ts`): build time only, never imported by app code (a test enforces this), so none of
it reaches the bundle.

- **Units:** `section:<concept id>:<section>` for each non-empty spoken section, in `spokenSections`
  order; `card:<learnRef>:front|back` for each audible card, including the generated glossary
  (`#term:`) and "What's the difference?" (`#contrast:`) cards. A concept whose sections are all
  empty (only a title) is skipped. Today: 2,142 section units (9 × 238 concepts, none skipped) and
  2,972 card units (1,486 cards: 585 authored, 726 glossary, 175 contrast).
- **sourceHash:** first 16 hex digits of sha256 over the unit's raw pack content, the spoken
  overrides it used, and `scriptRulesVersion` (in `spokenScript.ts`; bump it whenever the rules'
  output changes). A one-word edit changes exactly that unit's hash (tested).
- **Lead-ins:** pretest, picture, how, worked example, why, key points start with the Read tab's
  heading as its own sentence ("Before you read.", "Picture it.", "How it works.", "Worked
  example.", "Why this matters.", "Key points."). Mistake reads "A common mistake: … Actually: …".
  The pretest reads only the question.
- **Normalisation:** emphasis, links and headings keep their words; list items, table rows ("GPT-2:
  LayerNorm; Now: RMSNorm"), display formulas and worked-example steps are each a sentence;
  numbered items start "First, …"; fenced code and hidden check blocks are not read; inline code
  is spoken (`torch.long` → "torch dot long", `F.softmax(x, dim=-1)` → "F dot softmax of x, dim
  equals minus 1"); Unicode math typed in prose is spoken (`−∞` "minus infinity", `≈` "is about",
  `√(…)` "the square root of the quantity …,", `2⁻⁸` "2 to the minus 8", `f(x)` "f of x"). `$` after
  a digit is money ("$2 per million" → "2 dollars per million") unless an operator follows and a
  closing `$` ends a formula (`$1 / (1 + e^{-x})$`). A symbol followed by its own gloss is read once
  ("−∞ (minus infinity)"). The pack has no glossary markup in its text: tooltips are added at render
  time (`remarkGlossary`), so there is nothing to strip.
- **Order cards:** the front reads the prompt, then "The items: a; b; c." in the order shown
  (the front's own `·` list, else `scrambledOrder` with the learnRef seed, as in review). The back
  reads an authored arrow chain as "a, then b, then c", otherwise "The order: a; then b; …" and the
  authored back.

### Math to words (V2, decided)

A small hand-written converter (`mathToWords.ts`) for the LaTeX the pack uses (~70 distinct
expressions; the same rules read Unicode math and inline code). It was compared with
speech-rule-engine 5.0.0-rc.4 (ClearSpeak, MathJax 3 for TeX → MathML) on every expression and
chosen because it is clearer by ear and adds no dependency (SRE is a release candidate and needs
MathJax as well):

| LaTeX | Hand-written | speech-rule-engine (ClearSpeak) |
|---|---|---|
| `y = x W^\top + b` | y equals x times W transpose plus b | y equals x W raised to the normal down tack power plus b |
| `\mathrm{softmax}(z)_i = …` | entry i of softmax of z equals … | softmax times open paren z close paren sub i equals … |
| `\sigma(r_{\text{chosen}} - r_{\text{rejected}})` | sigma of the quantity r chosen minus r rejected | sigma times open paren r sub chosen minus r sub rejected close paren |
| `x \in \mathbb{R}^{C}` | x in the reals to the C | x is a member of r-C |

Grouping is spoken, never left to intonation: "the quantity …," for a compound group, "to the
power …," for a compound exponent, "the sum, for i from 1 to n, of …"; a letter before `(` is a
call ("f of x") unless the group starts with a number ("p times the quantity 1 minus p").

### Spoken overrides

When the converter's reading is clumsy, `packs/ai/content/spoken.toml` gives the words for one
expression, wherever it appears:

```toml
[[math]]
tex = '''L = -\log \frac{e^{s_{+}/\tau}}{\sum_j e^{s_j/\tau}}'''   # exactly as between the $ signs
say = "L equals minus the log of a fraction: on top, …"          # plain words: no $, ` or \
```

Whitespace in `tex` is ignored when matching. Overrides are part of the units' `sourceHash`, and
an override no page uses fails `learn:spoken:build` (so a reworded formula can't leave a stale one).

### Card audit (V4, decided)

| Card type | Read? | Why |
|---|---|---|
| `fact`, `name` | read | short text question and answer |
| `why`, `predict` | read | self-graded text answer |
| `formula` | read | the blank is read as "blank"; the answer is a formula in words |
| `shape` | read | a short shape or count, said in words |
| `order` | read | items on the front, the order on the back |
| `term` (generated) | read | glossary term and its line |
| "What's the difference?" (`why`, `#contrast:`) | read | question and short answer |
| `code`, `bug` | skip | graded by running an exercise's hidden test |
| `picture` | skip | the question is about a visual |
| `explain` (generated) | skip | the back is the learner's own explanation, which isn't in the pack |
| rebuild (`code`, `#rebuild:`) | skip | a code task |

## Audio build (slice C, built)

`npm run learn:audio:build` (`scripts/learn-audio-build.mjs`, core in
`src/learn/listening/audioBuild.ts`, `audioTakes.ts`, `audioCache.ts` and `audioManifest.ts`,
build time only) renders every unit of `learnSpoken.generated.json` into the shared cache, writes
the committed `src/learn/pack/learnAudio.manifest.json`, and materialises `public/learn-audio/`.

- **Shared cache:** one per machine, used by every branch and worktree:
  `~/Library/Caches/Poutine/learn-audio/` (override with `POUTINE_LEARN_AUDIO_CACHE`).
  - `masters/<renderHash>.flac` is a unit's lossless master (24 kHz 16-bit mono FLAC), keyed by
    the spoken text, voice and `engineVersion` but not by the encoding, with
    `masters/<renderHash>.json` holding its `{ durationMs, sentenceOffsetsMs }`, the take report
    (takes, retake reasons, character error rate, alignment method) and the kept take's Whisper words
    and pauses (so offsets could be recomputed without rendering). Masters are never pruned.
  - `audio/<audioHash>.m4a` is the app file encoded from the master (the name is the content),
    with its `{ durationMs, sentenceOffsetsMs }` in `audio/<audioHash>.json`. The timing file lets
    a checkout whose manifest has never seen a hash reuse it without rendering.
  - The model weights stay in the machine's Hugging Face cache (`$HF_HOME`, default
    `~/.cache/huggingface`), shared with other projects on the Mac; nothing is downloaded when
    they are already there. (Kokoro's weights in the cache's old `huggingface/` folder are no
    longer used and can be deleted.)
  - The uv environment stays per checkout (`python/learn-audio/.venv`). uv clones it from its own
    machine-wide package cache in under a second (measured: 0.6 s for 556 MB), and a shared venv
    would be re-synced under running workers whenever two branches pin different `uv.lock` files.
- **Two steps per file:** a master is rendered only when the cache lacks it; the app file is then
  encoded from the master with ffmpeg (`--encode-jobs`, default 4, run in parallel). A codec or
  bitrate change (`--codec aac-lc|aac-he`, `--bitrate`) changes every `audioHash` but no
  `renderHash`, so it re-encodes the whole pack from the masters without loading a model.
- **Atomic writes:** each master and each app file goes to a writer-unique temp file in its
  folder. The JSON file is written first, then the file is hard-linked to its final name without
  clobbering. An existing name means done: a second writer's copy is discarded. Two worktrees
  building at once can't tear a file, and a worker that finds its hash already cached by another
  build adopts it instead of rendering.
- **Materialisation:** after rendering, `public/learn-audio/` is made to hold exactly the hashes
  the manifest references. Files go in as APFS clones (batched `cp -c`; the volumes are checked
  first, because on macOS Node's `COPYFILE_FICLONE` and `cp -c` both copy silently when cloning
  isn't possible). If cloning isn't possible they go in as hard links, and failing that as plain
  copies. Everything else in `public/learn-audio/` is deleted. Each referenced cache file's
  mtime/atime is set to now, which records its last use.
  Measured on the Kokoro pack: a fresh checkout with a warm cache materialised 4,536 files in
  0.84 s (about 1 s for the whole build, 0 renders, about 3 MB of extra disk).
- **Cache GC (`npm run learn:audio:build -- --gc-cache`):** a separate run that renders nothing.
  It prunes `audio/` only (masters are kept). It never deletes a hash the current manifest
  references. It deletes other files unused for more than `--cache-max-days` (default 90). While
  the cache is still over `--cache-max-mb` (default 2000), it deletes the least recently used
  files first. It also removes temp files and orphaned timing files more than a day old; younger
  ones may belong to a build in progress.
- **Renderer:** Qwen3-TTS 1.7B Base (`mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16`, pinned
  revision) on MLX through `mlx-audio`, the same way as the sibling pickleballsim project's voice
  build (`python/learn-audio/render.py`, its own uv project). It clones the narrator from
  `python/learn-audio/voice/narrator.wav`, passing the clip's exact words as `ref_text`
  (`voice/narrator.json` records them and the VoiceDesign description the clip was made from; the
  owner chose it as is, with no speed-up). `lang_code="english"`, temperature 0.9.
- **Rendering:** each unit (a whole section or card side) is said in one pass, which the owner
  preferred for its natural phrasing over sentence-by-sentence rendering. The take is
  peak-normalised to 0.9, levelled with ffmpeg `loudnorm=I=-18:TP=-1.5` and stored as the FLAC
  master, as in the approved samples. Takes start and end with about 0.5 s of silence, as the
  samples did.
- **Bad takes (`audioTakes.ts`):** Qwen sometimes babbles on, comes out empty or skips words. A
  take is retaken (new deterministic seed, up to 4 takes) when its length is outside 80–300
  estimated spoken words a minute plus 0.3–3 s of silence (digits count as half a word each; the
  narrator measured 107–233, mean about 160), when it is near-silent (peak under −30 dBFS, or
  under 100 ms within 25 dB of its loudest frame), or when Whisper's transcript is more than 25 %
  character edits from the text and at least 8 edits. The comparison is over letters and digits
  with spaces removed and number words as digits, because Whisper splits and joins technical
  terms ("LayerNorm" as "layer norm", "B, T, C" as "BTC"); a word-level check retook such units
  needlessly in the first full run. The token cap stops a babbling take early. When no take
  passes, the least bad non-silent one is kept and counted; when all are silent, the unit fails.
- **Sentence offsets:** whole-unit rendering doesn't give sentence boundaries, so the kept take
  is transcribed by Whisper large-v3-turbo (`mlx-community/whisper-large-v3-turbo` on MLX through
  `mlx-audio`, tokenizer from `openai/whisper-large-v3-turbo`, both pinned) with word timestamps.
  The spoken sentences' normalised words are aligned to the transcript's by edit distance; a
  sentence starts at the first transcript word after everything the earlier sentences aligned to,
  and its offset is 150 ms before the end of the pause around that word's start (energy below
  −35 dB of the take's loudest 10 ms frame for at least 60 ms), because Whisper's word starts are
  often a few hundred ms early or late. A sentence with no aligned word goes between its
  neighbours by character share. When there are no words, the transcript is too far from the
  text (the same character check), or the offsets don't rise inside the audio, the unit falls back to character-proportional
  offsets, and the build counts it. A Qwen forced aligner (Qwen3-ForcedAligner, also in mlx-audio)
  was considered; Whisper was chosen because its transcript also gives the take check, and its
  weights were already on the Mac. Validated on the 40-unit benchmark (18 multi-sentence units,
  34 sentence starts) and on 40 units of the full pack (89 starts): cutting each file at each
  offset and transcribing the next 3 s started with that sentence's first word every time.
- **Versions in the hashes:** `voice` is `narrator@<clip sha256>`. `engineVersion` names
  mlx-audio, mlx, the model revision, the clip and ref-text hashes, language, temperature,
  whole-unit rendering, the peak and loudnorm settings, the master format, the aligner revision,
  the pause settings and the take/alignment policy version (`learnAudioTakePolicyVersion`).
  `encodeVersion` names the codec, bitrate and sample rate and the sentence-alignment version
  (`learnAudioAlignmentVersion`): offsets are aligned when each app file is encoded, from the
  Whisper words and pauses stored with its master, so an alignment fix re-encodes (about 80 s)
  but never re-renders. So Kokoro and Qwen files never share a hash, and a take-policy change
  re-renders.
- **Encoding:** AAC-LC 64 kbps, 24 kHz, mono `.m4a` (ffmpeg's AAC encoder), matching the approved
  samples' codec and bitrate. `--codec aac-he` encodes AAC-HE with macOS `afconvert` instead.
- **Incremental:** a unit is skipped when its `<audioHash>.m4a` is in the shared cache and its
  timing is known, from the manifest or the cache's timing file. Identical units share a file.
  Files the manifest doesn't reference are deleted from `public/learn-audio/`, never from the
  cache. `--only <unitId,...>`, `--limit N`, `--max-minutes N` (hard stop, default 60; finished
  work is kept and the manifest is checkpointed every 50 files, so a rerun continues) and
  `--spoken/--manifest/--audio-dir` for throwaway runs.
- **Workers:** 3 GPU workers by default, each holding both models under `nice -n 10`, with MLX's
  buffer cache capped at 2 GB per worker (uncapped, a worker grew past 15 GB). Measured on a 64 GB machine on 40 units, after model load: 1 worker 3.2×, 2 workers 4.6×, 3 workers 5.2×,
  4 workers 5.2× real time; peak memory about 10, 19, 26 and 34 GB.
- **Full pack (Qwen3-TTS):** 5,114 units (2,142 sections, 2,972 card sides),
  14.27 h of audio (Kokoro's was 16.1 h), rendered in 2 h 41 min (9,688 s, 5.3× real time) with 3
  workers under `caffeinate -i`. 5,135 takes: 25 retakes, all for the transcript check, and 4 units
  kept without a passing take (`section:parameter:title`, `calibration:title`, `nvidia-gpus:why`,
  `tracing:workedExample`; CER 0.28–0.34). Sentence offsets: 5,111 aligned, 3 proportional
  fallbacks, 1 interpolated sentence. App files 457 MB (AAC-LC 64 kbps); masters 1.46 GB in the
  shared cache. Re-encoding the whole pack from the masters at 48 kbps took 74 s with 0 renders
  (337 MB). Offsets validated on 40 more multi-sentence units (89 sentence starts) by cutting each
  file at each offset and transcribing the next 3 s: every cut began with its sentence's first word
  (four differed only in spelling, such as "SWE-bench" heard as "Sweebench"), with 150 ms of
  silence before the speech (median). That check found one sentence starting a word early, after
  a sentence ending in "point" (number-word normalisation had turned it into a decimal point);
  it is fixed and tested.
- **Checks:** `learn:audio:check` (in `generated:check`) fails when a spoken unit has no entry, an
  `audioHash` doesn't match its sentences for the voice and versions the manifest records, offsets
  don't match the sentences, or the file isn't in canonical form. It reads only the manifest and
  the spoken file, so it needs neither the model, the cache, nor the audio. Missing `.m4a` files
  are not a failure. `audioRender.smoke.test.ts` renders one real unit and re-encodes it at
  48 kbps from its master. It is opt-in (GH12): it runs only with `POUTINE_AUDIO_SMOKE=1`, and the
  default gate and CI print that it is opt-in instead of skipping silently; once opted in, missing
  models or ffmpeg are a visible skip locally (`src/test/skipPolicy.ts`).
- **Bundling (V3):** Vite copies `public/` into `dist/` (Electron renderer, packaged via
  `dist/**`) and `dist/mobile/` (Capacitor `webDir`), so the audio rides along like `public/learn/`.
  `mobile:sync` (`scripts/mobile-build.mjs`) and `npm run build` print a warning with the count of
  units that have no file (`--report-missing`); they never fail. `check-bundle-sizes` gives
  `dist/learn-audio` its own 600 MB budget, outside the renderer budget (the owner installs the
  apps locally, so the larger 64 kbps pack is fine).
- **Licences (V4):** mlx-audio and mlx are MIT; the Qwen3-TTS weights (Base and VoiceDesign) are
  Apache-2.0; the Whisper large-v3-turbo weights and tokenizer are MIT; transformers is
  Apache-2.0; SciPy is BSD-3-Clause; ffmpeg runs as an external tool (Homebrew). All of them run
  only on the build Mac. Only the encoded `.m4a` files ship, and nothing from any Python package
  goes into either app. The Kokoro-era GPL tools (eSpeak NG, phonemizer-fork) are gone from the
  build.

## Controls

| Input | Normal | During the quiz pause |
|---|---|---|
| Play / pause (headphone press, lock screen, Watch, space key) | play / pause | play / pause |
| Next track (double press) | next unit in the walk (next concept, or next card) | **Got it** |
| Previous track (triple press) | restart the current concept if more than 3 s in, else the previous one | **Missed it** |
| On-screen (iPhone, Mac, Watch) | Repeat sentence, Didn't get it, Add to queue, speed, walk length | Got it, Missed it |

During the quiz pause nothing advances until you answer. No answer for 60 s pauses playback.

The **Watch's system Now Playing view already gives** play/pause/next/previous, and through the
mapping above it also gives Got it / Missed it. So the custom Watch screen is a convenience:
Didn't get it, Add to queue and repeat sentence.
