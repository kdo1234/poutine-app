# Authoring guide for `packs/ai/content/concepts/`

Distilled from writing `softmax` (S8), the template-setting concept. Read `docs/learn-module-design.md`
§10 (the v8 page shape and checker rules) and §3 first — this is a style guide, not a contract;
contracts win on conflict. `python/learn/check_concept.py` enforces the contract.

## Voice

Second person, present tense, short sentences. Write for a software engineer reading on a phone:
one idea per paragraph, no paragraph over ~4 lines. Prefer a concrete tensor shape or code
identifier over an abstract description ("`scores: (B, n_head, T, T)`", not "a 4-D tensor").
Never say "obviously" or "simply." Analogies are fine; unexplained jargon is not.

## Length targets

The checker's limits (design doc §10.5): `## In one sentence` ≤ 25 words, `## Picture it` ≤ 50,
`## How it works` ≤ 120, `## The name` ≤ 40, and those four together ≤ 180. If you need more, the
concept is probably two concepts.

- **Formulas:** at most one `$$…$$` per page, followed by a paragraph starting "In words:"; shapes
  annotated. Pages before `reading-formulas` in path order use no `$` math at all.
- **Cards:** at most 3.
- **Exercises:** optional, but every concept with `kind = "project"` needs ≥1. A solution is ≤ 10 lines.

## Prerequisites and forward pointers (just-in-time rule)

Only use vocabulary the learner already has, per path order (`curriculum.toml`) — check the concept's
position and everything it `needs` (transitively) before writing a word. Never explain a later
concept to motivate this one. A forward reference is one sentence, phrased as a preview, never
load-bearing for understanding the current concept: *"you'll see softmax again when ..."*, not
*"this generalizes to cross-entropy, which is ..."*. If you catch yourself needing more than one
sentence to gesture at a later concept, cut it.

## Picking the code marker(s)

Default `code = [<concept id>]`. Check `packs/ai/python/MARKERS.md` for the exact marker id, file
and line — don't assume the concept id matches; some concepts share a region (e.g. `dot-product` and `matmul`
both point inside the same `scaled-dot-product-attention` block) or have none (pure-math
concepts: set `code = []` and say so in Explain, don't force a code example that isn't there).

## Card mix by concept type

Pick at most three from the mix for the concept's type:

- **math** (e.g. softmax, entropy, gradient): fact (who/when) + name (why this name) + formula
  cloze + shape drill + order/pipeline card if it's a step in a larger computation.
- **pytorch** (e.g. `view`/`transpose`, `nn.Module`): shape drills dominate (2–3); one `code`
  card exercising the exact op.
- **model** (e.g. attention, LayerNorm, MLP block): order/pipeline card for where it sits in
  the forward pass, plus a shape card on its input/output tensors.
- **training** (e.g. AdamW, gradient clipping): fact/name card on the paper, formula card on
  the update rule, no shape card if there isn't a tensor-shape question worth asking.
- **inference** (e.g. top-k, temperature): `predict` card ("what happens as X -> 0/∞") pairs
  well with a `code` exercise.
- **project** (e.g. micrograd, train-a-tiny-GPT-2): fewer flash cards, exercises carry the
  concept; at least one exercise, done = all tests pass.

## Exercise rules

- Only use ops in `python/learn/TORCH_SUBSET.md`. Before using anything not listed, grep the
  file — don't assume real torch's surface is available in the Pyodide runtime (minitorch).
- Starter body is `...` (bare ellipsis) unless partial scaffolding genuinely helps; a bare
  `...` returns `None`, which reliably fails any assertion against real output — that's the
  standard "fails on starter" mechanism, don't over-engineer it.
- Test blocks must include an edge case, not just the happy path (overflow, a masked `-inf`,
  an empty batch, a boundary index) — see `stable-softmax`'s `-inf` row.
- Verify mechanically every time (see checklist below). Do not eyeball solution code and assume
  it passes.

