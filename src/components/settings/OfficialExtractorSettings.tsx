import { Suspense, useId, useState } from 'react'
import { FileCode2, Folder } from 'lucide-react'
import { settingsPanelMeta } from '../../app/panelMeta'
import { vaultConfigFileProblem } from '../../app/vaultConfigFileErrors'
import { CenteredPopup } from '../CenteredPopup'
import { FieldError } from '../FieldError'
import { Divider, ProgressIndicator } from '../FormAtoms'
import { CodeTextEditor } from '../lazyEditors'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextButton } from '../TextButton'
import { ConfigFileProblem, SettingsSectionSaved } from './settingsSectionBits'

export type OfficialExtractorSettingsProps = Pick<SettingsPanelProps, 'workspaceReady' | 'officialExtractorDraft' | 'onOfficialExtractorChange' | 'onReloadOfficialExtractor' | 'onOpenVaultFile' | 'vaultConfigFileErrors' | 'settingsSectionStatuses'>

/** Settings › Profile › Official Task Extractor. The rules editor opens in this section's popup. */
export function OfficialExtractorSettings({
  workspaceReady,
  officialExtractorDraft,
  onOfficialExtractorChange,
  onReloadOfficialExtractor,
  onOpenVaultFile,
  vaultConfigFileErrors,
  settingsSectionStatuses = {},
}: OfficialExtractorSettingsProps) {
  const extractorErrorId = `${useId()}-extractor-error`
  const extractorFileProblem = vaultConfigFileProblem(vaultConfigFileErrors, 'extractor')
  const [extractorPopupOpen, setExtractorPopupOpen] = useState(false)
  return (
    <section className="settings-section">
      <div>
        <h2>{settingsPanelMeta.sections.officialExtractor.label}</h2>
        <p>{settingsPanelMeta.sections.officialExtractor.description}</p>
      </div>
      {extractorFileProblem ? (
        <ConfigFileProblem problem={extractorFileProblem} title="official-task-extractor.toml" onOpenFile={onOpenVaultFile} onReload={onReloadOfficialExtractor} />
      ) : null}
      <div>
        <TextButton
          icon={<FileCode2 size={14} />}
          disabled={!workspaceReady || Boolean(extractorFileProblem)}
          aria-describedby={settingsSectionStatuses.extractor?.kind === 'error' ? extractorErrorId : undefined}
          onClick={() => setExtractorPopupOpen(true)}
        >
          Edit Rules…
        </TextButton>
      </div>
      <FieldError id={extractorErrorId}>{settingsSectionStatuses.extractor?.kind === 'error' ? settingsSectionStatuses.extractor.message : null}</FieldError>
      <SettingsSectionSaved status={settingsSectionStatuses.extractor} />
      <CenteredPopup
        open={extractorPopupOpen}
        title={settingsPanelMeta.sections.officialExtractor.label}
        size="lg"
        onClose={() => setExtractorPopupOpen(false)}
        actions={(
          <>
            <TextButton icon={<Folder size={14} />} disabled={!workspaceReady} onClick={onReloadOfficialExtractor}>
              Reload From File
            </TextButton>
            <TextButton disabled={!workspaceReady} onClick={() => setExtractorPopupOpen(false)}>
              Save &amp; Close
            </TextButton>
          </>
        )}
      >
        {settingsSectionStatuses.extractor?.kind === 'error' ? <FieldError>{settingsSectionStatuses.extractor.message}</FieldError> : null}
        {extractorPopupOpen ? (
          <Suspense fallback={<ProgressIndicator label="Loading editor…" className="lazy-panel-placeholder" />}>
            <CodeTextEditor
              ariaLabel={`${settingsPanelMeta.sections.officialExtractor.label} TOML`}
              className="eval-config-toml-editor"
              autoGrow
              value={officialExtractorDraft}
              readOnly={!workspaceReady}
              onChange={onOfficialExtractorChange}
            />
          </Suspense>
        ) : null}
      </CenteredPopup>
      <Divider />
    </section>

  )
}
