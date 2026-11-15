import { act, fireEvent, render, screen } from '@testing-library/react'
import { Plus } from 'lucide-react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HandwritingRecognitionStatus,
  KeyboardAvoidingPanel,
  LongPressMenu,
  MobileReferenceInput,
  PaperRowEditor,
  PencilPageCanvas,
  PhoneScreenShell,
  TabletPanelShell,
  TouchActionButton,
} from './MobilePrimitives'
import { OptionalDatePicker } from './OptionalDatePicker'

describe('TouchActionButton', () => {
  it('uses the shared action button accessibility and touch class', () => {
    render(
      <TouchActionButton label="Add task" tooltip="Create task">
        <Plus size={16} />
      </TouchActionButton>,
    )

    const button = screen.getByRole('button', { name: 'Add task' })
    expect(button).toHaveClass('icon-button')
    expect(button).toHaveClass('touch-action-button')
    expect(button).not.toHaveAttribute('data-tooltip')
  })
})

describe('LongPressMenu', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens a viewport-clamped menu after a long press', () => {
    vi.useFakeTimers()
    const onOpen = vi.fn()
    render(
      <LongPressMenu
        menu={<button type="button" role="menuitem">Open</button>}
        delayMs={300}
        onOpen={onOpen}
      >
        <button type="button">Row</button>
      </LongPressMenu>,
    )

    fireEvent.pointerDown(screen.getByText('Row'), { clientX: 24, clientY: 48 })
    act(() => {
      vi.advanceTimersByTime(299)
    })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.getByRole('menu')).toHaveClass('long-press-menu')
    expect(screen.getByRole('menuitem', { name: 'Open' })).toBeInTheDocument()
    expect(onOpen).toHaveBeenCalledWith({ x: 24, y: 48 })
  })

  it('cancels pending long press on pointer release', () => {
    vi.useFakeTimers()
    render(
      <LongPressMenu menu={<button type="button" role="menuitem">Open</button>} delayMs={300}>
        <button type="button">Row</button>
      </LongPressMenu>,
    )

    fireEvent.pointerDown(screen.getByText('Row'), { clientX: 24, clientY: 48 })
    fireEvent.pointerUp(screen.getByText('Row'))
    act(() => {
      vi.advanceTimersByTime(300)
    })

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('opens from the native context menu gesture', () => {
    render(
      <LongPressMenu menu={<button type="button" role="menuitem">Open</button>}>
        <button type="button">Row</button>
      </LongPressMenu>,
    )

    fireEvent.contextMenu(screen.getByText('Row'), { clientX: 30, clientY: 60 })

    expect(screen.getByRole('menuitem', { name: 'Open' })).toBeInTheDocument()
  })
})

describe('MobileReferenceInput', () => {
  it('delegates to the shared object reference field', () => {
    const onChange = vi.fn()
    render(<MobileReferenceInput kind="task" label="Task" value="task_123" onChange={onChange} />)

    const input = screen.getByLabelText('Task')
    fireEvent.change(input, { target: { value: 'task_456' } })

    expect(onChange).toHaveBeenCalledWith('task_456')
  })
})

