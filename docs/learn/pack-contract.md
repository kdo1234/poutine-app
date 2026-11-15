# Learn pack contract

A **pack** is a self-contained course: its text, its teaching code and the data its pages show. The
Poutine app is the **runtime** that installs packs, shows them, runs their code and keeps the
learner's progress. This document is the contract between the two. Anything a pack may rely on is
listed here; anything not listed is an app internal a pack must not depend on.

Today every pack lives in this repo under `packs/` and ships inside the app (a bundled catalog). The
layout is chosen so a pack can move to its own repo later without changing the contract.

## 1. Source layout

```
packs/<id>/
  pack.toml          identity: id, title, description (nothing else; no version number)
  content/           the pack's text
    curriculum.toml  courses, steps and pages (the graph)
    concepts/<id>/concept.md
    glossary.toml  contrasts.toml  abbreviations.toml  notation.toml  replay.toml
    spoken.toml      how listening mode says a formula (docs/learn/listening-mode-design.md)
    rebuilds/*.md    snapshots/*.json    AUTHORING.md (the style guide)
  python/            teaching modules (*.py, discovered automatically), MARKERS.md, tests/
```

`id` is lowercase letters, digits and hyphens, and never changes. Content formats are specified in
`packs/<id>/content/AUTHORING.md` and `docs/learn-module-design.md` §2, §7 and §10.

## 2. What the app provides (the runtime)

- **Python:** On iPhone and iPad, Pyodide with `minitorch` installed as `torch` (`python/learn/minitorch`, its surface in
  `python/learn/TORCH_SUBSET.md`), `numpy`, and `lab` (`python/learn/lab.py`). The pack's modules are
  staged next to them in `/learn/python`, which is on `sys.path`. `torch`, `nn`, `F`, `lab` and
  `SNAPSHOT_DIR` (`/learn/snapshots`, the pack's snapshots, read by `lab.snapshot(id)`) are predefined
  in every exercise namespace. On a Mac, the same pack runs as CPython inside `PoutineSandboxHelper`
  (Settings → Sandboxed Agents), with no Pyodide fallback.
- **Visuals:** the primitives and bespoke ids in `src/learn/viz/spec.ts` (`PRIMITIVES`, `BESPOKE_IDS`).
- **Tools:** `python/learn/check_concept.py` (page rules), `npm run learn:pack:build`, and the link
  and citation checks. Set `LEARN_PACK=<id>` to point them at a pack (default `ai`).

## 3. The built artifact

`npm run learn:pack:build` turns a pack's source into:

- **The pack** (`src/learn/pack/learnPack.generated.json` for the bundled pack): a `manifest` (below)
  plus the parsed courses, steps, pages, glossary, contrasts, rebuilds, replay and snapshots
  (`LearnPack` in `src/learn/domain/packTypes.ts`).
- **The catalog** (`src/learn/pack/learnPackCatalog.generated.json`): the available packs' manifests,
  small enough to load at startup.
- **Runtime files** (`public/learn/`, gitignored): the pack's Python modules and snapshots plus the
  shared runtime, listed in `public/learn/manifest.json` for the kernel to stage.
- **Listening files:** the same command then runs `learn:spoken:build`, which writes the pack's spoken
  text (`src/learn/pack/learnSpoken.generated.json`, using `content/spoken.toml`). `npm run
  learn:audio:build` renders it into `src/learn/pack/learnAudio.manifest.json` and the gitignored
  `public/learn-audio/` (docs/learn/listening-mode-design.md).

**Current limitation: one pack at a time.** `scripts/learn-pack-build.mjs` and the spoken and audio
builds write these fixed paths whichever pack `LEARN_PACK` selects, and the catalog holds only the pack
just built. Building another pack overwrites the `ai` pack's artifacts, and the app treats the first
catalog entry as the bundled pack. Shipping a second pack needs per-pack output paths and a catalog
merged across packs.

### The manifest

```ts
{
  id: string,               // from pack.toml
  title: string,
  description: string,
  schemaVersion: number,    // the artifact format this pack was built with (see §4)
  version: string,          // automatic: the first 12 hex digits of a SHA-256 over everything the pack ships
  requires: {
    viz: string[],          // every visual primitive and bespoke id its pages and cards use
    pythonApi: string[],    // every torch / nn / F / Tensor / lab name its code uses
  },
  stats: { courses: number, pages: number, cards: number },
}
```

## 4. Versioning: nothing to maintain by hand

- **`version`** is a content hash computed by the build. It changes exactly when anything the pack
  ships changes (text, code, snapshots), and never otherwise. Nobody edits it.
- **`requires`** is computed by the build from what the pack actually uses. Nobody edits it.
- **`schemaVersion`** is the version of the artifact *format*, owned by the app's code
  (`PACK_SCHEMA_VERSION` in `src/learn/domain/packContract.ts`), not by content. It changes only when a developer changes
  the shape of the built pack. Content authors never touch it.

The app accepts a pack when its `schemaVersion` is one the app reads, and every `requires` entry is
something the app provides (`packSupport` in `src/learn/domain/packContract.ts`). A pack that
fails is shown in the library as "needs a newer Poutine", with the missing pieces listed.

## 5. Stable ids (the learner's data points at these)

Progress lives in the learner's vault, not in the pack, and refers to the pack only by these ids.
They are permanent: once shipped, never renamed or reused.

| Id | Where | Used by |
|---|---|---|
| Pack id | `pack.toml` | `learnpack` install records |
| Page id | `curriculum.toml` `[[concept]] id` | `study_<page id without hyphens>` objects, every card's `learnRef` |
| Card id | `[[cards]] id` in `concept.md` | `learnRef = "<page>#card:<id>"` |
| Glossary term | `glossary.toml` `term` | `"<page>#term:<term>:<direction>"` |
| Contrast id | `contrasts.toml` `id` | `"<page>#contrast:<id>"` |
| Rebuild id | `rebuilds/<id>.md` | `"<page>#rebuild:<id>"` |
| (page id only) | — | `"<page>#explain"`: the page's one "Explain it back" card, updated in place |

A page renamed on purpose keeps its old id in `aliases`. A review card whose `learnRef` names a
card the page no longer has stays in the vault. Nothing deletes it on load.

## 6. Installing

The app ships a catalog of available packs. A pack is **installed** when the vault holds a
`learnpack` object for it (one per pack; `packId`, `version`, `installedAt`), so installing on one
device installs it on every device that syncs the vault. Learn shows only installed packs; with none
installed it shows the library. Uninstalling removes the `learnpack` object and hides the pack;
progress (`study`, `card`, `learnday` objects) is kept, so reinstalling restores it.

## 7. Moving a pack to its own repo (later)

Move `packs/<id>/` as is. The app then consumes its built artifact (the pack JSON, the catalog entry and
the runtime files) instead of building it, at a pinned `version`. Nothing in this contract changes.
