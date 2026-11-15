/**
 * Shared resolver contract for viz primitives/components (see
 * docs/learn-module-design.md §10.3/§10.4).
 *
 * `resolveSnapshot` (v8) looks up a bundled, precomputed snapshot by id
 * (`docs/learn-module-design.md` §10.3) from the built pack's `snapshots`
 * map — synchronous, and needs no kernel at all. `matrix`, `distribution`
 * and `attention-explorer` accept a `source: "snapshot:<id>[:<selector>]"`
 * built on top of it (parsing lives in `snapshots.ts`). The v7 kernel
 * resolver for `"model:..."` sources is gone (PROD-2: no bundled pack used it).
 */

export interface ResolvedMatrix {
  data: number[][]
  rowLabels?: string[]
  colLabels?: string[]
}

/**
 * Resolves a bundled snapshot (§10.3) by id, e.g. `"attention"` or
 * `"token-map"`. Synchronous and returns `undefined` when the snapshot isn't
 * available (not yet staged, or an unknown id) — callers show a placeholder
 * rather than a loading state, since there's no kernel round-trip to wait
 * on. The UI lane wires this to the built pack's `snapshots` map.
 */
export type ResolveSnapshot = (id: string) => unknown
