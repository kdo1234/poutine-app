# File-path link index design

**For maintainer review — nothing built.** This is a proposal. No code, schema or setting changes with it.

Ledger L1875 (FIN-SYNC-2 report): "a file-path link index needs a read-model table, filled from every kind's markdown, replacing `objectIdsByContainedTexts` name matching."

## What it replaces

`objectIdsByContainedTexts` (`src/services/readModel/objectLookups.ts`, op in `src/services/readModel/client/ops.ts`) answers "which objects of this kind show this text in this column". Its only caller is the re-clip cleanup in `electron/browserClipPersistence.ts` (`clipAssetDeletes`). That code asks, for each replaced capture file, whether any note, report or other markdown still shows the file. It passes the file's base name and runs `instr(column, name) > 0` over ten fixed kind/column pairs (`clipAssetLinkColumns`: note body, report body, study notebook, team and project description, transcript, routine prompt, card front and back, source readable text).

Why that is wrong:

- **Substring, not link.** `cat.png` matches `concat.png` and the sentence "I renamed cat.png". A false hit keeps a file forever (harmless but leaks). The real danger is a false miss.
- **Base name, not path.** Two folders can hold `image.png`. A link to `clips/a/image.png` protects `clips/b/image.png` by accident, and a link written as `../clips/b/image%20one.png` (escaped) is missed, so the file is deleted while linked. Data loss, STORE-4.
- **A fixed column list.** A new kind with markdown (KIND-1 adds kinds from a descriptor) is not in `clipAssetLinkColumns` and nobody is told. The list is a second copy of "which columns are markdown".
- **A scan per ask.** Each call is a `LIKE`-style scan of every row of ten tables (a source's text from its FTS table). That cost is paid per delete batch, not once at index time.
- **The answer is only "some object".** The index cannot say which object links a file, so no "used by" list, no rename-safe move and no orphan report can be built on it.

The name-matching op is deleted when the index lands (STORE-6: no second form). Every other use of "which files does this object show" asks the new table.

## The table

One table, `file_links`, next to `object_refs` (`src/services/readModel/objectRefs.ts`, which already holds object-to-object references with the same shape of writer).

| column | type | meaning |
| --- | --- | --- |
| `vault_id` | TEXT NOT NULL | vault scope (READ-4, `vaultScopeSql`) |
| `from_kind` | TEXT NOT NULL | kind of the linking object |
| `from_id` | TEXT NOT NULL | id of the linking object (STORE-12: the file named by its id) |
| `field` | TEXT NOT NULL | schema field the markdown came from (`body`, `notebook`, `front`, ...) |
| `to_path` | TEXT NOT NULL | target, vault-relative with `/`, normalized (see below) |
| `n` | INTEGER NOT NULL | how many links in that field point there |
| `is_image` | INTEGER NOT NULL | 1 for `![..](..)`, 0 for `[..](..)` |

- Primary key: (`vault_id`, `from_id`, `field`, `to_path`). One row per object field and target, so a re-extract of one object is "delete its rows, insert its rows" in one transaction, as `upsertObjectRefRows` does.
- Index `idx_file_links_to_path` on (`vault_id`, `to_path`): the question "who links this file" is a point lookup.
- Rows hold paths only, never text (STORE-1: files stay authoritative; the table is derived and disposable, STORE-7).
- Normalization (one function, shared): percent-decode, resolve `./` and `../` against the linking object's own folder, require the result to stay inside the vault, `/` separators only (the Windows-ready rule, APP-3), store `to_path` as the key (NFC, `toLowerCase`), so a link and a file that differ only in case share a row. Absolute URLs (`https:`, `mailto:`), `#anchors` and `poutine:` object links are not file links; they are skipped. A `?query` or `#fragment` is stripped.

## How each kind's links are extracted

The extractor reads markdown fields, not kinds. The fields come from the schema, not from a hand list (KIND-2):

1. Each kind's schema already marks text fields. Add one declared property, "markdown", on the field (descriptor/schema config, regenerated with `npm run config:generate`, RULE-2). The ten `clipAssetLinkColumns` entries become that marking, and the constant is deleted.
2. `extractFileLinks(kind, record)` (new, a new `fileLinks` module in `src/domain`, pure) loops the marked fields of the record and calls one markdown link scanner: inline links and images, reference definitions (`[x]: path`), and raw HTML `src` / `href` that the note import already admits (`src/components/markdownSafeHtmlImageVisitor.ts` names them). It does not render, and does not run code (SEC-2).
3. A source's readable text lives in the FTS table only; the extractor gets it from the same record the FTS writer gets, so the two stay in step.
4. Typed file fields (a report's attachment, a source's `filePath`) are not markdown. They are listed in the schema as `file` fields and written as rows with the same `to_path`, `field` = the field name, `n` = 1. One table answers both "linked from text" and "attached".

A kind with no marked field writes no rows and needs no code (KIND-1).

## Rebuild and incremental update

Both go through the existing index writer (`src/services/deviceIndex/indexWriter.ts`, with the SQL in `src/services/readModel/`), so no new writer exists.

- **Incremental.** The writer already re-reads a changed object file and upserts its row. In the same transaction it calls `upsertFileLinkRows(target, kind, record)` (delete the object's rows, insert the extracted ones) and, on delete, `deleteFileLinkRows`. This mirrors `upsertObjectRefRows` / `deleteObjectRefRows`. A queue change event (STORE-9) is the only trigger, so STORE-2 holds: the file is written first, the index follows from the file.
- **Full rebuild.** The table is created by the read-model schema list and counted in `deriveReadModelSchemaVersion` (`src/services/readModel/version.ts`). The new table or a changed extractor changes the version, the index is dropped and rebuilt from the vault files at next open (STORE-7). The bulk load uses the writer's batch path (`indexWriter.load.test.ts` applies 40,000 changes in one batch) and writes the rows with the objects.
- **Reader.** `queryObjectIdsLinkingPaths(db, paths)` returns, per path, up to N linking `(kind, id, field)` rows, through `sqlInList` (chunks of 900). The caller in `browserClipPersistence.ts` passes full vault-relative paths, not base names. It stays fail-closed: when the index cannot answer, the file is kept (READ-2, unchanged).
- **Rename and move.** A file moved by Poutine rewrites its linkers by id from this table; that is a later feature, not in scope here.

## Owner boundary

- **READ-4.** All SQL is in a new `fileLinks` module in `src/services/readModel` (new, beside `objectRefs.ts`). No SQL in `electron/`, app or components. The client op is `fileLinkers` in `src/services/readModel/client/ops.ts`, with its dependency entry in `queryDependencies.ts` (all kinds with marked fields). `noBroadScanGuards.test.ts` and `vaultIsolation.test.ts` cover it by construction (every read through `vaultScopeSql`; two vaults with the same path).
- **READ-7.** Electron main reads it through `mainIndexReader` like today's op, not by opening the file.
- **READ-1 / READ-3.** A bounded point lookup replaces a table scan. A delete is still decided from the file's content hash first (READ-3); the index answers only "is it linked".
- **KIND-2.** Which fields are markdown is schema config, not a list in Electron code.
- **STORE-6 / STORE-7.** No old op kept, no migration, no version branch.
- **READ-6.** The device index keeps one owner; this adds a table to it, not a second index.

## iOS parity

The iOS index runs the same TypeScript index bundle (`swift/PoutineIndexCore/.../PoutineIndexBundle.generated.swift`) inside `DeviceIndexOwner` (`ios/PoutinePlugins/.../PoutineDeviceIndex.swift`). The table, extractor and reader are TypeScript in the bundle, so the new table exists on iOS after `npm run generated:fix` regenerates the bundle (RULE-2). There is no Swift SQL to write. What needs a check on the device side:

- the bundle's schema version equals the desktop's (a mismatch already forces a rebuild);
- the iOS write queue commits reach the writer through `observeWriteQueues`, so incremental rows follow;
- the extractor must not use anything JavaScriptCore lacks (it is plain string work; no `URL` global is assumed, the percent-decode and path join are hand written and shared).

A shared fixture file, a new `file-links` cases file under `shared/contracts` (markdown text in, `to_path` rows out), is run by the TypeScript test and by a `DeviceIndexOwner` test, so both platforms prove the same cases (RULE-1).

## Cost on a 6,000-object vault

Estimates, to be measured by the load test below, not facts yet:

- **Index time.** The scanner is one pass over text the writer already holds. Notes of a few KB scan in well under a millisecond each. 6,000 objects add about 1 to 3 seconds to a full rebuild that today takes tens of seconds (rebuild is dominated by file reads, FTS and embeddings queueing).
- **Rows.** Most objects have no file link. Assume 1 link per 5 objects with extra for clips: about 1,500 to 4,000 rows, each ~100 bytes: under 1 MB with the index.
- **Incremental.** One delete and a few inserts per saved object; noise next to the object upsert and FTS update.
- **Read.** A point lookup on (`vault_id`, `to_path`): microseconds, against ten table scans today (a 6,000-row scan of a long text column is milliseconds each, tens of milliseconds for the batch, growing with text size).
- The 40,000-change batch test shows the writer path scales; the new load test uses a 6,000-object fixture with 20% linking objects and asserts both the rebuild delta and a lookup bound.

## Rollout (no compatibility)

One commit chain lands the schema, writer, reader and caller switch together at the tip. On first open after the change the schema version differs, the index rebuilds from the vault files, and the rows fill. Nothing is migrated, nothing reads the old op. Until the rebuild finishes the reader reports "cannot answer" and re-clip cleanup keeps files (READ-2, READ-5). Say so in the commit body: a clean break.

## Units

1. **Link scanner and path normalizer** (a new `fileLinks` module in `src/domain`, shared cases JSON). Tests: `fileLinks.test.ts` over the shared cases (inline, image, reference, HTML src, escaped, `../`, outside-vault, URL, anchor, query); a property test that normalize is idempotent.
2. **Markdown/file field marking in the schema config** and generated output. Tests: `config:check` / `generated:check`; a test that every field the old `clipAssetLinkColumns` listed is marked, and no unmarked text field is scanned.
3. **Table, writer hooks, full rebuild.** a new `fileLinks` module in `src/services/readModel`, schema-list entry, version bump, upsert and delete in the indexer. Tests: `indexer.test.ts` (rows follow a save, a field edit, a delete), `vaultIsolation.test.ts` additions (two vaults, same path), a rebuild test (drop the file, rebuild, same rows), the 6,000-object load test (placed in the slow list if over budget).
4. **Reader op and caller switch**, delete `objectIdsByContainedTexts`, `queryObjectIdsByContainedTexts`, `clipAssetLinkColumns`. Tests: `browserClipPersistence.test.ts` (kept when linked by path; deleted when only a same-named file elsewhere is linked; kept when the index cannot answer), a guard test that the removed names exist nowhere (mutation-checked).
5. **iOS bundle parity.** Regenerate the bundle; a `DeviceIndexOwner` test on the shared cases and the schema version. Run through the offline simulator gate with `scripts/heavy-run.sh`.

Units 1 and 2 are independent. 3 needs both. 4 needs 3. 5 needs 3 and can run beside 4.

## Risks

- **Extractor drift.** If the scanner misses a link form, a linked file is deleted. This is the same risk as today but now one function with shared cases; the fail-safe is that a file edited since capture or hash-mismatched is never deleted (unchanged).
- **Index lag.** After a save, the row appears when the writer commits. Cleanup must run after the queue drains, as the READ-3 revision check already forces; a stale "not linked" is caught by the file revision on the delete op.
- **Path normalization edge cases** (case-insensitive file systems, Unicode normalization forms, a trailing space). Decided (maintainer): path comparison is case-insensitive on every platform; the key is the path after NFC, case-folded with `toLowerCase`, and `to_path` stores that key (decided again 2026-11-09 in unit 3: the lookup is then a plain equality on the indexed column). Shared cases, including case variants: `shared/contracts/file-links/cases.json`.
- **Schema marking cost.** Marking every markdown field touches the kind descriptors and the generator. If this grows, unit 2 can start with the ten known fields and generalize later.
- **Rebuild time on large vaults** grows by the scan; bounded by the cost estimate above and measured by unit 3's load test.
- **Scope creep** toward rename-safe moves and orphan reports. They are not in these units.