describe('OptionalDatePicker', () => {
  it('renders the native date input when empty with no clear button', () => {
    const onChange = vi.fn()
    render(<OptionalDatePicker label="Due date" value="" onChange={onChange} />)

    expect(screen.getByLabelText('Due date')).toHaveValue('')
    // Button is in DOM but aria-hidden and display:none when empty — not accessible
    expect(screen.queryByRole('button', { name: 'Clear date' })).toBeNull()
  })

  it('shows the label as a placeholder only while no date is set', () => {
    const onChange = vi.fn()
    const { rerender } = render(<OptionalDatePicker label="Due date" value="" onChange={onChange} />)

    // The placeholder span stays in the accessibility tree and names the input while it shows
    expect(screen.getByText('Due date')).toBeInTheDocument()
    expect(screen.getByLabelText('Due date')).toHaveAttribute('type', 'date')

    rerender(<OptionalDatePicker label="Due date" value="2026-05-26" onChange={onChange} />)
    expect(screen.queryByText('Due date')).toBeNull()
    expect(screen.getByLabelText('Due date')).toHaveAttribute('type', 'date')
  })

  it('does not call showPicker on tap — iOS opens the native picker via its own gesture path', () => {
    const onChange = vi.fn()
    render(<OptionalDatePicker label="Due date" value="" onChange={onChange} />)

    const input = screen.getByLabelText('Due date') as HTMLInputElement
    input.showPicker = vi.fn()
    fireEvent.pointerDown(input)
    fireEvent.pointerUp(input)

    expect(input.showPicker).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('renders the date input and clear button when set', () => {
    const onChange = vi.fn()
    render(<OptionalDatePicker label="Due date" value="2026-05-26" onChange={onChange} />)

    expect(screen.getByLabelText('Due date')).toHaveValue('2026-05-26')
    const clearButton = screen.getByRole('button', { name: 'Clear date' })
    fireEvent.click(clearButton)

    expect(onChange).toHaveBeenCalledWith('')
  })

  it('propagates a real date value change', () => {
    const onChange = vi.fn()
    render(<OptionalDatePicker label="Due date" value="2026-05-26" onChange={onChange} />)

    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-06-01' } })

    expect(onChange).toHaveBeenCalledWith('2026-06-01')
  })

  it('propagates an empty-string change (native Reset clears a set date)', () => {
    const onChange = vi.fn()
    render(<OptionalDatePicker label="Due date" value="2026-05-26" onChange={onChange} />)

    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '' } })

    expect(onChange).toHaveBeenCalledWith('')
  })

  it('does not call onChange when the empty-to-empty change fires on an already-empty field', () => {
    const onChange = vi.fn()
    render(<OptionalDatePicker label="Due date" value="" onChange={onChange} />)

    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '' } })

    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('KeyboardAvoidingPanel', () => {
  it('provides a shared keyboard-avoiding shell class', () => {
    render(<KeyboardAvoidingPanel className="composer-panel" mode="chat"><textarea aria-label="Prompt" /></KeyboardAvoidingPanel>)

    const panel = screen.getByLabelText('Prompt').closest('.keyboard-avoiding-panel')
    expect(panel).toHaveClass('composer-panel')
    expect(panel).toHaveClass('keyboard-avoiding-panel-chat')
    expect(panel).toHaveAttribute('data-keyboard-mode', 'chat')
  })
})

describe('PhoneScreenShell', () => {
  it('renders a phone navigation header, back action, and body', () => {
    const onBack = vi.fn()
    render(
      <PhoneScreenShell title="Tasks" actions={<button type="button">New</button>} onBack={onBack}>
        <p>Task list</p>
      </PhoneScreenShell>,
    )

    expect(screen.getByRole('region', { name: 'Tasks' })).toHaveClass('phone-navigation-shell')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Task list')).toBeInTheDocument()
  })
})

describe('TabletPanelShell', () => {
  it('renders adaptive primary and secondary panels', () => {
    render(<TabletPanelShell primary={<p>Main</p>} secondary={<p>Detail</p>} />)

    expect(screen.getByRole('region', { name: 'Tablet panels' })).toHaveClass('has-secondary-panel')
    expect(screen.getByText('Main').closest('.tablet-panel-primary')).toBeInTheDocument()
    expect(screen.getByText('Detail').closest('.tablet-panel-secondary')).toBeInTheDocument()
  })
})

