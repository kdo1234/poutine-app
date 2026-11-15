# Learn Module — Design and Contracts

Status: built. The pack is `packs/ai/` (text in `content/`, teaching modules in `python/`), the
shared Python runtime is `python/learn/`, and the app code is `src/learn/`. The page contract is §10 through §12.
Where those sections name an earlier one, that earlier text is not the contract.

This covers the Learn area, which teaches how AI models work, the hardware they run on and the software
built on them (three courses), with Python, algorithms and math. It works offline on Mac and iPhone/iPad.
- **Packs, the catalog and installing (`learnpack`):** `docs/learn/pack-contract.md`.
- **Listening mode (spoken text, audio, walks):** `docs/learn/listening-mode-design.md`.
- **Authoring style:** `packs/ai/content/AUTHORING.md`; code markers: `packs/ai/python/MARKERS.md`.

This doc holds the **contracts** that the four lanes (app, runtime, viz, content) build against. Change a contract only here, and in a commit that updates every consumer.

## 1. Architecture

```
 bundled Learn pack (read-only app content)          vault (user-owned, syncs)
 ├─ curriculum graph + 238 pages (JSON, lazy)         ├─ study/<study id>.md     progress, listening state, your notebook cells
 ├─ python: pack modules, minitorch, lab             ├─ card/<card_id>.toml     Learn cards (sourceId = study id)
 └─ snapshots/*.json (no model)                      └─ learnpack, learnday     installed packs, daily activity
            │                                                   │
            ▼                                                   ▼
   Learn utility panel (Path · Concept view · Browse/Search) ◄── read model (study, card)
            │ Run tab / code cards
            ▼
   iPhone and iPad: Pyodide Web Worker (numpy + minitorch as `torch`) — offline
   Mac: CPython in PoutineSandboxHelper (Settings → Sandboxed Agents); no Pyodide fallback
```

