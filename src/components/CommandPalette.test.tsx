import { openModeForClick } from '../app/openModeForClick'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import type { CommandPaletteItem } from '../app/commandPaletteModel'
import { CommandPalette } from './CommandPalette'
import { initIOSNativeBridge } from '../platform/iosNativeBridge'
import { at } from '../test/at';
import { SemanticIndexNoticeContext } from '../app/semanticIndexNoticeContext'

const items: CommandPaletteItem[] = [
  { id: 'command:new.task', title: 'New Task', category: 'New', source: 'action', accelerator: 'CommandOrControl+N', keywords: ['todo'], action: { type: 'command', command: 'new.task' } },
  { id: 'command:navigate.projects', title: 'Open Projects', category: 'Navigate', subtitle: 'Navigate', source: 'command', keywords: ['portfolio'], action: { type: 'command', command: 'navigate.projects' } },
  { id: 'command:sync.reindex', title: 'Reindex Vault', category: 'Sync', source: 'action', keywords: ['search'], action: { type: 'command', command: 'sync.reindex' } },
]

function renderPalette(overrides: Partial<ComponentProps<typeof CommandPalette>> = {}, notice: string | null = null) {
  const props = {
    open: true,
    itemsForQuery: (query: string) => {
      const normalized = query.trim().toLocaleLowerCase()
      if (!normalized) return items
      return items.filter((item) => [item.title, item.category, item.id, ...(item.keywords ?? [])].join(' ').toLocaleLowerCase().includes(normalized))
    },
    onClose: vi.fn(),
    onRun: vi.fn(),
    ...overrides,
  }
  render(<SemanticIndexNoticeContext.Provider value={notice}><CommandPalette {...props} /></SemanticIndexNoticeContext.Provider>)
  return props
}

