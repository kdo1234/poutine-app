import { RangeInput, SettingsToggleRow } from '../../components/FormAtoms'
import { TextButton } from '../../components/TextButton'
import { playLearnHaptic } from './haptics'
import { playLearnSound } from './sounds'
import {
  clampLearnVolume,
  setLearnHapticsEnabled,
  setLearnSoundEnabled,
  setLearnVolume,
  useLearnHapticsEnabled,
  useLearnSoundEnabled,
  useLearnVolume,
} from './soundPreference'
import './feedback.css'

/**
 * Settings → "Learn sounds and haptics": sound on/off (the same switch as the sidebar's mute
 * button), the sound volume with a test chime, and haptic taps on iPhone and iPad. Per device.
 */
export function LearnFeedbackSettings() {
  const soundOn = useLearnSoundEnabled()
  const volume = useLearnVolume()
  const hapticsOn = useLearnHapticsEnabled()
  return (
    <section className="settings-section learn-feedback-settings" aria-labelledby="settings-learn-feedback-heading">
      <h2 id="settings-learn-feedback-heading">Learn sounds and haptics</h2>
      {/* Settings' shared checkbox row: 44 pt tall on iPhone and iPad (--density-input-height). */}
      <SettingsToggleRow
        title="Sounds for right and wrong answers"
        checked={soundOn}
        onChange={setLearnSoundEnabled}
      />
      <div className="settings-font-scale-control learn-feedback-settings-volume">
        <span className="learn-feedback-settings-label" id="settings-learn-volume-label">Volume</span>
        <label className="settings-font-scale-range">
          <RangeInput
            aria-labelledby="settings-learn-volume-label"
            min={0}
            max={100}
            step={5}
            value={volume}
            disabled={!soundOn}
            onChange={(next) => setLearnVolume(clampLearnVolume(next))}
          />
        </label>
        <span className="learn-feedback-settings-value" aria-hidden="true">{`${volume}%`}</span>
        <TextButton type="button" disabled={!soundOn} onClick={() => playLearnSound('correct', { force: true })}>Test</TextButton>
      </div>
      <SettingsToggleRow
        title="Haptic taps (iPhone and iPad)"
        checked={hapticsOn}
        onChange={(checked) => {
          setLearnHapticsEnabled(checked)
          if (checked) playLearnHaptic('correct', { force: true })
        }}
      />
    </section>
  )
}
