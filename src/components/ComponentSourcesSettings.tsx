import { useState } from 'react'
import { Check, FlaskConical, KeyRound, Trash2, Wand2 } from 'lucide-react'
import { getDeviceClass } from '../app/deviceClass'
import { useComponentSources } from '../app/useComponentSources'
import { componentSourceTokenSavedText, type ComponentSourceRow } from '../platform/componentPlatformTypes'
import type { ArtifactoryKeys } from '../domain/artifactorySources'
import { CenteredPopup } from './CenteredPopup'
import { RadioGroup, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'

const artifactoryKeyFields: Array<{ key: keyof ArtifactoryKeys; ecosystem: ComponentSourceRow['ecosystem']; label: string; placeholder: string }> = [
  { key: 'npm', ecosystem: 'npm', label: 'npm repository key', placeholder: 'npm-remote' },
  { key: 'pypi', ecosystem: 'pypi', label: 'PyPI repository key', placeholder: 'pypi-remote' },
  { key: 'huggingface', ecosystem: 'huggingface', label: 'Hugging Face repository key', placeholder: 'huggingfaceml-remote' },
  { key: 'generic', ecosystem: 'generic', label: 'Generic (GitHub releases) repository key', placeholder: 'github-releases' },
]

function ArtifactoryFill({ sources, onClose }: { sources: ReturnType<typeof useComponentSources>; onClose: () => void }) {
  const [base, setBase] = useState('')
  const [keys, setKeys] = useState<ArtifactoryKeys>({})
  const [error, setError] = useState('')
  const shown = new Set(sources.status?.rows.map((row) => row.ecosystem))
  const fill = async () => {
    const failure = await sources.fillFromArtifactory(base, keys)
    setError(failure)
    if (!failure) onClose()
  }
  return (
    <CenteredPopup
      open
      title="Fill from Artifactory"
      onClose={onClose}
      actions={(
        <>
          <TextButton onClick={onClose}>Cancel</TextButton>
          <TextButton icon={<Wand2 size={14} aria-hidden="true" />} disabled={!base.trim()} onClick={() => void fill()}>Fill and save</TextButton>
        </>
      )}
    >
      <div className="component-source-fill">
        <small className="settings-muted">The base URL of your Artifactory and the key of each remote repository. Sources without a key stay as they are; tokens are entered per source.</small>
        <input
          aria-label="Artifactory base URL"
          className="settings-text-input"
          type="url"
          autoComplete="off"
          placeholder="https://acme.jfrog.io/artifactory"
          value={base}
          onChange={(event) => setBase(event.currentTarget.value)}
        />
        {artifactoryKeyFields.filter((field) => shown.has(field.ecosystem)).map((field) => (
          <input
            key={field.key}
            aria-label={field.label}
            className="settings-text-input"
            type="text"
            autoComplete="off"
            placeholder={field.placeholder}
            value={keys[field.key] ?? ''}
            onChange={(event) => {
              const value = event.currentTarget.value
              setKeys((current) => ({ ...current, [field.key]: value }))
            }}
          />
        ))}
        {error ? <StatusLine error role="alert">{error}</StatusLine> : null}
      </div>
    </CenteredPopup>
  )
}

function SourceRow({ row, sources }: { row: ComponentSourceRow; sources: ReturnType<typeof useComponentSources> }) {
  const draft = sources.drafts[row.ecosystem] ?? { custom: false, url: '', token: '' }
  const message = sources.messages[row.ecosystem]
  return (
    <div className="settings-inline-section settings-api-key-row component-source-row" role="group" aria-label={`${row.label} download source`}>
      <h4>{row.label}</h4>
      <small className="settings-muted">{row.usedBy}</small>
      <RadioGroup
        className="backend-options"
        optionClassName="backend-option"
        label={`Where ${row.label} downloads come from`}
        name={`component-source-${row.ecosystem}`}
        value={draft.custom ? 'custom' : 'default'}
        options={[
          { value: 'default', label: 'Default', content: `Default (${row.defaultUrl})` },
          { value: 'custom', label: 'Custom URL', content: 'Custom URL' },
        ]}
        onChange={(value) => sources.patch(row.ecosystem, { custom: value === 'custom' })}
      />
      {draft.custom ? (
        <div className="settings-api-key-controls component-source-fields">
          <input
            aria-label={`${row.label} source URL`}
            className="settings-text-input"
            type="url"
            autoComplete="off"
            placeholder="https://acme.jfrog.io/artifactory/…"
            value={draft.url}
            onChange={(event) => sources.patch(row.ecosystem, { url: event.currentTarget.value })}
          />
            <input
              aria-label={`${row.label} token`}
              className="settings-text-input"
              type="password"
              autoComplete="off"
              placeholder={row.token?.saved ? 'Replace the saved token' : 'Token (optional)'}
              value={draft.token}
              onChange={(event) => sources.patch(row.ecosystem, { token: event.currentTarget.value })}
            />
        </div>
      ) : null}
      <div className="settings-action-list">
        <TextButton icon={<Check size={14} aria-hidden="true" />} onClick={() => void sources.save(row.ecosystem)}>Save</TextButton>
        {sources.canTest ? (
          <TextButton variant="subtle" icon={<FlaskConical size={14} aria-hidden="true" />} disabled={sources.testing !== null} onClick={() => void sources.test(row.ecosystem)}>
            {sources.testing === row.ecosystem ? 'Testing…' : 'Test source'}
          </TextButton>
        ) : null}
        {row.token?.saved ? (
          <TextButton variant="subtle" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => void sources.removeToken(row.ecosystem)}>Remove token</TextButton>
        ) : null}
      </div>
      {row.token?.saved ? (
        <small className="settings-muted"><KeyRound size={12} aria-hidden="true" /> {componentSourceTokenSavedText(row.token.origin, getDeviceClass())}</small>
      ) : null}
      {sources.canTest && row.testArtifact ? <small className="settings-muted">Test source downloads {row.testArtifact} and {row.testCheck ?? 'checks its checksum'}.</small> : null}
      {message ? <StatusLine error={message.error} role={message.error ? 'alert' : undefined}>{message.text}</StatusLine> : null}
    </div>
  )
}