### Ops beyond `gpt2_reference.py`

The subset was first derived from `packs/ai/python/gpt2_reference.py` alone, which never hand-rolls a
formula. Writing `softmax` and `tensor` found the gaps (`torch.exp`, `Tensor.sum`/`Tensor.max` with
`dim=`, reading `t.dtype`, and the test-only `torch.allclose`/`torch.equal`); all of them are now in
`TORCH_SUBSET.md`'s "Exercise extension". Test blocks run under minitorch too (`check_concept.py
--minitorch`), so the same rule applies to them. Any exercise that hand-implements a formula can hit
a missing op: check the subset before committing to an exercise design, and flag a missing op here
rather than silently substituting a workaround.

## Viz selection guidance

- `distribution`: any concept whose output is "weights/probabilities over labeled things"
  (softmax, temperature, sampling, cross-entropy). Prefer labels the learner can reason about
  concretely — earlier tokens in a short sentence for attention-stage concepts, vocabulary
  words only once the learner has reached the inference/sampling steps. Add `controls` only
  for the knob the concept is actually about (don't add `temperature` to a concept that isn't).
- `matrix`: embeddings, attention maps, masks, raw weight matrices — anything better read as
  a grid than a bar chart. Use `source: "model:..."` over inline `data` whenever the real model
  has the tensor, so the viz is honest.
- `shape`: tensor-mechanics concepts (broadcasting, view/transpose, reductions) — the point is
  the shape transformation, not the values.
- `line`: pure functions of one variable (exp, GELU, LR schedule) and loss/metric curves.
- `graph`: anything about the computational graph or backprop specifically.
- `tokens`: tokenization and generation-loop concepts.
- If nothing fits, that's a signal to raise a design-doc change, not to force a primitive.

## Citation rules

- Never invent a title, venue, year, DOI, or URL. If you're not certain of a field from your
  own knowledge or the source material you were given, leave it blank and add a same-line
  comment: `doi = ""       # VERIFY: <what's uncertain and why>`.
- `year` and `venue` in `[paper]` are about the *paper*, not the concept's first appearance —
  `roots` is where you put deeper history (e.g. softmax's paper is 1990; its physics roots are
  a century older, and that century belongs in `roots`, not `[paper]`).
- Prefer exact wording you were explicitly given (task brief, existing docs) over your own
  paraphrase of a title — copy it verbatim.

## Stable card ids

Every `[[cards]]` entry has an `id` (kebab-case, unique on its page), e.g. `id = "why-subtract-max"`.
Review cards in the vault point at it (`<concept id>#card:<id>`), so an id is permanent: edit the card's text
freely, reorder cards freely, but never rename or reuse an id. Deleting a card (or changing its id)
discards everyone's review history for it.

## Pre-submit checklist

