import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NoteContentsButton } from './NoteContentsMenu'
import type { NoteHeading } from './MarkdownBodyEditorModel'

const heading = (id: string, text: string, level: NoteHeading['level']): NoteHeading => ({ id, text, level, lineIndex: 0 })

describe('NoteContentsButton', () => {
  afterEach(() => vi.restoreAllMocks())

  it('gives a row a tooltip only when its text is cut off', () => {
    // jsdom lays nothing out: the long heading's text is wider than its box, the short one fits.
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return (this.textContent ?? '').length > 20 ? 400 : 60
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 200)
    const long = 'Spring beds and the long list of seedlings to start indoors'
    render(
      <NoteContentsButton
        contents={{ headings: [heading('a', 'Autumn', 2), heading('s', long, 2)], activeHeadingId: 'a', onSelect: vi.fn() }}
        disabled={false}
        iconSize={20}
        iconStrokeWidth={1.2}
        tooltip={false}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Contents' }))
    const menu = screen.getByRole('menu', { name: 'Contents' })

    expect(within(menu).getByRole('menuitem', { name: '1 Autumn' })).not.toHaveAttribute('title')
    expect(within(menu).getByRole('menuitem', { name: `2 ${long}` })).toHaveAttribute('title', long)
  })
})
