// What a kind's record layer implements (KIND-2). It lives in the domain, not src/app, because the
// merge and index bundles run it and the domain may not import the app layer.

/** A kind's record rules beyond its schema fields. */
export type RecordHooks = {
  /** Fix invariants of the kind's own fields on a normalized record (person contact fields; a task's status before a checkbox check). */
  recordNormalize?: (record: Record<string, unknown>) => Record<string, unknown>
}
