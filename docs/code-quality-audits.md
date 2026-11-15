# Code Quality Audits

The re-run list for quality and duplication checks this page does not already command is [horizontal-checks.md](horizontal-checks.md). The commands below stay here.

Poutine uses layered checks instead of relying on one broad static-analysis tool.

Every `npm run` script named below exists in `package.json`. Of the scripts
below, `lint:typechecked:strict` and `concern-owners:check` are part of `npm test`.
The rest are on-demand audits. The jscpd percentage is also enforced from `npm test`
by `src/tests/principleRatchets.test.ts`.

## Dead Code

- `npm run knip`
- `npm run dead-code:audit`

Use Knip for unused files, exports, dependencies, scripts, and types. ESLint only catches local unused symbols; Knip is the repository-level dead-code pass.

## Dependency Graph

- `npm run deps:audit`
- `npm run deps:graph`

Dependency Cruiser checks import graph health. Current graph findings are warning-first so existing cycles can be audited and removed deliberately. Cycle warnings (type-only edges excluded) and the layer warnings (`domain-not-above`, `services-not-ui`, `platform-not-app`) are pinned by the `import-cycles` and `layer-violations` ratchets. `npm run deps:audit` is part of `scripts/ci.mjs` repo-checks. Resolution failures and undeclared external packages are errors. Imports of `lexical`, `@lexical/link`, `@lexical/list`, `@types/mdast`, `playwright`, and `@electron/asar` are already in the installed tree and are excluded from that error. Any other undeclared package still fails the audit.

Primary risks this catches:

- circular imports that make initialization order hard to reason about
- orphan modules that may be dead code
- stale imports after refactors
- package imports missing from `package.json`

## Duplication

- `npm run duplication:audit` (runs both of the following)
- `npm run duplication:text` — jscpd over code, Swift, JSON, and YAML (`.jscpd.json`, minLines 5, minTokens 50; markdown is omitted). It exits non-zero when the clone percentage exceeds the `threshold` in that config (1.48). `src/tests/principleRatchets.test.ts` pins the measured percentage and clone count, and fails when one file gains more than 4 duplicated lines over `config/duplication-baseline.json`.
- `npm run concern-owners:check` — `scripts/check-concern-owners.mjs` fails when a production file newly matches a concern, or a pinned file's hit count rises. A fall is a note, not a failure. The checker is the list of concerns; the notes are in [concern-owners.md](architecture/concern-owners.md). Pins live in `config/concern-owner-allowlist.json`. The vault filesystem owner is `electron/atomicWrite.ts`.
- `npm run duplication:shapes` — `scripts/audit-repeated-object-shapes.mjs` lists object-literal shapes repeated across files and writes `duplication-reports/object-shapes.md`

## Race-Prone Patterns

- `npm run race:audit`
- `npm run race:audit:all`
- `npm run race:audit:json`
- `npm run race:check`

The race audit is intentionally repo-specific. It flags patterns that deserve review in Poutine:

- async boundaries around persistence, native bridge, Git, SQLite, or vault writes
- fire-and-forget persistence/native/IO work
- async React effects that set state without a visible cancellation/generation/abort guard

`race:audit` scans production source by default. It skips a fixed list of large files (`dedupPendingFiles` in `scripts/audit-race-patterns.mjs`) that were reserved for the deduplication remediation. Run `node scripts/audit-race-patterns.mjs --include-dedup-pending` to include those files. `race:audit:all` includes tests and fixtures. `race:check` exits nonzero on findings and should only be used once the warning backlog is triaged or allowlisted.

## Type-Aware Async Lint

- `npm run lint:typechecked:strict`
- `npm run lint:typechecked:audit`
- `npm run lint:typechecked`

Type-aware ESLint is split into a blocking strict tier and a full-repo audit tier.

`lint:typechecked:strict` is part of `npm test`. It covers production TypeScript in `src/` and `electron/`, excluding test files and test helpers. It blocks on the first low-noise typed async rules:

- `@typescript-eslint/no-floating-promises`
- `@typescript-eslint/no-misused-promises`
- `@typescript-eslint/await-thenable`
- `@typescript-eslint/require-await`
- `@typescript-eslint/no-unsafe-argument`
- `@typescript-eslint/no-unsafe-assignment`
- `@typescript-eslint/no-unsafe-call`
- `@typescript-eslint/no-unsafe-member-access`
- `@typescript-eslint/no-unsafe-return`

The strict `no-misused-promises` policy checks async callbacks passed as function arguments, returned from functions, and assigned to typed properties or variables. JSX attributes remain deferred so ordinary React event-handler wiring can be handled separately from production data/service callback contracts.

`lint:typechecked:audit` is the full-repo type-aware pass. It covers app, Electron, config files, and Playwright tests through explicit TypeScript project ownership. It is allowed to fail. It is not part of `npm test`. `npm run lint:typechecked` is an alias for the audit tier.

Promote additional rules or file areas from audit to strict only after that scope is clean. `restrict-template-expressions` should be added only with explicit allowed primitive options. The five `no-unsafe-*` rules above are errors in this tier. Test files stay excluded, so a test mock typed as `any` is not a strict-tier hit.
