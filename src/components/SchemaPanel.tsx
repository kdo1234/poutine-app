import { generatedSchemaPanelModels } from '../domain/schemaPanelModels'
import { schemaFieldLineMode, schemaFieldType, schemaRelationship } from '../app/appHelpers'
import { useLookup } from '../app/readModel/hooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { configuredReadModelStatusSnapshot } from '../services/readModel'
import { compareText } from '../domain/appLocale'

export function SchemaPanel() {
  const { vaultPath } = useVaultSettings()
  const snapshot = useLookup('statusSnapshot', {})
  // Still loading is not an outage: the snapshot shows once it answers, the unavailable form only for an error.
  const loading = snapshot.status === 'loading'
  const readModel = configuredReadModelStatusSnapshot(vaultPath, snapshot.data ?? null)
  const tableCounts = Object.entries(readModel.counts).sort(([a], [b]) => compareText(a, b))
  const validationLabel = readModel.validation.ok
    ? `OK · ${readModel.validation.issues.length} issues`
    : `Error · ${readModel.validation.issues.length} issues`
  return (
    <section className="schema-panel">
      <div className="screen-content schema-content">
        <section className="schema-object" aria-labelledby="schema-read-model">
          <div className="schema-object-header">
            <div>
              <h2 id="schema-read-model">Read Model</h2>
              <small>schema {readModel.status.schemaVersion} · {loading ? 'Loading' : readModel.status.ready ? 'Ready' : 'Unavailable'}{!loading && readModel.status.stale ? ' · Stale' : ''}</small>
            </div>
            <code>configured</code>
          </div>
          <div className="screen-subscroll schema-table-wrap">
            <table className="schema-table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {loading ? <tr><td colSpan={2}>Loading…</td></tr> : null}
                {loading ? null : tableCounts.map(([tableName, rowCount]) => (
                  <tr key={tableName}><td><code>{tableName}</code> rows</td><td>{rowCount}</td></tr>
                ))}
                {loading ? null : (
                  <>
                    <tr><td>Validation</td><td>{validationLabel}</td></tr>
                    <tr><td>Fallback attempts</td><td>{readModel.status.counters.fallbackAttemptCount}</td></tr>
                    <tr><td>Broad scan attempts</td><td>{readModel.status.counters.broadScanAttemptCount}</td></tr>
                    <tr><td>Rebuilds</td><td>{readModel.status.counters.rebuildCount}</td></tr>
                    <tr><td>Scoped reindexes</td><td>{readModel.status.counters.scopedReindexCount}</td></tr>
                    <tr><td>Explain</td><td>{readModel.explain?.plan.join(' · ') || readModel.status.lastError || 'No query plan available.'}</td></tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </section>
        {generatedSchemaPanelModels().map((schema) => (
          <section className="schema-object" key={schema.kind} aria-labelledby={`schema-${schema.kind}`}>
            <div className="schema-object-header">
              <div>
                <h2 id={`schema-${schema.kind}`}>{schema.kind}</h2>
                <small>{schema.tableName} · {schema.format}</small>
              </div>
              <code>{schema.vaultDirectory}/&lt;id&gt;.{schema.fileExtension}</code>
            </div>
            <div className="screen-subscroll schema-table-wrap">
              <table className="schema-table">
                <thead>
                  <tr>
                    <th>Column</th>
                    <th>Type</th>
                    <th>Line</th>
                    <th>Required</th>
                    <th>Relationship</th>
                  </tr>
                </thead>
                <tbody>
                  {schema.fields.map((field) => (
                    <tr key={`${schema.kind}:${field.key}`}>
                      <td><code>{field.key}</code></td>
                      <td><code>{schemaFieldType(field)}</code></td>
                      <td>{schemaFieldLineMode(field)}</td>
                      <td>{field.required ? 'Yes' : 'No'}</td>
                      <td>{schemaRelationship(field) || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </div>
    </section>
  )
}