1. Frontmatter validates against §10.1 (fields present, `review = "draft"` for a new page, card `type`s from
   the enum, every `code` card's `exercise` exists in the body).
2. Every marker in `code = [...]` exists in one of the pack's modules in `packs/ai/python/` (check `MARKERS.md`).
3. Section word counts in range; no vocabulary from later in the path (check `curriculum.toml` order).
4. Math: one display formula at most, followed by "In words:"; shapes annotated; KaTeX delimiters
   (`$…$`, `$$…$$`) balanced.
5. **Mechanically run every exercise** — the checker runs each starter + test (must fail), each
   solution + test (must pass), the worked example's `python check` block and `## Try it`, under real
   torch and then under minitorch:
   ```
   .venv-torch/bin/python python/learn/check_concept.py <ids>
   .venv-torch/bin/python python/learn/check_concept.py <ids> --minitorch
   ```
   Don't skip this because the code "looks right." `--all` checks every page plus the rebuilds,
   `--abbrev` the abbreviations. No npm script wraps the checker.
6. Once wired into the app: `npx vitest run src/learn`, `npm run learn:pack:build`, `npm test` —
   run whichever apply to your change.

## Kernel-provided names (do not assign)
Every exercise namespace already has `torch`, `nn`, `F`, `lab` and `SNAPSHOT_DIR` defined, and the pack's
modules (`packs/ai/python/`, staged as `/learn/python` in the app) are on `sys.path` (`import gpt2_reference as ref`).
Never assign `SNAPSHOT_DIR`: the app points it at `/learn/snapshots` and `check_concept.py` at
`packs/ai/content/snapshots/`. There is no `MODEL_DIR` or `DATA_DIR` any more (the course ships no model), and the
checker rejects code that references `MODEL_DIR`. Verify with both `check_concept.py <ids>` and
`check_concept.py <ids> --minitorch`.

## `## Try it` (seeds the concept's notebook)

Every concept needs a `## Try it` section holding ONE ```python block. It seeds "Your notebook" on the
Run tab, so it must be **about this concept specifically** — never a generic import. Rules:

- **Runnable as-is**, top to bottom, in a fresh namespace where the names above already exist.
- **At most 10 code lines**, and fast: the checker fails a Try it that takes 1 s or more under
  minitorch. No training and no model.
- **Print or show something**: `print(...)` for values and shapes, `lab.show(t)` for a tensor,
  `lab.plot(...)` for a curve, `lab.attn(w, tokens)` for attention.
- **Invite a change**: prefer a small loop or a couple of contrasting values (a temperature sweep, a
  masked vs unmasked row) over a single static call, so the learner has an obvious knob to turn.
- **Use a snapshot** (`lab.snapshot(id)`, the recorded data in `packs/ai/content/snapshots/`) when the
  concept is about a trained model; keep it to plain tensors when the concept is a standalone idea (dot
  product, entropy, a derivative).
- Verify with `check_concept.py <id>` **and** `check_concept.py <id> --minitorch`; the checker runs
  the snippet and fails the concept if it errors.

See `concepts/softmax/concept.md` for the reference example.

## Abbreviations

Spell an abbreviation out the first time it appears, in the author's voice — a parenthetical or an
inline gloss, never a glossary block. That includes code identifiers whose letters mean something
(`wte`, `wpe`, `c_fc`, `ln_f`, `n_embd`), where you say both what the letters stand for and what the
thing does. Record every abbreviation in `packs/ai/content/abbreviations.toml`;
`check_concept.py --abbrev` walks the concepts in path order and fails if the first user of one
doesn't spell it out.

Also explain the *word* when a concept's name is itself the jargon (why "embedding", why "soft" in
softmax, why "logit"): the `name` frontmatter carries the short version for the chip, and the Explain
section should make the same point in prose where it lands naturally.

## Review states

- `draft`: written, passes the checker.
- `checked`: also passed a beginner read-through (docs/learn/archive/PLAN.md §17 item 1): read as someone who knows only
  arithmetic and the earlier pages, with every word or symbol used before it's explained, skipped step,
  broken analogy or hard sentence fixed within the limits. All 75 path pages were read this way on 2026-09-25.
- `approved`: a person has read it and signed off.

## Common mistake (`[mistake]`, PLAN.md §17 item 3)

Every page has one, right after `[pretest]`:

```toml
[mistake]
wrong = "Softmax just picks the highest score."            # ≤ 20 words, as a beginner would believe it
right = "It gives every score a share of 1; the highest gets the biggest share, but 'rug' still gets some."  # ≤ 25 words
```

A misconception people really form about this idea, not a straw man and not a restatement of a card.

## Outside explainers (`[[explainers]]`, PLAN.md §20)

Every page lists the 1–3 best-known outside explainers of its concept, shown under "Learn more elsewhere".
Put them at the end of the frontmatter, after the cards:

```toml
[[explainers]]
title = "Attention in transformers, step-by-step"   # the piece's real title
by = "3Blue1Brown"                                  # author or organisation
url = "https://www.youtube.com/watch?v=eMlx5fFNoYc" # https; a section anchor or timestamp when only part fits
kind = "video"                                      # video | article | interactive | course | docs | code
note = "Animates queries and keys as arrows lining up." # ≤ 18 words: what it does especially well
```

Pick the best, not the most: specific to the concept, free, from a stable, well-known source. Never guess a
URL. `npm run learn:explainers:check` loads each link (YouTube through oEmbed) and caches the result in
`.explainer-cache.json`; `--refresh` re-checks everything.

## Pack-level files (PLAN.md §17)

- `contrasts.toml`: "What's the difference?" pairs. `pages` lists 1–2 page ids, the question ends in "?", the
  answer is at most 30 words. Both pages show the pair under "Don't confuse"; the later page owns its card.
- `rebuilds/<id>.md`: "Rebuild from memory" tasks at the end of a phase. Frontmatter `id` (= file name, not an
  exercise id), `phase`, `title`, `pages`, 1–3 `hints` (≤ 30 words); then the task (≤ 70 words) and
  ```python / ```python solution / ```python test blocks. `check_concept.py --rebuilds` (also run by `--all`)
  requires the blank starter to fail and the solution to pass, under torch and `--minitorch`. Check that
  typical wrong answers fail too (a missing mask, a forgotten `zero_grad()`).
- `replay.toml`: "Replay the sentence" on the Map, one `[[step]]` per pipeline station in order: `shows`
  (≤ 12 words) and `says` (≤ 35 words), using the running example's numbers as the pages do.
- `spoken.toml`: how listening mode says a formula, when the automatic reading is clumsy. One `[[math]]` per
  expression: `tex` exactly as written between the `$` signs, `say` in plain words. After editing a page's math,
  run `npm run learn:pack:build` (it also rebuilds the spoken text) and read the page's sentences in
  `src/learn/pack/learnSpoken.generated.json`. See docs/learn/listening-mode-design.md, "Spoken overrides".


## Three courses (PLAN.md §21)

`curriculum.toml` lists three `[[course]]`s in path order: **models** (how AI models work: data structures,
algorithms, math), **hardware** (GPUs, CUDA, Nvidia's line-up, many-chip training, TPUs, Trainium), and
**software** (the libraries and services AI apps are built on). Each `[[step]]` names its `course`; a page
belongs to the course of the step that first uses it. Hardware steps are numbered from 100 and phases from 11,
software from 200 and 21; the app shows each course from step 0 and phase 1. A page may `need` pages of an
earlier course (the learner can open them), never of a later one.

- Running examples: models — "the cat sat on the" → "mat". Hardware — GPT-2 small (124M parameters) running
  and training on "the cat sat on the", e.g. the MLP's (1024 × 768) @ (768 × 3072) matrix multiply. Software —
  a support bot that answers "What's the refund policy?" from company docs as a typed `Answer(text, sources)`.
- Product facts (chip specs, library APIs, service features) change fast: check each against the official docs
  when writing, and say "as of <month year>" for anything that will date.

### `[source]` instead of `[paper]`

A page about a product with no paper (a library, a cloud service, a chip) cites its official docs:

```toml
[source]
title = "Pydantic documentation: Models"
by = "Pydantic"
url = "https://docs.pydantic.dev/latest/concepts/models/"
year = 2025
```

`npm run learn:explainers:check` loads the link. Use `[paper]` whenever a real paper exists.

### `## Real code` (optional)

Between `## The name` and `## Try it`: at most 40 words of prose and one or two fenced blocks (≤ 25 code lines in
all) of real library code — Pydantic, LangChain, a CUDA kernel — shown but never run, because the in-app Python
can't install those libraries or reach the network. It must match the library's current docs exactly (imports,
names, arguments). The Worked example and Try it stay runnable: they use a small offline re-implementation of
the same idea from the page's reference module.