describe('PencilPageCanvas', () => {
  it('renders a labeled canvas with stable tool metadata and overlay content', () => {
    const onPointerDown = vi.fn()
    render(
      <PencilPageCanvas label="Ink canvas" width={640} height={480} tool="highlighter" onPointerDown={onPointerDown}>
        <button type="button">Undo</button>
      </PencilPageCanvas>,
    )

    const canvas = screen.getByLabelText('Ink canvas')
    expect(canvas).toHaveClass('pencil-page-canvas')
    expect(canvas).toHaveAttribute('width', '640')
    expect(canvas).toHaveAttribute('height', '480')
    expect(canvas).toHaveAttribute('data-tool', 'highlighter')
    expect(screen.getByRole('button', { name: 'Undo' }).closest('.pencil-page-canvas-overlay')).toBeInTheDocument()

    fireEvent.pointerDown(canvas)
    expect(onPointerDown).toHaveBeenCalledTimes(1)
  })

  it('suppresses pointer handlers when disabled', () => {
    const onPointerDown = vi.fn()
    render(<PencilPageCanvas label="Ink canvas" disabled onPointerDown={onPointerDown} />)

    fireEvent.pointerDown(screen.getByLabelText('Ink canvas'))

    expect(onPointerDown).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Ink canvas').closest('.pencil-page-canvas-shell')).toHaveClass('is-disabled')
  })
})

describe('PaperRowEditor', () => {
  it('edits shared page row values without owning persistence', () => {
    const onChange = vi.fn()
    render(<PaperRowEditor value={{ kind: 'task', title: 'Buy milk', body: 'Use the page row', urgent: false, dueDate: '' }} onChange={onChange} />)

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Buy oat milk' } })
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'task', title: 'Buy oat milk', body: 'Use the page row', urgent: false, dueDate: '' })

    fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Updated body' } })
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'task', title: 'Buy milk', body: 'Updated body', urgent: false, dueDate: '' })

    fireEvent.click(screen.getByLabelText('Urgent'))
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'task', title: 'Buy milk', body: 'Use the page row', urgent: true, dueDate: '' })

    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-05-27' } })
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'task', title: 'Buy milk', body: 'Use the page row', urgent: false, dueDate: '2026-05-27' })
  })

  it('hides task-only fields for note rows', () => {
    const onChange = vi.fn()
    render(<PaperRowEditor value={{ kind: 'note', title: 'Meeting notes' }} onChange={onChange} />)

    expect(screen.queryByLabelText('Urgent')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Row type'), { target: { value: 'task' } })

    expect(onChange).toHaveBeenCalledWith({ kind: 'task', title: 'Meeting notes' })
  })
})

describe('HandwritingRecognitionStatus', () => {
  it('announces non-error recognition states as status text', () => {
    render(<HandwritingRecognitionStatus state="recognizing" />)

    expect(screen.getByRole('status')).toHaveTextContent('HTR')
    expect(screen.getByRole('status')).toHaveClass('is-recognizing')
  })

  it('announces normalization phase without changing recognizing status', () => {
    render(<HandwritingRecognitionStatus state="recognizing" phase="norm" />)

    expect(screen.getByRole('status')).toHaveTextContent('Norm')
    expect(screen.getByRole('status')).toHaveClass('is-recognizing')
  })

  it('announces pending recognition phases without changing recognizing status', () => {
    const { rerender } = render(<HandwritingRecognitionStatus state="recognizing" phase="htrWait" />)

    expect(screen.getByRole('status')).toHaveTextContent('HTR wait')
    expect(screen.getByRole('status')).toHaveClass('is-recognizing')

    rerender(<HandwritingRecognitionStatus state="recognizing" phase="normWait" />)

    expect(screen.getByRole('status')).toHaveTextContent('Norm wait')
    expect(screen.getByRole('status')).toHaveClass('is-recognizing')
  })

  it('announces recognition errors with alert semantics', () => {
    render(<HandwritingRecognitionStatus state="error" error="No handwriting found" />)

    expect(screen.getByRole('alert')).toHaveTextContent('No handwriting found')
    expect(screen.getByRole('alert')).toHaveClass('handwriting-recognition-status')
  })
})
