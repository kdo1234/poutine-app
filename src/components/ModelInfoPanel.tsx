import { formatBytes, formatDuration, formatPercent } from '../domain/appLocale'
import { taskEvalModelResults } from '../domain/onDeviceModels'
import type { OllamaModelInventory } from '../services/ai'

function formatModelBytes(value: number | undefined) {
  if (!value || !Number.isFinite(value)) return 'Unknown'
  return formatBytes(value)
}

export type ModelInfoPanelProps = {
  ollamaInventory: OllamaModelInventory | null
}

export function ModelInfoPanel({ ollamaInventory }: ModelInfoPanelProps) {
  const modelInfoRows = taskEvalModelResults().filter((row) => !ollamaInventory
    || ollamaInventory.installed.some((item) => item.name === row.model || item.model === row.model)
    || ollamaInventory.loaded.some((item) => item.name === row.model || item.model === row.model))
  return (
    <section className="screen-content settings-content model-info-content">
      <section className="settings-section settings-model-info-section">
        {/* Focusable so the table (and the panel it scrolls) can be scrolled from the keyboard: it has no other focusable content. */}
        <div className="schema-table-wrap model-info-table-wrap" role="region" aria-label="Model evaluation results" tabIndex={0}>
          <table className="schema-table model-info-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Metrics</th>
                <th>Field accuracy</th>
                <th>Memory</th>
              </tr>
            </thead>
            <tbody>
              {modelInfoRows.map((row) => {
                const installed = ollamaInventory?.installed.find((item) => item.name === row.model || item.model === row.model)
                const loaded = ollamaInventory?.loaded.find((item) => item.name === row.model || item.model === row.model)
                return (
                  <tr key={row.model}>
                    <td>
                      <span className="model-info-model-cell">
                        <strong>{row.model}</strong>
                        <small>{loaded ? 'Loaded' : installed ? 'Installed' : 'Inventory not checked'}</small>
                      </span>
                    </td>
                    <td>
                      <span className="model-info-field-metrics model-info-metrics-cell">
                        <span><strong>Case avg</strong> {formatPercent(row.accuracy, 1, 'scaled')}</span>
                        <span><strong>Precision</strong> {formatPercent(row.precision, 1, 'scaled')}</span>
                        <span><strong>Recall</strong> {formatPercent(row.recall, 1, 'scaled')}</span>
                        <span><strong>F1</strong> {formatPercent(row.f1, 1, 'scaled')}</span>
                        <span><strong>Total time</strong> {formatDuration(row.durationMs)}</span>
                      </span>
                    </td>
                    <td>
                      <span className="model-info-field-metrics">
                        <span>Title {formatPercent(row.fieldAccuracy.title, 1, 'scaled')}</span>
                        <span>Assignees {formatPercent(row.fieldAccuracy.assignees, 1, 'scaled')}</span>
                        <span>Due {formatPercent(row.fieldAccuracy.dueDate, 1, 'scaled')}</span>
                        <span>Urgent {formatPercent(row.fieldAccuracy.urgent, 1, 'scaled')}</span>
                      </span>
                    </td>
                    <td>
                      <span className="model-info-field-metrics">
                        <span>Disk {installed?.size || loaded?.size ? formatModelBytes(installed?.size ?? loaded?.size) : formatModelBytes(row.diskBytes)}</span>
                        <span>Est. RAM {formatModelBytes(row.ramBytes)}</span>
                        {loaded?.sizeVram ? <span>VRAM {formatModelBytes(loaded.sizeVram)}</span> : null}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  )
}
