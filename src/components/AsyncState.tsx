import type { ReactNode } from 'react'
import type { LatestAsync } from '../app/useLatestAsync'
import { LoadStateNotice } from './LoadStateNotice'

type AsyncStateProps<T> = {
  /** The `useLatestAsync` load: its state, and Retry for the unavailable notice. */
  load: Pick<LatestAsync<T>, 'state' | 'retry'>
  /** Names the thing in running text ("the MCP server list"). */
  what: string
  /** True when the ready value has nothing to show; `empty` is shown then. */
  isEmpty?: (value: T) => boolean
  /** The `EmptyState` for an empty ready value. */
  empty?: ReactNode
  children: (value: T) => ReactNode
}

/**
 * The one render helper for a load a panel shows (#8, SE5/SE6/SE7): `LoadStateNotice` while the
 * load is not ready (loading, or unavailable with Retry), the caller's `empty` for an empty
 * value, and otherwise `children(value)`. Panels compose it instead of hand-rolling the branches.
 */
export function AsyncState<T>({ load, what, isEmpty, empty, children }: AsyncStateProps<T>): ReactNode {
  const { state, retry } = load
  if (state.phase !== 'ready') return <LoadStateNotice state={state} what={what} onRetry={() => retry()} />
  if (empty !== undefined && isEmpty?.(state.value)) return empty
  return children(state.value)
}
