import { Volume2, VolumeX } from 'lucide-react'
import { setLearnSoundEnabled, useLearnSoundEnabled } from './soundPreference'

/**
 * Mutes or unmutes Learn's feedback sounds (per device). Lives in the sidebar's footer mode row on
 * desktop and in the phone menu's mode row; both read the same preference owner.
 */
export function SoundToggleButton({ variant }: { variant: 'sidebar' | 'phone' }) {
  const enabled = useLearnSoundEnabled()
  const label = enabled ? 'Mute Learn sounds' : 'Unmute Learn sounds'
  const icon = enabled ? <Volume2 size={variant === 'phone' ? 20 : 16} strokeWidth={variant === 'phone' ? 1.5 : undefined} /> : <VolumeX size={variant === 'phone' ? 20 : 16} strokeWidth={variant === 'phone' ? 1.5 : undefined} />
  if (variant === 'phone') {
    return (
      <button
        type="button"
        className="button-base button-icon-action phone-slide-menu-icon-button"
        aria-label={label}
        aria-pressed={!enabled}
        onClick={() => setLearnSoundEnabled(!enabled)}
      >
        <span className="phone-slide-menu-item-icon phone-slide-menu-mode-icon" aria-hidden="true">{icon}</span>
      </button>
    )
  }
  return (
    <button
      type="button"
      className="button-base button-icon-action learn-sound-toggle-button"
      aria-label={label}
      aria-pressed={!enabled}
      data-tooltip={label}
      onClick={() => setLearnSoundEnabled(!enabled)}
    >
      {icon}
      <span>Sound</span>
    </button>
  )
}
