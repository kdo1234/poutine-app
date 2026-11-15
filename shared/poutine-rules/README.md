# Poutine Rules

This package is the shared schema/rules layer for Poutine.

- Vault object shape and storage metadata live in `kinds/*.kind.toml`, not here.
- YAML rule files describe declarative UI/action/filter/save policy.
- `scripts/validate-rules.mjs` validates the files and the supported predicate subset.
- `scripts/generate-rules.mjs` regenerates checked-in artifacts:
  - `docs/navigation-registry.generated.md`
  - `src/domain/quickCaptureRules.generated.ts`
  - `ios/PoutineMobileCore/Sources/PoutineCapture/QuickCaptureRules.generated.swift`
  - `src/domain/mergePolicy.generated.ts` — the field-level merge policy (the kind TOML (field `merge`) and
    settings/*.settings.toml (a vault file)) of the one merge engine: the TS save boundary runs
    it, and the Swift sync resolver runs the same code bundled for JavaScriptCore
    (`npm run merge-bundle:generate`); both run `shared/contracts/merge/`
- `npm run rules:check` validates the rules and fails when any checked-in
  generated artifact is stale.
- `npm test` runs `rules:check` before Vitest so generated-rule drift is caught
  during the normal test path.

Artifact policy:

- Source of truth: `objects/`, `rules/`, fixtures, and the generator scripts. Per-kind actions, panels, previews and navigation are in `kinds/*.kind.toml`, not in `rules/`.
- Checked in: generated rule outputs required by runtime, native shells, or docs.
- Ignored: build products, simulator builds, app bundles, dependency folders,
  caches, and test output.
