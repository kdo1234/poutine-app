import { useId, type ReactNode } from 'react'

/**
 * A heading over a run of related Settings sections (SG1). It is a labelled group, so a screen reader
 * announces it; `SettingsSectionFilter` hides it while none of its sections is shown.
 */
export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId()
  return (
    <div className="settings-group" role="group" aria-labelledby={headingId} data-settings-group="">
      <h2 id={headingId} className="settings-group-heading">{title}</h2>
      {children}
    </div>
  )
}
