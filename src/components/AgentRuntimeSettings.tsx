import { useEffect } from 'react'
import { platformApi } from '../platform/platformApi'
import { ComponentFeatureLink } from './ComponentFeatureLink'
import { LoadStateNotice } from './LoadStateNotice'
import { useLatestAsync } from '../app/useLatestAsync'
import { StatusLine } from './FormAtoms'

/**
 * Settings section for the pinned Python runtime sandboxed agents run on
 * (docs/sandboxed-agents-design.md; ownership in docs/ui-component-strategy.md
 * "Sandboxed Agent Runtime Settings"): what agents run on and whether it is
 * installed. Install and Remove live in Settings → Components; the section's
 * Install… opens that row. A status that is loading or failed keeps the section,
 * with Retry (SE7). Renders nothing off desktop.
 */
export function AgentRuntimeSettings() {
  const api = platformApi()
  const available = Boolean(api?.agentRuntimeStatus)
  const { state, retry, set: setStatus } = useLatestAsync(api?.agentRuntimeStatus?.bind(api), [])

  useEffect(() => {
    let generation = 0
    const bridge = platformApi()
    const unsubscribe = bridge?.onComponentsChanged?.(() => {
      const pending = bridge.agentRuntimeStatus?.()
      if (pending === undefined) return
      const mine = generation + 1
      generation = mine
      void (async () => {
        let next: Awaited<typeof pending>
        try {
          next = await pending
        } catch {
          // best-effort: a later runtime-status refresh leaves the status the section already shows
          return
        }
        if (mine !== generation) return
        setStatus(next)
      })()
    })
    return () => {
      generation += 1
      unsubscribe?.()
    }
  }, [setStatus])

  if (!available) return null
  if (state.phase !== 'ready') {
    return (
      <section className="settings-section" aria-label="Sandboxed agents">
        <h2>Sandboxed agents</h2>
        <LoadStateNotice state={state} what="the agent runtime status" onRetry={retry} />
      </section>
    )
  }
  const status = state.value

  return (
    <section className="settings-section" aria-label="Sandboxed agents">
      <div>
        <h2>Sandboxed agents</h2>
        <p>
          The Poutine Agent runs in an isolated sandbox: no network, no files outside a scratch folder,
          and your vault only through its tools. It needs a private Python {status.pythonVersion} runtime with
          numpy, pandas, matplotlib and python-dateutil, downloaded once and checksum-verified.
        </p>
      </div>
      <ComponentFeatureLink
        feature={{ kind: 'agent-runtime' }}
        installedText={`Python ${status.pythonVersion} is installed with ${status.packages.length} packages.`}
      />
      {!status.helperAvailable ? (
        <StatusLine error>
          The sandbox helper is missing from this build, so agents cannot run.
        </StatusLine>
      ) : null}
    </section>
  )
}
