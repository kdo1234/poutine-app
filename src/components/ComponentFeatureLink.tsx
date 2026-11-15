import { Download } from 'lucide-react'
import { openComponentRows } from '../app/componentRowLinks'
import { useComponentFeatureStatus } from '../app/useComponentFeatureStatus'
import { formatByteSize } from '../domain/onDeviceModels'
import type { ComponentFeature } from '../platform/componentPlatformTypes'
import { TextButton } from './TextButton'
import { StatusLine } from './FormAtoms'

/**
 * A feature's line about the components it needs (docs/ui-component-strategy.md
 * "Settings → Components"): installed, or what is missing with "Install…", which
 * opens those rows in Settings → Components (selected, ready for Install selected);
 * progress while they install; tools the user installs, with how. The pane is the
 * only place that installs, updates or removes a component. Renders nothing off
 * desktop or for a feature that needs nothing.
 */
export function ComponentFeatureLink({ feature, installedText = 'Installed.' }: { feature: ComponentFeature; installedText?: string }) {
  const status = useComponentFeatureStatus(feature)
  if (!status) return null
  const error = status.error && status.error.code !== 'cancelled' ? status.error.message : ''
  return (
    <div className="component-feature-link">
      {status.state === 'unsupported' ? <small className="settings-muted">{status.unsupportedReason}</small> : null}
      {status.state === 'installed' ? <small className="settings-muted">{installedText}</small> : null}
      {status.state === 'not-installed' ? (
        <div className="settings-action-list">
          <small className="settings-muted">Not installed: needs {status.missing.join(', ')} ({formatByteSize(status.downloadBytes)}).</small>
          <TextButton icon={<Download size={14} aria-hidden="true" />} onClick={() => openComponentRows(status.missingIds)}>
            Install…
          </TextButton>
        </div>
      ) : null}
      {status.state === 'installing' ? (
        <div className="settings-action-list">
          <small className="settings-muted">
            {status.progress?.label
              ? `Installing ${status.progress.label}: ${formatByteSize(status.progress.receivedBytes)} of ${formatByteSize(status.progress.totalBytes)}…`
              : 'Waiting to install…'}
          </small>
          <TextButton variant="subtle" onClick={() => openComponentRows(status.missingIds)}>Show in Components</TextButton>
        </div>
      ) : null}
      {status.externalMissing.map((tool) => (
        <small key={tool.label} className="settings-muted">Also needs {tool.label}, which you install: {tool.howToInstall}</small>
      ))}
      {error ? <StatusLine error role="alert">{error}</StatusLine> : null}
    </div>
  )
}
