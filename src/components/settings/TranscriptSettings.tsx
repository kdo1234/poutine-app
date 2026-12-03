import { useMissingTranscriptBackends } from '../../app/transcriptBackendAvailability'
import { settingsPanelMeta } from '../../app/panelMeta'
import type { PlatformUiPolicy } from '../../app/platformPolicy'
import { transcriptBackends, transcriptLanguages } from '../../config/appConfig'
import { isIPadDeviceClass, isMacDeviceClass, isPhoneDeviceClass } from '../../app/deviceClass'
import type { DeviceClass } from '../../domain/deviceClass'
import { generatedPlatformCapabilities } from '../../domain/poutineRules'
import type { TranscriptBackend } from '../../domain/types'
import { ComponentFeatureLink } from '../ComponentFeatureLink'
import { RadioGroup, SettingsToggleRow } from '../FormAtoms'
import type { SettingsPanelProps } from '../settingsPanelProps'

export type TranscriptSettingsProps = Pick<SettingsPanelProps, 'transcriptBackend' | 'onSelectTranscriptBackend' | 'transcriptLanguage' | 'onSelectTranscriptLanguage' | 'transcriptOnDeviceOnly' | 'onTranscriptOnDeviceOnlyChange'> & {
  mobileBuild: boolean
  /** The panel's platform. Mobile offers only Apple Speech. Apple and MLX engines follow the capability row. */
  platform: Pick<PlatformUiPolicy, 'isMobile' | 'deviceClass'>
}

function appleSpeechDevice(deviceClass: DeviceClass) {
  return isMacDeviceClass(deviceClass) || isIPadDeviceClass(deviceClass) || isPhoneDeviceClass(deviceClass)
}

/** Apple Speech, Apple Vision's speech cousins, and the MLX engines are not choices where their capability is off. */
function transcriptBackendShown(id: TranscriptBackend, deviceClass: DeviceClass) {
  if (id === 'apple-speech') return appleSpeechDevice(deviceClass)
  if (id === 'mlx-whisper' || id === 'distil-whisper' || id === 'canary' || id === 'granite-speech') return generatedPlatformCapabilities(deviceClass).mlx
  return true
}

function transcriptChoice(backend: (typeof transcriptBackends)[number], deviceClass: DeviceClass) {
  if (deviceClass !== 'windows' || backend.id !== 'whisper-cpp') return backend
  return {
    ...backend,
    description: 'Local CPU fallback. Uses whisper.cpp with the ggml-base.en model stored under Poutine app data.',
    setup: 'Poutine downloads the pinned ggml-base.en model (Install… below). Needs whisper.cpp and ffmpeg on this device.',
  }
}

/** Settings › Profile › Speech to Text Backend. */
export function TranscriptSettings({
  transcriptBackend,
  onSelectTranscriptBackend,
  transcriptLanguage,
  onSelectTranscriptLanguage,
  transcriptOnDeviceOnly,
  onTranscriptOnDeviceOnlyChange,
  mobileBuild,
  platform,
}: TranscriptSettingsProps) {
  const visibleTranscriptBackends = (platform.isMobile
    ? transcriptBackends.filter((backend) => backend.id === 'apple-speech')
    : transcriptBackends.filter((backend) => transcriptBackendShown(backend.id, platform.deviceClass))
  ).map((backend) => transcriptChoice(backend, platform.deviceClass))
  const missingTranscriptBackends = useMissingTranscriptBackends(visibleTranscriptBackends.map((backend) => backend.id))
  return (
    <section className="settings-section">
      <h2>{settingsPanelMeta.sections.transcript.label}</h2>
      <RadioGroup
        className="backend-options"
        optionClassName="backend-option"
        label={settingsPanelMeta.sections.transcript.label}
        name="transcript-backend"
        value={transcriptBackend}
        options={visibleTranscriptBackends.map((backend) => ({
          value: backend.id,
          label: backend.name,
          content: (
            <>
              <strong>{backend.name}{missingTranscriptBackends.has(backend.id) ? <span className="settings-muted"> · Not installed</span> : null}</strong>
              <small>{backend.description}</small>
              <em>{backend.setup}</em>
            </>
          ),
        }))}
        onChange={onSelectTranscriptBackend}
      />
      {!mobileBuild ? <ComponentFeatureLink feature={{ kind: 'transcript', backend: transcriptBackend }} /> : null}
      <div className="settings-inline-section transcript-language-row">
        <h3>{settingsPanelMeta.sections.transcript.languageLabel}</h3>
        <RadioGroup
          className="backend-options language-options"
          optionClassName="backend-option"
          label={settingsPanelMeta.sections.transcript.languageLabel}
          name="transcript-language"
          value={transcriptLanguage}
          options={transcriptLanguages.map((language) => ({ value: language.id, label: language.name }))}
          onChange={onSelectTranscriptLanguage}
        />
      </div>
      {visibleTranscriptBackends.some((backend) => backend.id === 'apple-speech') ? (
        <SettingsToggleRow
          title="Keep Apple Speech on device"
          description="If the selected language is not available on device, transcription fails instead of using Apple servers."
          checked={transcriptOnDeviceOnly}
          disabled={transcriptBackend !== 'apple-speech'}
          onChange={onTranscriptOnDeviceOnlyChange}
        />
      ) : null}
    </section>
  )
}
