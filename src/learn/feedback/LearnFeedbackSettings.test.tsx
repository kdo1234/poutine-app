import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { LearnFeedbackSettings } from './LearnFeedbackSettings'
import { learnHapticsEnabled, learnSoundEnabled, learnVolume, resetLearnSoundPreferenceForTests } from './soundPreference'

afterEach(() => {
  resetLearnSoundPreferenceForTests()
  globalThis.localStorage?.clear?.()
})

describe('LearnFeedbackSettings', () => {
  it('changes sound, volume and haptics, and disables the volume when muted', () => {
    render(<LearnFeedbackSettings />)
    const slider = screen.getByRole('slider', { name: 'Volume' })
    fireEvent.change(slider, { target: { value: '80' } })
    expect(learnVolume()).toBe(80)
    expect(screen.getByText('80%')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Sounds for right and wrong answers' }))
    expect(learnSoundEnabled()).toBe(false)
    expect(slider).toBeDisabled()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Haptic taps (iPhone and iPad)' }))
    expect(learnHapticsEnabled()).toBe(false)
  })
})
