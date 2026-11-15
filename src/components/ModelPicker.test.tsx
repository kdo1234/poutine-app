import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '../domain/types'
import { ModelPicker } from './ModelPicker'

const mlx = (model: string) => ({ provider: 'mlx', model }) as ModelConfig

describe('ModelPicker pill menu', () => {
  it('heads On this device only for a model that can run, and offers Open Settings → Models on its own line', async () => {
    const onSetup = vi.fn()
    render(
      <ModelPicker
        variant="pill"
        label="Chat model context"
        value={null}
        defaultModel={mlx('Qwen3.5-2B-4bit')}
        defaultLabel="Qwen3.5-2B-4bit"
        options={[mlx('Qwen3.5-2B-4bit'), mlx('gemma-4-e2b-it-4bit')]}
        readinessReason={(model) => (model.model.startsWith('gemma') ? 'not downloaded' : '')}
        onSetup={onSetup}
        onChange={() => {}}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Chat model context' }))
    expect(screen.queryByText('Not on this device')).toBeNull()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show models not installed' }))
    const readyHeading = screen.getByText('On this device')
    const missingHeading = screen.getByText('Not on this device')
    expect(readyHeading.compareDocumentPosition(missingHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: 'Qwen3.5-2B-4bit' })).toHaveAttribute('aria-checked', 'true')
    const missing = screen.getByRole('menuitem', { name: 'gemma-4-e2b-it-4bit Open Settings → Models' })
    expect(missingHeading.compareDocumentPosition(missing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(readyHeading.compareDocumentPosition(missing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await userEvent.click(missing)
    expect(onSetup).toHaveBeenCalledWith({ kind: 'open-models', label: 'Open Settings → Models' })
  })

  it('opens with focus in the filter, filters by typed words and picks the first match on Enter', async () => {
    const onChange = vi.fn()
    const agent = { provider: 'claude-code', model: 'sonnet' } as ModelConfig
    render(
      <ModelPicker
        variant="pill"
        label="Chat model context"
        value={null}
        defaultModel={mlx('Qwen3.5-2B-4bit')}
        defaultLabel="Qwen3.5-2B-4bit"
        options={[mlx('Qwen3.5-2B-4bit'), mlx('Llama-3B'), agent]}
        onChange={onChange}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Chat model context' }))
    const filter = screen.getByRole('searchbox', { name: 'Filter models and agents' })
    expect(filter).toHaveFocus()
    await userEvent.keyboard('llama')
    expect(filter).toHaveValue('llama')
    expect(screen.queryByRole('menuitemradio', { name: 'Qwen3.5-2B-4bit' })).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'Llama-3B' })).toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith(mlx('Llama-3B'))
  })

  it('does not rebuild its rows when the open menu re-renders with the same inputs', async () => {
    const readiness = vi.fn(() => '')
    const options = [mlx('Qwen3.5-2B-4bit'), mlx('Llama-3B')]
    const onChange = () => {}
    const pill = (props: { onChange: () => void }) => (
      <ModelPicker variant="pill" label="Chat model context" value={null} defaultModel={options[0]} defaultLabel="Qwen3.5-2B-4bit" options={options} readinessReason={readiness} onChange={props.onChange} />
    )
    const { rerender } = render(pill({ onChange }))
    await userEvent.click(screen.getByRole('button', { name: 'Chat model context' }))
    const calls = readiness.mock.calls.length
    rerender(pill({ onChange: () => {} }))
    expect(readiness).toHaveBeenCalledTimes(calls)
    expect(screen.getByRole('menuitemradio', { name: 'Llama-3B' })).toBeInTheDocument()
  })
})
