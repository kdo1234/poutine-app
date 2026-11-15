import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { LearnPack, PackConcept } from '../domain/packTypes'
import { HardSpotsView } from './HardSpotsView'

const softmax = { id: 'softmax', title: 'Softmax', order: 13 } as unknown as PackConcept
const pack = { concepts: [softmax], steps: [], glossary: [], snapshots: {} } as unknown as LearnPack

describe('HardSpotsView (PLAN §17 items 2 and 6)', () => {
  it('lists the pages you miss most with the reason, and opens one to reread', async () => {
    const user = userEvent.setup()
    const onSelectConcept = vi.fn()
    render(
      <HardSpotsView
        pack={pack}
        spots={[{ concept: softmax, score: 5, lapses: 3, leeches: 1, forgotten: 0, recall: 0.6, reason: 'missed 3 times · 1 card keeps slipping · recall 60%' }]}
        flags={[]}
        onSelectConcept={onSelectConcept}
        onRemoveFlag={() => {}}
      />,
    )
    const pages = screen.getByRole('region', { name: 'Pages you miss most' })
    expect(pages).toHaveTextContent('Softmaxmissed 3 times · 1 card keeps slipping · recall 60%')
    await user.click(screen.getByRole('button', { name: 'Reread' }))
    expect(onSelectConcept).toHaveBeenCalledWith('softmax')
    expect(screen.getByRole('region', { name: 'Passages that confused you' })).toHaveTextContent('Nothing marked.')
  })

  it('lists flagged passages by page, with Remove and a link to the note', async () => {
    const user = userEvent.setup()
    const onRemoveFlag = vi.fn()
    const onOpenNote = vi.fn()
    const flag = { slug: 'softmax', section: 'How it works', text: 'Raise e to each score.' }
    render(<HardSpotsView pack={pack} spots={[]} flags={[flag]} onSelectConcept={() => {}} onRemoveFlag={onRemoveFlag} confusionNote={{ id: 'note_abcd1234', onOpen: onOpenNote }} />)
    expect(screen.getByRole('region', { name: 'Pages you miss most' })).toHaveTextContent('Nothing yet.')
    const passages = screen.getByRole('region', { name: 'Passages that confused you' })
    expect(passages).toHaveTextContent('Softmax')
    expect(passages).toHaveTextContent('How it works“Raise e to each score.”')
    await user.click(screen.getByRole('button', { name: 'Remove: Raise e to each score.' }))
    expect(onRemoveFlag).toHaveBeenCalledWith(flag)
    await user.click(screen.getByRole('button', { name: 'Open the note' }))
    expect(onOpenNote).toHaveBeenCalledWith('new-group')
  })
})
