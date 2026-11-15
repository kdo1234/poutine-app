import type { ReactNode } from 'react'
import { useReadModel } from '../app/readModel/useReadModel'
import { requestAppCommand } from '../platform/appCommandRequests'
import { TextButton } from './TextButton'

/**
 * The way out of a list whose read failed (SE8): Retry asks the failed reads
 * again; Rebuild Index reads every file of the vault again (the `sync.reindex` command).
 */
export function ReadModelFailedActions(): ReactNode {
  const { cache } = useReadModel()
  return (
    <>
      <TextButton variant="subtle" onClick={() => cache.retryFailed()}>Retry</TextButton>
      <TextButton variant="subtle" onClick={() => requestAppCommand('sync.reindex')}>Rebuild Index</TextButton>
    </>
  )
}
