import { recordWithDefaults } from '../domain/newRecord'
import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FlashcardExtractionSection } from './FlashcardExtractionSection'
import { ModelConfigInnerProvider } from '../app/contexts/ModelConfigContextHooks'
import { VaultSettingsInnerProvider } from '../app/contexts/VaultSettingsContextHooks'
import { RecordActionsInnerProvider } from '../app/contexts/RecordActionsContextHooks'
import type { ModelConfigApi } from '../app/contexts/ModelConfigContextTypes'
import type { VaultSettingsApi } from '../app/contexts/VaultSettingsContextTypes'
import type { RecordActionsApi } from '../app/contexts/RecordActionsContextTypes'
import type { CardRecord } from '../domain/types'

vi.mock('../services/ai', async () => {
  const actual = await vi.importActual<typeof import('../services/ai')>('../services/ai')
  return {
    ...actual,
    runModel: vi.fn(async () => ({
      content: '- front: "Term A"\n  back: "Answer A"\n- front: "Term B"\n  back: "Answer B"\n',
    })),
  }
})

function renderSection(options: { cardCreateFromCapture?: ReturnType<typeof vi.fn> } = {}) {
  const cardCreateFromCapture = options.cardCreateFromCapture
    ?? vi.fn(async ({ front }: { front: string }): Promise<CardRecord | null> => (recordWithDefaults('card', {
      id: `card_${front}`,
      front,
      back: '',
      intervalDays: 0,
      repetitions: 0,
      dueDate: '',
      suspended: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })))
  const tree: ReactNode = (
    <ModelConfigInnerProvider value={{ selectedModel: { provider: 'ollama', model: 'test' }, ollamaBaseUrl: 'http://localhost:11434' } as unknown as ModelConfigApi}>
      <VaultSettingsInnerProvider value={{ workspaceReady: true } as unknown as VaultSettingsApi}>
        <RecordActionsInnerProvider value={{ cardCreateFromCapture } as unknown as RecordActionsApi}>
          <FlashcardExtractionSection sourceId="note_1" sourceText={() => 'Some long source text about term A and term B.'} />
        </RecordActionsInnerProvider>
      </VaultSettingsInnerProvider>
    </ModelConfigInnerProvider>
  )
  render(tree)
  return { cardCreateFromCapture }
}

describe('FlashcardExtractionSection', () => {
  it('a double-click on Create only creates each selected card once (F3)', async () => {
    // A slow-resolving create so both clicks land while the first pass is
    // still running through the suggestion list — the real race a fast
    // double-click causes.
    const pending: Array<() => void> = []
    const cardCreateFromCapture = vi.fn(({ front }: { front: string }) => new Promise<CardRecord | null>((resolve) => {
      pending.push(() => resolve(recordWithDefaults('card', {
        id: `card_${front}`, front, back: '', intervalDays: 0, repetitions: 0, dueDate: '', suspended: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      })))
    }))
    renderSection({ cardCreateFromCapture })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Extract flashcards' }))
    const createButton = await screen.findByRole('button', { name: /Create 2 cards/ })

    // Fire both clicks before the first create() resolves, simulating a fast
    // double-click while the button is still enabled during the create loop.
    fireEvent.click(createButton)
    fireEvent.click(createButton)
    await waitFor(() => expect(pending.length).toBeGreaterThan(0))
    while (pending.length > 0) {
      pending.shift()?.()
      await Promise.resolve()
    }

    await waitFor(() => expect(screen.getByText('Created 2 cards.')).toBeInTheDocument())
    expect(cardCreateFromCapture).toHaveBeenCalledTimes(2)
  })

  it('disables the Create button while creating is in flight', async () => {
    const resolveFirst: { current: (() => void) | null } = { current: null }
    const cardCreateFromCapture = vi.fn(({ front }: { front: string }) => new Promise<CardRecord | null>((resolve) => {
      resolveFirst.current = () => resolve(recordWithDefaults('card', {
        id: `card_${front}`, front, back: '', intervalDays: 0, repetitions: 0, dueDate: '', suspended: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }))
    }))
    renderSection({ cardCreateFromCapture })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Extract flashcards' }))
    const createButton = await screen.findByRole('button', { name: /Create 2 cards/ })
    await user.click(createButton)
    await waitFor(() => expect(createButton).toBeDisabled())
    resolveFirst.current?.()
  })
})
