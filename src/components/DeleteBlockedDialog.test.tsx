import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { askDeleteBlocked, settleDeleteBlocked, type DeleteBlockedChoice, type DeleteSelectOffer } from '../app/deleteBlockedDialogStore'
import { DeleteBlockedDialog } from './DeleteBlockedDialog'

type Node = DeleteSelectOffer['nodes'] extends Map<string, infer Value> ? Value : never
const node = (kind: string, id: string, patch: Partial<Node> = {}): Node => ({ kind, id, title: `${id} title`, archived: false, ...patch })

/** The routine and two reports it started from; the note links one report. */
function offerFor(nodes: Node[], links: Array<[string, string]>, startIds: string[]): DeleteSelectOffer {
  const linksTo = new Map<string, Set<string>>()
  for (const [from, to] of links) {
    const targets = linksTo.get(from) ?? new Set<string>()
    targets.add(to)
    linksTo.set(from, targets)
  }
  return { status: 'gathered', nodes: new Map(nodes.map((item) => [item.id, item])), linksTo, startIds: new Set(startIds) }
}

const small = () => offerFor(
  [node('routine', 'routine_a', { title: 'Daily' }), node('report', 'report_a', { title: 'Report A' }), node('report', 'report_b', { title: 'Report B', archived: true }), node('note', 'note_a', { title: 'Note A' })],
  [['report_a', 'routine_a'], ['report_b', 'routine_a'], ['note_a', 'report_a']],
  ['routine_a'],
)

let answer: Promise<DeleteBlockedChoice> | null = null
function openDialog(offer: DeleteSelectOffer | null, extra: { overCap?: boolean; device?: 'mac' | 'iphone' } = {}) {
  render(<DeviceClassContext.Provider value={extra.device ?? 'mac'}><DeleteBlockedDialog /></DeviceClassContext.Provider>)
  act(() => {
    answer = askDeleteBlocked({
      label: 'routine "Daily"',
      message: 'Can\'t delete routine "Daily": 1 note and 1 archived report link to it.',
      linkers: [
        { kind: 'report', id: 'report_a', title: 'Report A', archived: false, linksTo: ['routine_a'], unreadable: false },
        { kind: 'report', id: 'report_b', title: 'Report B', archived: true, linksTo: ['routine_a'], unreadable: false },
        { kind: 'report', id: 'report_gone', title: 'report_gone', archived: false, linksTo: ['routine_a'], unreadable: true },
      ],
      holders: [],
      offer,
      overCap: extra.overCap ?? false,
    })
  })
}
afterEach(() => {
  act(() => settleDeleteBlocked({ action: 'cancel' }))
})

describe('DeleteBlockedDialog', () => {
  it('names the linkers, says Archived, and the open button settles open', async () => {
    const user = userEvent.setup()
    openDialog(small())
    expect(screen.getByRole('alert')).toHaveTextContent('Can\'t delete routine "Daily"')
    expect(screen.getByRole('dialog', { name: 'Can\'t delete routine "Daily"' })).toBeInTheDocument()
    expect(screen.getByText('Archived')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'report_gone' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Report A' }))
    expect(await answer).toEqual({ action: 'open', kind: 'report', id: 'report_a' })
  })

  it('archive instead settles archive; over the cap offers no select button', async () => {
    const user = userEvent.setup()
    openDialog(null, { overCap: true })
    expect(screen.getByText('More than 2,000 objects link here, directly or through others. Archive it instead.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Select these too/u })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Archive instead' }))
    expect(await answer).toEqual({ action: 'archive' })
  })

  it('Select these too (3), then Delete 4 items', async () => {
    const user = userEvent.setup()
    openDialog(small())
    await user.click(screen.getByRole('button', { name: 'Select these too (3)' }))
    expect(screen.getByRole('dialog', { name: 'Delete 4 items' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete 4 items' }))
    const choice = await answer
    if (choice?.action !== 'delete') throw new Error('expected a delete choice')
    expect([...choice.ids].sort()).toEqual(['note_a', 'report_a', 'report_b', 'routine_a'])
  })

  it('shows the live line for an unchecked row, and disables delete while a start id is kept', async () => {
    const user = userEvent.setup()
    openDialog(small())
    await user.click(screen.getByRole('button', { name: 'Select these too (3)' }))
    expect(screen.getByRole('button', { name: 'Delete 4 items' })).not.toBeDisabled()
    expect(screen.queryByRole('status')).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: 'Note A' }))
    expect(screen.getByRole('status')).toHaveTextContent('Keeping Note A also keeps Report A and 1 more.')
    expect(screen.getByRole('button', { name: 'Delete 1 items' })).toBeDisabled()
    expect(within(screen.getByRole('dialog')).getByText('This can\'t finish while that stays. Archive it instead.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'Select these too (3)' })).toBeInTheDocument()
  })

  it('a row going with its chat has no checkbox and says so; an unreadable row gives its reason', async () => {
    const user = userEvent.setup()
    openDialog(offerFor(
      [node('chat', 'chat_a', { title: 'Chat A' }), node('attachment', 'attachment_a', { title: 'Pic', ownerChatId: 'chat_a' }), node('note', 'note_a', { title: 'Note A', undeletableReason: 'Its file can\'t be read.' })],
      [['note_a', 'chat_a']],
      ['chat_a'],
    ))
    await user.click(screen.getByRole('button', { name: /Select these too/u }))
    expect(screen.queryByRole('checkbox', { name: 'Pic' })).toBeNull()
    expect(screen.getByText('Goes with its chat')).toBeInTheDocument()
    expect(screen.getByText('Its file can\'t be read.')).toBeInTheDocument()
  })

  it('renders 2,000 rows windowed', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 2000 }, (_, index) => node('note', `note_${index}`, { title: `Note ${index}` }))
    openDialog(offerFor([node('routine', 'routine_a'), ...many], many.map((item) => [item.id, 'routine_a'] as [string, string]), ['routine_a']))
    await user.click(screen.getByRole('button', { name: /Select these too/u }))
    expect(document.querySelectorAll('.delete-blocked-row').length).toBeLessThan(100)
    expect(screen.getByRole('button', { name: 'Delete 2001 items' })).toBeInTheDocument()
  })

  it('Escape cancels through CenteredPopup', async () => {
    const user = userEvent.setup()
    openDialog(small())
    await user.keyboard('{Escape}')
    expect(await answer).toEqual({ action: 'cancel' })
  })
})