describe('CommandPalette', () => {
  it.each([
    'Paused on battery power: 3 of 10 objects embedded. Embedding resumes when this device is plugged in.',
    'Waiting for your consent to send vault text to this Ollama host: 3 of 10 objects embedded.',
  ])('shows the semantic index notice %s under the results', (notice) => {
    renderPalette({}, notice)
    expect(screen.getByRole('status')).toHaveTextContent(notice)
  })

  it('shows no semantic index notice while indexing normally or ready', () => {
    renderPalette()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('does not render when closed', () => {
    renderPalette({ open: false })
    expect(screen.queryByRole('dialog', { name: /command palette/i })).not.toBeInTheDocument()
  })

  it('filters items by title, category, id, and keyword', async () => {
    const user = userEvent.setup()
    renderPalette()

    await user.type(await screen.findByLabelText(/search commands/i), 'portfolio')

    const listbox = screen.getByRole('listbox', { name: /command palette results/i })
    expect(within(listbox).getByRole('option', { name: /open project/i })).toBeInTheDocument()
    expect(within(listbox).queryByRole('option', { name: /new task/i })).not.toBeInTheDocument()

    await user.clear(screen.getByLabelText(/search commands/i))
    await user.type(screen.getByLabelText(/search commands/i), 'sync')
    expect(within(listbox).getByRole('option', { name: /reindex vault/i })).toBeInTheDocument()

    await user.clear(screen.getByLabelText(/search commands/i))
    await user.type(screen.getByLabelText(/search commands/i), 'navigate.projects')
    expect(within(listbox).getByRole('option', { name: /open project/i })).toBeInTheDocument()
  })

  it('does not run or close a read-status row, and the next row still runs (READ-5)', async () => {
    const user = userEvent.setup()
    const status: CommandPaletteItem = { id: 'read-status:Objects', title: 'Loading…', category: 'Objects', source: 'status', action: { type: 'none' } }
    const props = renderPalette({ itemsForQuery: () => [status, at(items, 0)] })
    await screen.findByLabelText(/search commands/i)

    await user.keyboard('{Enter}')
    expect(props.onRun).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()

    await user.keyboard('{ArrowDown}{Enter}')
    expect(props.onRun).toHaveBeenCalledWith(items[0], 'new-group')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('runs the active command with keyboard navigation and closes', async () => {
    const user = userEvent.setup()
    const props = renderPalette()
    const input = await screen.findByLabelText(/search commands/i)

    await user.keyboard('{ArrowDown}{Enter}')

    expect(props.onRun).toHaveBeenCalledWith(items[1], 'new-group')
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(input).toHaveFocus()
  })

  it('runs the active item in the current group with Cmd-Enter (Enter opens a new group)', async () => {
    const user = userEvent.setup()
    const props = renderPalette()
    await screen.findByLabelText(/search commands/i)

    await user.keyboard('{Meta>}{Enter}{/Meta}')

    expect(props.onRun).toHaveBeenCalledWith(items[0], 'same-group')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('runs the active item as Opt-click opens, replacing the current tab, with Opt-Enter (L2130)', async () => {
    const user = userEvent.setup()
    const props = renderPalette()
    await screen.findByLabelText(/search commands/i)

    await user.keyboard('{Alt>}{Enter}{/Alt}')

    expect(openModeForClick({ altKey: true })).toBe('replace-current')
    expect(props.onRun).toHaveBeenCalledWith(items[0], 'replace-current')
  })

  it('wraps keyboard navigation and reports an empty result set', async () => {
    const user = userEvent.setup()
    renderPalette()
    const input = await screen.findByLabelText(/search commands/i)

    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('option', { name: /reindex vault/i })).toHaveAttribute('aria-selected', 'true')
    // B6: the search field is the combobox; focus stays in it and names the highlighted row.
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('role', 'combobox')
    expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: /reindex vault/i }).id)
    expect(input).toHaveAttribute('aria-controls', screen.getByRole('listbox').id)
    await user.keyboard('{Home}')
    expect(input).toHaveAttribute('aria-activedescendant', at(screen.getAllByRole('option'), 0).id)

    await user.clear(input)
    await user.type(input, 'does-not-exist')
    expect(screen.getByText('No results')).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
  })

  it('closes on Escape or backdrop click and ignores clicks inside the palette', async () => {
    const user = userEvent.setup()
    const props = renderPalette()
    const input = await screen.findByLabelText(/search commands/i)

    await user.click(input)
    expect(props.onClose).not.toHaveBeenCalled()

    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('presentation'))
    expect(props.onClose).toHaveBeenCalledTimes(2)
  })

  it('closes on the iOS hardware Escape the native bridge forwards, with the search field focused', async () => {
    void initIOSNativeBridge(() => Promise.resolve({ links: [] }), { escapeKey: 'Escape' })
    const props = renderPalette()
    const input = await screen.findByLabelText(/search commands/i)
    await vi.waitFor(() => { expect(input).toHaveFocus() })
    window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: 'escape' } }))
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('runs a command from pointer interaction after hover changes the active option', async () => {
    const user = userEvent.setup()
    const props = renderPalette()
    const reindex = await screen.findByRole('option', { name: /reindex vault/i })

    await user.hover(reindex)
    expect(reindex).toHaveAttribute('aria-selected', 'true')
    await user.click(reindex)

    expect(props.onRun).toHaveBeenCalledWith(items[2], 'new-group')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('renders one section header per category group', async () => {
    renderPalette()

    expect(await screen.findByRole('option', { name: /open project/i })).toBeInTheDocument()
    const listbox = screen.getByRole('listbox', { name: /command palette results/i })
    const sections = [...listbox.querySelectorAll('.command-palette-section')].map((node) => node.textContent)
    expect(sections).toEqual(['New', 'Navigate', 'Sync'])
  })

  it('merges async semantic results after the keyword object results', async () => {
    const user = userEvent.setup()
    const objectItem: CommandPaletteItem = { id: 'object:task:task_1', title: 'Plan trip', category: 'Objects', source: 'object', action: { type: 'open-object', kind: 'task', id: 'task_1' } }
    const semanticItem: CommandPaletteItem = { id: 'object:note:note_1', title: 'Travel ideas', subtitle: 'Note · Similar match', category: 'Objects', source: 'object', action: { type: 'open-object', kind: 'note', id: 'note_1' } }
    renderPalette({
      itemsForQuery: (query: string) => query.trim() ? [objectItem, at(items, 0)] : items,
      semanticItemsForQuery: vi.fn(async () => [semanticItem, { ...objectItem }]),
    })
    const input = await screen.findByLabelText(/search commands/i)

    await user.type(input, 'trip')

    expect(await screen.findByRole('option', { name: /travel ideas/i })).toBeInTheDocument()
    const optionTitles = screen.getAllByRole('option').map((option) => option.querySelector('strong')?.textContent)
    expect(optionTitles).toEqual(['Plan trip', 'Travel ideas', 'New Task'])
  })
})
