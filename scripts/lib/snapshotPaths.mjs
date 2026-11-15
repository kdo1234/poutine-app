// The paths whose change a commit must explain with a `Snapshot-Change: <why>` trailer: one list for the commit
// gate (scripts/gate.mjs, through scripts/lib/mergeProof.mjs) and for scripts/dev/cfg-proof.mjs, so the two agree.
const snapshotPathPatterns = [/^shared\/contracts\//u, /(^|\/)__snapshots__\//u, /\.snap$/u, /^tests\/fixtures\/cfg-golden\//u]

/** True for a path whose change must be explained by a `Snapshot-Change:` trailer. */
export function isSnapshotPath(path) {
  return snapshotPathPatterns.some((pattern) => pattern.test(path))
}
