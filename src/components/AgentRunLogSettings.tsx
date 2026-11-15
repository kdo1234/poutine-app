import { useEffect, useState } from 'react'
import { agentRunRowModel, type AgentRunRowModel } from '../app/agentRunLogModel'
import { cx } from '../app/uiText'
import type { AgentRunLogEntry } from '../domain/agentRunLog'
import { platformApi } from '../platform/platformApi'
import { AgentRunRevertAction } from './AgentRunRevertAction'
import { Pill, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'
import { errorMessageOr } from '../domain/errors.ts'

const visibleRuns = 20

function AgentRunRow({ row, vaultPath }: { row: AgentRunRowModel; vaultPath: string }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <li className="mlx-model-row agent-run-row">
      <div className="mlx-model-info">
        <strong className="mlx-model-name">{row.title}</strong>
        <span className="on-device-model-pills">
          {row.pills.map((pill) => (
            <Pill key={pill} className={cx('on-device-model-pill', row.failed && pill === row.pills[0] && 'is-error')}>{pill}</Pill>
          ))}
        </span>
        <small className="mlx-model-id">{row.meta}</small>
        <p className="agent-run-prompt">{row.prompt}</p>
        {row.error ? <StatusLine error>{row.error}</StatusLine> : null}
        {row.commitError ? <StatusLine error>{row.commitError}</StatusLine> : null}
        {expanded ? (
          <div className="agent-run-details">
            {row.result ? <p className="agent-run-result">{row.result}</p> : null}
            <small className="mlx-model-id">Tool calls ({row.toolCallLines.length})</small>
            {row.toolCallLines.length > 0 ? (
              <ul className="agent-run-lines" aria-label="Tool calls">
                {row.toolCallLines.map((line, index) => <li key={index}><code>{line}</code></li>)}
              </ul>
            ) : null}
            <small className="mlx-model-id">Files changed ({row.fileLines.length})</small>
            {row.fileLines.length > 0 ? (
              <ul className="agent-run-lines" aria-label="Files changed">
                {row.fileLines.map((line) => <li key={line}><code>{line}</code></li>)}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="mlx-model-actions">
        <TextButton variant="subtle" onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Hide details' : 'Show details'}
        </TextButton>
        {row.revision ? <AgentRunRevertAction vaultPath={vaultPath} revision={row.revision} /> : null}
      </div>
    </li>
  )
}

/**
 * Settings → Sandboxed Agents → Agent runs (A2; ownership in
 * docs/ui-component-strategy.md "Sandboxed Agent Runtime Settings"): the
 * vault's run log — prompt, outcome, duration, models, tool calls, files
 * changed and the run's commit — newest first, with a revert of that run.
 * Main writes one entry per finished run (device-local
 * `.poutine/agent-runs.jsonl`) and broadcasts it, so the list refreshes by
 * itself. Renders nothing off desktop or without a vault.
 */
export function AgentRunLogSettings({ vaultPath }: { vaultPath: string }) {
  const api = platformApi()
  const available = Boolean(api?.agentRunLog) && Boolean(vaultPath)
  const [entries, setEntries] = useState<AgentRunLogEntry[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const bridge = platformApi()
    if (!bridge?.agentRunLog || !vaultPath) return undefined
    let cancelled = false
    const load = () => {
      const pending = bridge.agentRunLog?.(vaultPath)
      if (pending !== undefined) void (async () => {
        try {
          const next = await pending
          if (!cancelled) {
            setEntries(next)
            setError('')
          }
        } catch (caught: unknown) {
          if (!cancelled) setError(errorMessageOr(caught, 'Unable to read the run log.'))
        }
      })()
    }
    load()
    const unsubscribe = bridge.onAgentRunLogged?.((event) => {
      if (event.root === vaultPath) load()
    })
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [vaultPath])

  if (!available) return null

  return (
    <section className="settings-section" aria-label="Agent runs">
      <div>
        <h2>Agent runs</h2>
        <p>
          Each run of the Poutine Agent — from chat or a schedule — is saved as one commit in this vault.
          Revert a run to put every file it changed back the way it was; if you edited one of those files
          since, the revert stops instead of overwriting your edit.
        </p>
      </div>
      {error ? <StatusLine error>{error}</StatusLine> : null}
      {entries && entries.length === 0 ? <small className="settings-muted">No agent runs in this vault yet.</small> : null}
      {entries && entries.length > 0 ? (
        <ol className="mlx-model-list agent-run-list" aria-label="Agent runs">
          {entries.slice(0, visibleRuns).map((entry) => (
            <AgentRunRow key={entry.runId} row={agentRunRowModel(entry)} vaultPath={vaultPath} />
          ))}
        </ol>
      ) : null}
    </section>
  )
}
