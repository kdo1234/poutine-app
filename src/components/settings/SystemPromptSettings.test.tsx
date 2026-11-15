import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SystemPromptSettings } from './SystemPromptSettings'

describe('SystemPromptSettings', () => {
  it('shows the System Prompt heading and the textarea', () => {
    render(<SystemPromptSettings
      workspaceReady
      vaultPath="fixtures/poutine"
      systemPromptDraft="Be brief."
      onSystemPromptChange={vi.fn()}
      systemPromptDictation={null}
      settingsSavedMessage=""
      vaultConfigFileErrors={[]}
    />)
    expect(screen.getByRole('heading', { name: 'System Prompt', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'System Prompt' })).toHaveValue('Be brief.')
  })
})
