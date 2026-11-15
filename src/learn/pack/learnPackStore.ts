/**
 * Lazily loads the bundled Learn pack (docs/learn-module-design.md §7) with
 * a dynamic `import()` so it lands in its own chunk and is never fetched
 * until a learner opens the Learn panel or a `study` object. A successful
 * load is cached for the app session (the pack is read-only). A rejected
 * load is dropped so Retry tries again.
 */
import { useLatestAsync } from '../../app/useLatestAsync'
import { lazyModule } from '../../domain/lazyModule'
import type { LearnPack } from '../domain/packTypes.ts'

export const loadLearnPack = lazyModule(() => import('./learnPack.generated.json', { with: { type: 'json' } }).then((mod) => (mod as { default: LearnPack }).default))

export interface UseLearnPackResult {
  pack: LearnPack | null
  error: string
  /** Loads the pack again after a failure. A rejected import is not cached. */
  retry: () => void
}

export function useLearnPack(): UseLearnPackResult {
  const { state, retry } = useLatestAsync(loadLearnPack, [])
  if (state.phase === 'ready') return { pack: state.value, error: '', retry }
  if (state.phase === 'unavailable') return { pack: null, error: state.reason, retry }
  return { pack: null, error: '', retry }
}
