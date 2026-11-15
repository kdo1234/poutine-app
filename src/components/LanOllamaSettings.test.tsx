import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { lanOllamaEnabledStore } from '../services/appPreferenceStores'
import { LanOllamaSettings } from './LanOllamaSettings'

describe('LanOllamaSettings', () => {
  it('shows each paired device and the switch, which turns the status off', () => {
    render(<LanOllamaSettings devices={[{ deviceId: 'a', name: 'Studio', sharing: true }, { deviceId: 'b', name: 'Laptop', sharing: false }]} />)
    expect(screen.getByText('Sharing Ollama')).toBeInTheDocument()
    expect(screen.getByText('Not sharing')).toBeInTheDocument()
    expect(screen.getByTestId('lan-ollama-summary')).toHaveTextContent('Running')
    fireEvent.click(screen.getByRole('checkbox', { name: /paired mac's ollama/i }))
    expect(lanOllamaEnabledStore.get()).toBe(false)
    expect(screen.getByTestId('lan-ollama-summary')).toHaveTextContent('Off on this device')
    lanOllamaEnabledStore.set(true)
  })

  it('says so when no paired Mac exists', () => {
    render(<LanOllamaSettings devices={[]} />)
    expect(screen.getByTestId('lan-ollama-summary')).toHaveTextContent('no paired Mac')
  })
})
