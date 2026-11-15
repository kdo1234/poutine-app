/**
 * Runs the iOS speech-journal recovery (E2, src/app/speechJournalRecovery.ts)
 * once the vault is ready and again whenever the app returns to the
 * foreground (`poutineAppForeground`), so finals journaled while the web view
 * was suspended or killed land in their transcript. One run at a time.
 */
import { useInsertionEffect, useEffect, useRef } from 'react'
import { logRuntimeError } from '../services/logger'
import { platformApi } from '../platform/platformApi'
import { recoverSpeechJournal, type SpeechJournalRecoveryDeps } from './speechJournalRecovery'

export type SpeechJournalRecoveryOptions = {
  enabled: boolean
} & Pick<SpeechJournalRecoveryDeps, 'transcript' | 'commit' | 'busy'>

export function useSpeechJournalRecovery(options: SpeechJournalRecoveryOptions) {
  const latest = useRef(options)
  useInsertionEffect(() => { latest.current = options })
  const running = useRef(false)

  useEffect(() => {
    if (!options.enabled) return undefined
    const run = () => {
      const api = platformApi()
      const pending = api?.pendingSpeechJournal
      const acknowledge = api?.acknowledgeSpeechJournal
      if (running.current || !pending || !acknowledge) return
      running.current = true
      void recoverSpeechJournal({
        pending: () => pending.call(api),
        acknowledge: (recordingId, throughIndex) => acknowledge.call(api, recordingId, throughIndex),
        transcript: (ownerId) => latest.current.transcript(ownerId),
        commit: (ownerId, segment) => latest.current.commit(ownerId, segment),
        busy: (recordingId) => latest.current.busy?.(recordingId) ?? false,
      })
        .catch((error: unknown) => { logRuntimeError('speech.journal_recovery_failed', error) })
        .finally(() => { running.current = false })
    }
    run()
    window.addEventListener('poutineAppForeground', run)
    return () => window.removeEventListener('poutineAppForeground', run)
  }, [options.enabled])
}
