import type { TaskEvalViewerTab } from '../app/types'
import { fnv1a32 } from '../domain/fnv1a'
import { pathBaseName } from '../domain/vaultPathIdentity'

/**
 * Eval panel ids and labels, used by the always-loaded workspace shell (panel titles,
 * openers, lifecycle). Split from taskEvalFiles.ts so the eval file parsers and
 * validators stay out of the startup chunk (tests/perf/bundleBudget.perf.test.ts).
 */
export function evalFileName(path: string) {
  return pathBaseName(path)
}

export function evalPanelKindLabel(kind: TaskEvalViewerTab) {
  if (kind === 'test-gen') return 'Pairs'
  if (kind === 'pairs') return 'Pairs'
  if (kind === 'model-comparison') return 'Model Comparison'
  return 'Eval'
}

function stablePathHash(value: string) {
  return fnv1a32(value).toString(36)
}

export function evalPanelId(kind: TaskEvalViewerTab, filePath?: string) {
  const suffix = filePath ? `${evalFileName(filePath).replace(/[^a-zA-Z0-9._-]+/g, '_')}-${stablePathHash(filePath)}` : 'new'
  return `eval:${kind}:${suffix}`
}