/**
 * Settings → Components → Download sources (COMPONENTS SPEC CMP2 step 2): per
 * ecosystem Default or a custom URL (an Artifactory remote), an optional token kept
 * in the Keychain and bound to that URL's host, Test source, and "Fill from
 * Artifactory…". The Ollama models line says where they download from (Ollama has
 * no source setting of its own). iPhone/iPad show the Hugging Face row only.
 */
export function ComponentSourcesSettings() {
  const sources = useComponentSources()
  const [filling, setFilling] = useState(false)
  if (!sources.available || !sources.status) return null
  return (
    <div className="component-sources" role="group" aria-labelledby="settings-component-sources-heading">
      <div className="settings-section-header">
        <h3 id="settings-component-sources-heading">Download sources</h3>
        <TextButton variant="subtle" icon={<Wand2 size={14} aria-hidden="true" />} onClick={() => setFilling(true)}>Fill from Artifactory…</TextButton>
      </div>
      <small className="settings-muted">Where component downloads come from. A mirror only changes where bytes come from: every file is still checked against its pinned checksum, and nothing falls back to the public source.</small>
      {sources.status.error ? <StatusLine error role="alert">{sources.status.error}</StatusLine> : null}
      {sources.status.rows.map((row) => <SourceRow key={row.ecosystem} row={row} sources={sources} />)}
      {sources.status.ollamaModels ? <small className="settings-muted">{sources.status.ollamaModels}</small> : null}
      {filling ? <ArtifactoryFill sources={sources} onClose={() => setFilling(false)} /> : null}
    </div>
  )
}
