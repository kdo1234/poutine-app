import { render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ChatModelAdapter } from '@assistant-ui/react'

// Cold start: the shared test setup preloads the runtime chunk; this file checks the path the
// app takes when it has not loaded yet.
vi.unmock('./assistantRuntimeReady')
vi.unmock('./lazyChatChromePreload')

const { AssistantRuntimeBoundary } = await import('./AssistantRuntimeBoundary')
const { useAssistantRuntimeReady } = await import('./assistantRuntimeReady')
const { AssistantChatTabIcon } = await import('./lazyChatChrome')

const adapter: ChatModelAdapter = {
  async *run() {
    yield { content: [{ type: 'text', text: 'ok' }], status: { type: 'complete', reason: 'stop' } }
  },
}

describe('AssistantRuntimeBoundary (runtime not loaded yet)', () => {
  it('renders the app at once, publishes the runtime when its chunk arrives, and never remounts children', async () => {
    const mounts = vi.fn()
    function Child() {
      const ready = useAssistantRuntimeReady()
      useEffect(() => { mounts() }, [])
      return <p>{ready ? 'runtime ready' : 'runtime loading'}</p>
    }
    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <Child />
        <span data-testid="icon"><AssistantChatTabIcon /></span>
      </AssistantRuntimeBoundary>,
    )
    expect(screen.getByText('runtime loading')).toBeInTheDocument()
    expect(screen.getByTestId('icon').querySelector('svg')).not.toBeNull()
    await waitFor(() => expect(screen.getByText('runtime ready')).toBeInTheDocument(), { timeout: 15_000 })
    expect(mounts).toHaveBeenCalledTimes(1)
  }, 30_000)
})