**Deliberate choice:** concept content is **not** in the vault. It's app content, versioned with the app, and never edited by the user. That's why:
- search and browse over concepts run inside the Learn panel, over the bundled pack (238 pages; this isn't a vault scan)
- the `study` object is the vault anchor, and its panel **is** the concept view, so global search hits on your notebooks, and card source links, open the concept page

## 2. Pack source (`packs/ai/content/`)

```
packs/ai/
  pack.toml                       # identity (docs/learn/pack-contract.md)
  content/
    curriculum.toml               # graph: [[course]], [[step]] {course,phase,n,title,uses,know,open}, [[concept]] {id,title,kind,year,origin,needs,aliases?}
    concepts/<id>/concept.md      # one file per concept (content), see 2.1 / 10.1
    snapshots/*.json              # recorded model data (§10.3); no model files
    glossary, contrasts, notation, abbreviations, replay, spoken (*.toml), rebuilds/*.md
  python/
    gpt2_reference.py, multimodal.py, …   # teaching modules; code slices by marker  # <concept:ID> … # </concept:ID>
python/learn/
  minitorch/                      # numpy torch subset (spec: python/learn/TORCH_SUBSET.md)
  lab.py                          # rich outputs → viz specs
  check_concept.py                # page checker (§10.5)
```

- **`curriculum.toml` is the only source of the graph** (needs, order, year). `concept.md` never repeats `needs` or `year`.
- **Concept ids** are `[a-z0-9-]+` and permanent. A renamed concept keeps its old id in `aliases`.
- **Object ids drop the hyphens:** `study_<id without '-'>`. Example: `study_scaleddotproductattention`.

### 2.1 `concept.md`

The page shape is §10.1. This example's `name` and `roots` frontmatter, and an Explain or Math section, are not the contract.

TOML frontmatter between `+++` lines, then markdown sections.

```markdown
+++
slug = "softmax"
review = "draft"                      # draft | checked | approved
name = "A 'soft' (differentiable) arg-max: …"          # why it's called that
roots = "Boltzmann distribution (1868) in statistical physics"   # optional earlier history
code = ["softmax"]                    # marker ids from the pack's modules shown in Run (default: the concept id if that marker exists; [] if none)

[paper]                               # primary source; for math: the originating work
title = "Probabilistic interpretation of feedforward classification network outputs, …"
authors = ["John S. Bridle"]
venue = "Neurocomputing (NATO ASI Series F68), 1990"
year = 1990
arxiv = ""                            # "1706.03762" when applicable
doi = ""
url = ""

[viz]                                 # see §3 — data only, never code
primitive = "distribution"
[viz.params]
labels = ["cat", "dog", "car"]
logits = [2.0, 1.0, 0.1]
controls = ["temperature"]

[[cards]]
type = "fact"                         # fact | name | formula | shape | code | predict | order
front = "Who introduced the name *softmax*, and when?"
back = "John Bridle, 1990."

[[cards]]
type = "formula"
front = "softmax(z)_i = ▢"
back = "$\\dfrac{e^{z_i}}{\\sum_j e^{z_j}}$"

[[cards]]
type = "shape"
front = "`z` has shape (B, T, V). What is the shape of `torch.softmax(z, dim=-1)`?"
back = "(B, T, V)"

[[cards]]
type = "code"
front = "Complete `softmax` so it's numerically stable."
exercise = "stable-softmax"           # id of an exercise in the body (§2.2)
back = "Subtract the max before exponentiating."
+++

## Explain
Plain English: what it is, why it exists, where GPT-2 uses it.

## Math
KaTeX (`$…$`, `$$…$$`) with shapes annotated.

## Exercises
### stable-softmax
Short prompt text.
```python
def softmax(z):
    ...  # your code
```
```python solution
def softmax(z):
    z = z - z.max(dim=-1, keepdim=True).values
    e = torch.exp(z)
    return e / e.sum(dim=-1, keepdim=True)
```
```python test
z = torch.tensor([[1000.0, 1001.0]])
assert torch.allclose(softmax(z), torch.tensor([[0.2689, 0.7311]]), atol=1e-4)
```
```

- **Card rules:** 3–7 cards per concept. `shape` answers are compared exactly after whitespace normalization. `code` cards reference an exercise, and the test must **pass on `solution` and fail on the blank starter**. The quick check (§6) only uses `fact | name | formula | shape | order`.
- **Exercise blocks:** `python` is the starter (shown), `python solution` is hidden and used by gates, and `python test` is hidden and runs after the learner's code in the same namespace.
- **Project concepts** (`kind = "project"` in the curriculum) must have at least one exercise, and they're done when all tests pass.

## 3. Visualization spec (data only)

`{ primitive, params }` or `{ bespoke: "<componentId>", params? }`. Every primitive works in light and dark themes and at phone width.

| primitive | params | used for |
|---|---|---|
| `distribution` | `labels[]`, `logits[]` or `probs[]`, `controls?: ("temperature"|"topk"|"topp")[]`, `highlight?` | softmax, temperature, top-k/p, sampling, cross-entropy |
| `matrix` | `data: number[][]` or `source: "model:attention:<layer>:<head>" | "model:embedding" | "model:position"`, `rowLabels?`, `colLabels?`, `mask?: "causal"`, `diverging?: bool`, `caption?` | embeddings, attention, masks, matmul, weights |
| `shape` | `tensors: [{name, shape:(number|string)[], dims?:string[]}]`, `op?: "matmul"|"broadcast"|"view"|"transpose"|"reduce"|"index"`, `opParams?` | tensors, view/transpose, broadcasting, reductions, (B,T,C) |
| `line` | `fn?: "exp"|"log"|"sigmoid"|"gelu"|"relu"|"tanh"|"normal-pdf"|"lr-cosine-warmup"|"x2"`, `series?: [{label, x[], y[]}]`, `xRange?`, `controls?` | functions, loss curves, LR schedule |
| `graph` | `nodes: [{id,label,value?,grad?}]`, `edges: [{from,to,op?}]`, `stepper?: "forward"|"backward"` | computational graph, chain rule, backprop |
| `tokens` | `text`, `mode: "bytes"|"bpe"|"batch"|"generate"`, `params?` (`blockSize`, `batchSize`) | UTF-8, BPE, batches, generation |

**Clarifications (from the S7 build, `src/learn/viz/spec.ts` is the executable contract):**
- Every primitive puts its data under `params`, including `tokens`, which is `{primitive:"tokens", params:{text?, mode, tokens?, blockSize?, batchSize?}}`.
- `shape` doesn't compute op results. Authors list every tensor, the output included, and dims with the same name are color-matched.
- `matrix.source` takes only `snapshot:` sources (§10.3); the v7 `model:` sources are gone.
- Worked examples of every primitive are in `src/learn/viz/samples.ts`.

**Bespoke ids:** `bpe-stepper`, `attention-explorer`, `backprop-stepper`, `kv-cache`, extended in §10.4 and §12.2 (`BESPOKE_IDS` in `src/learn/viz/spec.ts`). Anything else needs a design-doc change first.

**Bespoke params (from the S14 build, `src/learn/viz/spec.ts` validates all of these):**

| bespoke id | params | notes |
|---|---|---|
| `bpe-stepper` | `text: string` (required), `merges?: number` | Pure-TS BPE (`src/learn/viz/bpe.ts`) over `Array.from(text)` (Unicode code points, not raw UTF-8 bytes). Precomputes the full merge history up front (capped at `merges` if given, else runs until no pair repeats), then steps through it with Next merge / Previous / Reset. **Tie-break:** when several pair types share the top count, the merge picks whichever pair's first (leftmost) occurrence appears earliest in the current sequence — deterministic, but can diverge from some textbook walkthroughs of "aaabdaaabac" at the second merge (this implementation merges "Za" before "ab", since "Za" occurs first); both are valid BPE and converge to the same final compressed form, "XdXac", after 3 merges. New tokens are named "Z", "Y", "X", … (falling back to "Z1", "Z2", … past 26 merges). |
| `attention-explorer` | `layer?: number` (0–3), `head?: number` (0–3), `text?: string` | Reads `snapshot:attention:<layer>:<head>` through `resolveSnapshot` (§10.3). Layer/head selectors, a token strip (tap/hover a query token to see its causal attention row as bars), and the full causal-masked heatmap below. Shows "Could not load snapshot:attention:…" when the snapshot is unavailable. |
| `backprop-stepper` | `expression?: "a*b+c" \| "tanh(a*b+c)" \| "(a+b)*(a-b)"` (default `"a*b+c"`), `values?: Record<string, number>` (defaults per expression in `src/learn/viz/backprop.ts`) | Builds a tiny scalar computational graph (à la micrograd; `src/learn/viz/backprop.ts`), runs the forward pass, then steps backward one node at a time (output first), each step writing out `localGrad × upstreamGrad = contribution` for every input it feeds. `a*b+c` at `{a:2, b:-3, c:10}` gives `a:-3, b:2, c:1`. |
| `kv-cache` | `tokens?: string[]`, `nHead?: number` (default 4), `headDim?: number` (default 8) | Animates generation step by step: each step appends one new K/V row (shown as a growing (T × headDim) block per head, on a single representative layer — every real layer keeps its own cache) and the new query attends to all cached keys (an illustrative recency-weighted pattern; no model is attached here). Reports tensor shapes like `(1, n_head, T, head_dim)` and tallies total K/V rows computed "without cache" (recompute all T rows every step, so 1+2+…+T) vs. "with cache" (1 new row per step, so T total). Step / Play / Reset controls. |

**No kernel resolver:** the v7 `resolveSource` contract (`model:` sources resolved by the Python kernel) is gone; `matrix` and `attention-explorer` read bundled snapshots only (§10.3).

## 4. Kernel protocol (renderer ↔ Python)

iPhone and iPad run one in-renderer Pyodide worker per app session, started lazily. Mac sends the same client messages to CPython in the sandbox helper. Each notebook has its own namespace (`ns` = the concept id). Messages are JSON objects.

```
→ {type:'init', baseUrl}                         ← {type:'ready', pyodide, numpy, ms}
→ {type:'exec', id, ns, code}                    ← {type:'stream', id, name:'stdout'|'stderr', text}*
                                                  ← {type:'display', id, viz: VizSpec}*          (from lab.show/plot/attn/graph)
                                                  ← {type:'result', id, repr}?                    (last-expression value)
                                                  ← {type:'error', id, ename, evalue, traceback}?
                                                  ← {type:'done', id, ms}
→ {type:'test', id, ns, code, tests}             ← {type:'test-result', id, passed, message?, ms}
→ {type:'reset', ns}                             ← {type:'reset-done', ns}
                                                  ← {type:'warning', message} / {type:'fatal', message}   (any time)
```

- **Interrupt (decided after the S1 spike):** on iPhone and iPad the client terminates the in-renderer Pyodide worker and starts a fresh one (~0.9 s warm). On Mac the client stops the sandbox helper and starts a fresh CPython process. Every namespace is lost (the UI says so and offers "re-run cells"). The faster `SharedArrayBuffer` interrupt would need COOP/COEP headers, and those headers were not added. Capacitor's `capacitor://` scheme can't send them. Electron windows load `app://poutine` (`electron/appProtocol.ts`). Interrupt stays terminate-and-restart. That isn't worth changing Poutine's security setup for.
- **Startup:** on iPhone and iPad, at `init` the worker stages every file in `public/learn/manifest.json` under `/learn/` in the Pyodide filesystem: `/learn/python` (the pack's modules, `minitorch`, `lab`) and `/learn/snapshots`. The manifest is written by `npm run learn:pack:build`, the single staging step (§7; `scripts/learn-stage-python.mjs` is a thin alias to it). It puts `/learn/python` on `sys.path` (so exercises can `import gpt2_reference as ref`), sets `sys.modules['torch'] = minitorch` (plus submodules, e.g. `torch.nn`, recursively, when minitorch provides them), and every fresh namespace starts with `import torch` and `import lab` (+ `torch.nn as nn`, `torch.nn.functional as F` when available) done, plus `SNAPSHOT_DIR = "/learn/snapshots"` bound. Each import is best-effort: a namespace still starts up fine if minitorch (or a submodule) isn't staged yet. On Mac, that same `init` message goes to CPython in the sandbox helper. The helper reads the staged pack from `POUTINE_LEARN_DIR` and sets `SNAPSHOT_DIR` from `POUTINE_LEARN_SCRATCH`. The Pyodide filesystem is iPhone and iPad only.
- **Offline:** no network access is ever attempted. Assets load from `baseUrl` inside the app bundle.

## 5. `study` kind (vault)

`kinds/study.kind.toml`:
- markdown storage, `bodyField = "notebook"` (your cells as fenced `python` blocks)
- **fields:**
  - `slug` (text, filterable): the concept id
  - `state` (select: `in-progress` | `done`)
  - `known` (boolean)
  - `startedAt` / `doneAt` (datetime)
  - listening mode (all optional; docs/learn/listening-mode-design.md, "Walk, events and the Mac player"):
    - `upNextAt` (datetime): in **Up next** since then; the queue is oldest first
    - `upNextReadLater` (boolean): queued with nothing to listen to, so read it on screen
    - `listenedAt` (datetime), `listenedUnit` (string, a spoken unit id), `listenedSentence` (number): where listening last got to, for **Resume** on any device; the study with the newest `listenedAt` wins
- **navigation:** `showInSidebar = false`
- **panel:** `StudyObjectPanel` (registered in `src/app/kindPanels.generated.ts, from [code] panel`), which renders the Learn `ConceptView`

A study object is created by the first real activity on a concept (a notebook edit, Mark Done, Mark Known), never by browsing, so reading through pages writes nothing and syncs nothing. A study panel opened on a concept with no record is the one exception (`studyStartConcept`): the panel can't open without its record.

**Your place** is the next thing to learn: the first concept in path order that isn't done (`firstIncompleteConceptId`, Continue in LearnPanel). It is derived from these records, so it is stored nowhere, every device agrees, and clearing app storage loses nothing. The tab and scroll you left a page at (`src/learn/domain/conceptPlace.ts`) stay on the device, like the course on screen.

A concept with no study object is "not started". "Mastered" is derived (`deriveMasteryState`): the study is done, the concept has at least one Learn card, and every one has `intervalDays ≥ 21`.

## 6. Cards

- **Existing `card` kind + two optional fields:**
  - `cardType` (text)
  - `learnRef` (text, `"<concept id>#card:<card id>"`: the `[[cards]]` entry's stable `id`; the other forms are in docs/learn/pack-contract.md §5). A card whose page no longer has that id stays in the vault. Nothing deletes it because a pack copy is older.
- **The last wrong answer:** `lastWrongAnswer` (text, capped at 500 characters) and `lastWrongAt` (datetime) hold what a Check found on a shape or order card, for "Last time you answered" on any device. They are written with the review, in its one write (`lastWrongAnswerFields`), so a Check you never grade and a practice run store nothing. A right answer empties the text and moves the clock; the later check wins a merge (the `lastWrong` clock group).
- `sourceId = study_<id>`. The Learn filter in review is `sourceId` starting with `study_`.
- A Learn card's id is derived from (`sourceId`, `learnRef`): `card_l` + base32(SHA-256(`poutine.learn.card-id.v1\n<sourceId>\n<learnRef>`))[:16] (`src/domain/learnCardIds.ts`), so two devices that each create the same card before they sync write one file. Cards are still found by (`sourceId`, `learnRef`), so cards created earlier keep their random ids.
- `front` and `back` hold readable text, so cards stay meaningful outside Learn. Renderers use `learnRef` to fetch the full template (exercise, tests).
- Cards are created when a concept becomes done. The quick-check answers are recorded as each card's first FSRS grade.
- **Auto-grade mapping:** pass → good; pass after hint → hard; fail → again.
- **`LearnCodeGrader` (`src/learn/context/LearnCodeGraderContext.ts`):** `(conceptId, exerciseId, learnerCode) => Promise<{passed: boolean; message?: string}>`, provided via React context (`useLearnCodeGrader()`). The context's default resolves `{passed: false, message: 'Python not available yet'}`. `LearnCodeGraderBridge` (`src/learn/context/LearnCodeGraderBridge.tsx`) supplies the real grader around the flashcards utility panel: it looks the exercise (or rebuild task) up in the pack and runs the learner's code plus its hidden test in the session kernel, in a `review:<concept id>` namespace. On iPhone and iPad that kernel is the Pyodide worker. On Mac it is CPython in the sandbox helper. Review's code-card renderer (`FlashcardReviewPanel`) calls it from a "Check" button and applies the auto-grade mapping above.

## 7. Built pack (`npm run learn:pack:build`)

- **Output:** `src/learn/pack/learnPack.generated.json` (loaded with dynamic `import()`), the catalog `src/learn/pack/learnPackCatalog.generated.json`, `src/learn/kernel/supportedApi.generated.json` (minitorch's API, for autocomplete and the pack's `requires` check), and the gitignored `public/learn/` (the Python runtime, the pack's modules, snapshots and `manifest.json`; no model files). It then runs `learn:spoken:build` (listening mode's spoken text). `npm run learn:pack:check` fails when the committed files are stale.
- **Contents:** the steps, concepts in path order (`order`, `step`, `phase`, `neededBy`), the v8 sections (sentence, picture, how, worked example, the name, viz, cards, exercises), and the resolved code slices. See §10.2.
- **Validation** (fails the build):
  - graph acyclic, all reachable, just-in-time
  - frontmatter schema
  - every `code` marker exists
  - viz primitive/params valid
  - card types valid, and every `code` card's exercise exists
  - review states valid

## 8. Code layout

| Path | Lane |
|---|---|
| `src/learn/domain/` (path engine, pack types, mastery, card mapping) | App |
| `src/learn/components/` (LearnPanel, PathView, ConceptView, QuickCheckSheet, card renderers) | App |
| `src/learn/viz/` (primitives, registry, gallery) | Viz |
| `src/learn/kernel/`, `src/learn/notebook/`, `python/learn/{minitorch,lab.py}` | Runtime |
| `packs/ai/content/`, `packs/ai/python/` | Content |
| `scripts/learn-*.mjs` | whichever lane owns the gate |

## 9. Gates

| Command | Checks |
|---|---|
| `npx vitest run src/learn` | inner loop |
| `npm run learn:pack:build` | §7 validation |
| `python/learn/check_concept.py --all`, then `--all --minitorch` (run with `.venv-torch/bin/python`; no npm script wraps it) | §10.5 page rules; every exercise, worked example, Try it and rebuild under real torch **and** minitorch |
| `npm test` | at lane merge |

---

## 10. v8 contracts (supersede §2.1, §3's model sources, and the model parts of §4 and §7)

The course is short pages (238 today, across three courses), uses no
trained model, and runs no training. Every lane builds against the contracts below; change them only here.

### 10.1 `concept.md` (v8)

```markdown
+++
slug = "softmax"
tier = "core"                 # core | term  (term pages may skip the worked example)
review = "draft"              # draft | checked | approved
code = ["softmax"]            # optional marker ids; the Run tab shows these slices (≤ 6 lines each)
why = "…"                     # later additions: why it matters, the key points, then [pretest],
key_points = ["…"]            #   [mistake], [[explainers]] and, for a product with no paper,
                              #   [source] instead of [paper] (AUTHORING.md covers the last four)

[paper]                       # unchanged from §2.1
title = "…"
authors = ["…"]
venue = "…"
year = 1990
arxiv = ""
doi = ""
url = ""

[viz]                         # exactly one — §10.4
primitive = "distribution"
[viz.params]
labels = ["cat", "dog", "car"]
logits = [2.0, 1.0, 0.1]
controls = ["temperature"]

[[cards]]                     # at most 3: a `name` card, a `predict` card, and a `code` or `shape` card
id = "why-soft"               # stable card id (§6)
type = "name"
front = "…"
back = "…"
+++

## In one sentence
What it is and what it's for in the GPT. (≤ 25 words)

## Picture it
One everyday analogy. Breaks down where: … (≤ 50 words, must contain "Breaks down where")

## How it works
Plain words. At most ONE display formula ($$…$$), immediately followed by a paragraph starting
"In words:". Or quote ≤ 6 lines of reference code instead. (≤ 120 words)

## Worked example
2–4 small numbers, every step shown. (≤ 6 lines; required when tier = "core")
```python check
# hidden: recomputes the numbers above and asserts them
```

## The name
- **softmax**: why the word confuses, in one line. (≤ 40 words total; one bullet per term)

## Real code
Optional: ≤ 40 words and ≤ 25 lines of real library code, shown but never run.

## Try it
```python
# ≤ 10 code lines, runs in < 1 s under minitorch, hand-sized tensors, no training
```

## Exercises
### exercise-id              (optional; unchanged from §2.1: python / python solution / python test)
```

The built page has no `name` or `roots` frontmatter and no `## Explain` or `## Math` sections. The name is `## The name`. `parseConceptMarkdown` refuses `## Explain`, `## Math`, and frontmatter with no `tier`. Merged concepts keep resolving through `aliases` in `curriculum.toml`.

### 10.2 Built pack shape (v8)

Each concept in `learnPack.generated.json` carries, instead of `explain` / `math` / `name` / `roots`:

```ts
sentence: string          // markdown
picture: string           // markdown, includes "Breaks down where: …"
how: string               // markdown (KaTeX allowed)
workedExample: string     // markdown, '' for term pages without one
nameNote: string          // markdown bullet list — also feeds the glossary
tier: 'core' | 'term'
aliases: string[]         // ids merged into this page
```

`tryIt`, `exercises`, `code`, `viz`, `cards`, `paper`, `review` and the path fields (`order`, `step`,
`phase`, `depth`, `neededBy`) are unchanged; later additions are `course`, `breakIt`, `why`, `pretest`,
`keyPoints`, `mistake` and `explainers`. Besides `steps` and `concepts`, the pack's top level holds
`manifest` (docs/learn/pack-contract.md §3), `courses`, `contrasts`, `rebuilds`, `replay` and:

```ts
glossary: { term: string; owner: string /* concept id */; line: string }[]
snapshots: Record<SnapshotId, unknown>   // §10.3, bundled so See-tab visuals need no Python
```

### 10.3 Snapshots (the only trained-model data)

Captured once from the retired weights, committed as JSON under `packs/ai/content/snapshots/`, and
bundled into the pack. Target: under 150 KB in total. Each file starts with a `provenance` object
(model config, parameter count, date, and the commit it was captured from).

| Id | File | Contents |
|---|---|---|
| `attention` | `attention.json` | `{ prompt, tokens: string[], layers: { heads: number[][][] }[] }` — every layer and head, T ≤ 16 |
| `token-map` | `token-map.json` | `{ trained: {text,x,y}[], untrained: {text,x,y}[] }` — 2-D projection of ~300 token vectors, before and after training |
| `positions` | `positions.json` | `{ similarity: number[][] }` — cosine similarity between position vectors, ≤ 32 × 32 |
| `next-token` | `next-token.json` | `{ prompts: { prompt, top: { token, logit }[] }[] }` — top 20 for 4–6 prompts |
| `logit-lens` | `logit-lens.json` | `{ prompt, tokens, layers: { top: { token, p }[][] }[] }` — each layer's top 3 at each position |
| `samples` | `samples.json` | `{ untrained: string, trained: { temperature: number, text: string }[] }` |
| `loss-curve` | `loss-curve.json` | `{ steps: number[], train: number[], val: number[] }` — the recorded run |

Python reads them with `lab.snapshot(id)` from `/learn/snapshots/`; visuals read them from the pack
through `source: "snapshot:<id>[:<selector>]"` (for example `snapshot:attention:2:1` for layer 2,
head 1). Selectors: `attention` takes `<layer>:<head>`, `next-token` takes `<promptIndex>`, `token-map`
takes `trained` | `untrained`, and `positions`/`logit-lens` take none. There is no model file in
`packs/ai/content/` and no `model:` kernel source: `src/learn/viz/spec.ts` rejects the old v7
`model:...` matrix sources (no bundled pack used them; packs ship with the app, PROD-2). Content
authors `snapshot:...` sources.

**Resolver contract (S16 viz build, `src/learn/viz/resolver.ts`):** `resolveSnapshot: (id: string) =>
unknown | undefined` — synchronous, looks up one bundled snapshot by id from the pack's top-level
`snapshots` map (§10.2). `VizRenderer` forwards it to `matrix`, `distribution`, `attention-explorer`, `token-map` and `logit-lens`;
`src/learn/viz/snapshots.ts` shapes a raw snapshot into what `matrix`/`distribution` need for a given
`source` string. Not being a `Promise` is deliberate: unlike the old kernel round-trip, reading the
bundled pack needs no loading state.

### 10.4 Visuals (v8)

The six primitives are unchanged, and `matrix` / `distribution` gain `source: "snapshot:…"`. The bespoke
ids become:

| Id | Shows | Learner controls |
|---|---|---|
| `bpe-stepper` | Merges applied one at a time (existing) | Step |
| `backprop-stepper` | Gradients flowing backwards (existing — now actually used) | Step |
| `attention-explorer` | Real attention per layer and head (existing; now reads `snapshot:attention`) | Layer, head, query token |
| `kv-cache` | The cache growing per step (existing) | Step, play |
| `dot-arrows` | Two 2-D arrows, their angle, and their dot product | Drag either arrow |
| `descent-bowl` | A ball stepping down a bowl-shaped loss | Step size, step |
| `optimizer-race` | Plain gradient descent vs momentum vs Adam on a 2-D surface | Start point, play |
| `rotating-vector` | A 2-D vector rotated by position, as in RoPE | Position slider |
| `moe-router` | Tokens routed to their top-k of many experts, with load per expert | Top-k, tap a token, Balance toggle |
| `latent-cache` | Full keys/values vs one small latent per token, with memory totals | Sequence length |
| `speculative-draft` | A drafter proposes k tokens; the big model accepts a prefix | k, acceptance rate, step |
| `token-map` | ~10–300 tokens in 2-D, reads `snapshot:token-map` | Trained/untrained toggle, hover/tap a token |
| `logit-lens` | Each layer's top guess (and probability) at a position, reads `snapshot:logit-lens` | Position slider |

`token-map` and `logit-lens` are bespoke rather than `matrix`/`distribution` sources because their shape
doesn't fit either primitive (a labelled 2-D scatter, and a positions×layers grid of top-guess+probability
cells) — both take a `resolveSnapshot` prop and no other params.

### 10.5 Checker rules (v8, `python/learn/check_concept.py`)

- **Shape:** the sections in §10.1 are present in order, with the word limits. The Explain total
  (sentence + picture + how + name) is ≤ 180 words.
- **Formulas:** at most one `$$…$$` per page, followed by "In words:". Pages that come before
  `reading-formulas` in path order contain no `$` math at all.
- **Notation gate:** `packs/ai/content/notation.toml` gives each symbol beyond `reading-formulas`
  an owner page, and a page may only use a symbol whose owner is in its transitive `needs`.
- **Abbreviations:** unchanged (`--abbrev`), applied to the new sections.
- **Cards:** ≤ 3.
- **Worked example:** its hidden `python check` block passes.
- **No training, no model:** `Try it` and exercises may not reference `MODEL_DIR`, `load_weights`,
  `load_pretrained`, `tiny-gpt2`, `ref.train(`, `sft.sft(`, or RL training loops. Each `Try it` must
  finish within 1 s under minitorch.
- **Size:** `Try it` ≤ 10 code lines; an exercise solution ≤ 10 lines.

---

## 11. v9 contracts (memory, sandbox, trail)

### 11.1 Cards

`[[cards]]` in `concept.md` gains types and fields:

| type | Extra fields | Graded by |
|---|---|---|
| `name`, `why`, `predict` | — | self |
| `shape` | — | typed answer, exact match after whitespace normalisation |
| `order` | `items = ["…", …]` in the correct order; `front` is the prompt | drag into order, exact match |
| `bug` | `exercise = "<id>"`: an exercise whose starter contains the bug | running its hidden test |
| `picture` | `[cards.viz]`: a §10.4 viz spec (snapshot sources allowed) | self |
| `term` | generated from the glossary, never authored: `direction = "forward" \| "reverse"` | self |

The `card` kind gains `lapses`, `fsrsStability`, `fsrsDifficulty`,
`fsrsState` and `fsrsLastReview`.

Implementation notes (M1–M7 as built):
- A `term` card's `learnRef` is `<concept id>#term:<term>:<direction>`; two per glossary entry, created with the
  concept's other cards when it becomes done.
- FSRS-5 with the published default weights (`src/domain/fsrs.ts`), day-based; per-card dispatch in
  `src/domain/cardScheduling.ts`. A review writes `dueDate` / `intervalDays` / `repetitions`, and
  `lapses` counts every Again.
- The due queue only includes Learn cards whose concept has a study object (`reachedLearnCardsOnly`).
- Recall per card: FSRS retrievability, else `min(1, intervalDays / 21)`; the Path's dot colour is the
  concept's mean recall. A leech is `lapses ≥ 3`.

### 11.2 Page sections

`## Break it` is optional, between `## Try it` and `## Exercises`: 1–2 bullets, each ≤ 25 words.

### 11.3 Kernel protocol additions

```
→ {type:'trace', id, ns, code, maxSteps}   ← {type:'trace-result', id, steps: {line, locals: Record<string, TraceValue>}[], truncated}
   TraceValue = {repr: string, kind: 'number'|'str'|'list'|'dict'|'tensor'|'other', shape?: number[]}
← result messages gain  tensor?: {shape: number[], dtype: string, preview: number[][]}
```

### 11.4 Trail

Trail pages are `phase = 5` steps 28–38 in `curriculum.toml` and use the normal page shape. Code
markers live in `packs/ai/python/multimodal.py` (steps 28–36), `self_supervised.py` (37) and
`scenes3d.py` (38).

## 12. v10 contracts (recaps, trail visuals)

### 12.1 Step recaps

`curriculum.toml` `[[step]]` gains two required strings, `know` (≤ 40 words) and `open` (≤ 20 words), checked by `validateStepRecaps` (`src/learn/domain/packValidation.ts`) during the pack build. The built pack's `PackStep` carries them as `recap: { know, open }` (optional in the type, so an older pack still loads). `stepRecapFor(concepts, steps, id)` (`pathNav.ts`) returns the recap only for the last concept of a step, in path order, plus the next step; `ConceptReadTab` renders it as a "Step N recap" region after The name.

### 12.2 Trail visual ids

`BESPOKE_IDS` adds `patch-grid`, `codebook`, `similarity-grid`, `denoise-2d`, `spectrogram-builder`, `spacetime-patches`, `gridworld`. Their params:

| Id | Params (all optional) |
|---|---|
| `patch-grid` | `size` 4..16, `patch` (divides `size`) |
| `codebook` | `mode` `nearest` \| `residual`; `entries` 2..8 `[x, y]`; `latent` `[x, y]`; `value` −1.5..1.5 |
| `similarity-grid` | `images`, `captions`: 2..4 strings each, same length |
| `denoise-2d` | `guidance` boolean, `scale` 0..8, `nSamples` 4..64 |
| `spectrogram-builder` | `k1`, `k2`: 0..8 cycles per frame |
| `spacetime-patches` | `framesPerBox`, `patch`: 1, 2, 4 or 8 |
| `gridworld` | `mode` `imagine` \| `frames`, `slipAt` 0..4, `start` 0..4 |

All are computed in the browser from `src/learn/viz/multimodalMath.ts`; none needs Python, a snapshot, or a model.

