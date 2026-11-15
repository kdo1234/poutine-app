import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { CodingAgentId } from '../domain/codingAgentHarness'
import type { CodingAgentRunChoice } from '../domain/codingAgentModels'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { CodingAgentRunPicker } from './CodingAgentRunPicker'

const none: CodingAgentRunChoice = { model: '', effort: '' }

/** The pill with the chat's state held here, as the chat context scope holds it. */
function Chat({ agent, initial = none, onChange }: { agent: CodingAgentId; initial?: CodingAgentRunChoice; onChange?: (choice: CodingAgentRunChoice) => void }) {
  const [value, setValue] = useState(initial)
  return <CodingAgentRunPicker agent={agent} chatId="chat_1" value={value} onChange={(next) => { setValue(next); onChange?.(next) }} />
}

describe('CodingAgentRunPicker', () => {
  it('chooses Claude Code\'s model and thinking level for the chat and shows them on the pill', async () => {
    initPlatformApi(testPlatformApi({}))
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Chat agent="claude-code" onChange={onChange} />)
    const pill = screen.getByRole('button', { name: 'Claude Code model and thinking' })
    expect(pill).toHaveTextContent(/^Default$/)
    await user.click(pill)
    await user.click(await screen.findByRole('menuitemradio', { name: 'Opus' }))
    expect(onChange).toHaveBeenLastCalledWith({ model: 'opus', effort: '' })
    if (!screen.queryByRole('menuitemradio', { name: 'High' })) await user.click(pill)
    await user.click(await screen.findByRole('menuitemradio', { name: 'High' }))
    expect(onChange).toHaveBeenLastCalledWith({ model: 'opus', effort: 'high' })
    expect(pill).toHaveTextContent('Opus · High')
  })

  it('lists Codex\'s models from main when opened, and resets a level the new model does not take', async () => {
    const codingAgentListModels = vi.fn(async () => ({ ok: true as const, models: [
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: ['low', 'high'] },
      { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', efforts: [] },
    ] }))
    initPlatformApi(testPlatformApi({ codingAgentListModels }))
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Chat agent="codex" initial={{ model: '', effort: 'max' }} onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: 'OpenAI Codex model and thinking' }))
    await user.click(await screen.findByRole('menuitemradio', { name: 'GPT-6 Luna' }))
    expect(codingAgentListModels).toHaveBeenCalledWith('codex')
    // max is not a level GPT-6 Luna takes, so the change resets it to the model's default.
    expect(onChange).toHaveBeenLastCalledWith({ model: 'gpt-6-luna', effort: '' })
  })

  it('says the listing failed and still offers the default model', async () => {
    initPlatformApi(testPlatformApi({ codingAgentListModels: vi.fn(async () => ({ ok: false as const, reason: 'list-failed' as const })) }))
    const user = userEvent.setup()
    render(<Chat agent="copilot" />)
    await user.click(screen.getByRole('button', { name: 'GitHub Copilot model and thinking' }))
    expect(await screen.findByText('GitHub Copilot could not list its models. Default still works.')).toBeInTheDocument()
    expect(screen.getAllByRole('menuitemradio', { name: 'Default' })[0]).toHaveAttribute('aria-checked', 'true')
  })

  it('says when the agent offered no models, instead of a menu that looks broken', async () => {
    initPlatformApi(testPlatformApi({ codingAgentListModels: vi.fn(async () => ({ ok: true as const, models: [] })) }))
    const user = userEvent.setup()
    render(<Chat agent="copilot" />)
    await user.click(screen.getByRole('button', { name: 'GitHub Copilot model and thinking' }))
    expect(await screen.findByText('GitHub Copilot offers no models for this account.')).toBeInTheDocument()
  })
})
