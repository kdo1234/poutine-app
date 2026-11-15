import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { RecurrencePicker } from './RecurrencePicker'

function Harness({ initial = '', onChange, format }: { initial?: string; onChange?: (value: string) => void; format?: 'cron' }) {
  const [value, setValue] = useState(initial)
  return (
    <RecurrencePicker
      {...(format ? { format } : {})}
      label={format ? 'When' : 'Recurrence'}
      value={value}
      onChange={(next) => {
        onChange?.(next)
        setValue(next)
      }}
    />
  )
}

describe('RecurrencePicker', () => {
  it('stores a known rule from the menu and does not rewrite a weekly string until a day changes', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness initial="weekly:fri,mon" onChange={onChange} />)

    expect(screen.getByRole('combobox', { name: 'Recurrence' })).toHaveValue('weekly')
    expect(screen.getByRole('checkbox', { name: 'Monday' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Friday' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Wednesday' })).not.toBeChecked()
    expect(onChange).not.toHaveBeenCalled()

    await user.click(screen.getByRole('checkbox', { name: 'Wednesday' }))
    expect(onChange).toHaveBeenCalledWith('weekly:mon,wed,fri')
    expect(screen.getByRole('combobox', { name: 'Recurrence' })).toHaveValue('weekly')
  })

  it('has no free-text Custom rule: a stored rule it cannot read shows as Does not repeat', () => {
    render(<Harness initial="every other tuesday" />)

    const menu = screen.getByRole('combobox', { name: 'Recurrence' })
    expect([...menu.querySelectorAll('option')].map((option) => option.textContent)).not.toContain('Custom')
    expect(menu).toHaveValue('none')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('picks daily, weekdays, monthly day 31, every N, and yearly without inventing a cron rule', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    await user.selectOptions(screen.getByRole('combobox', { name: 'Recurrence' }), 'daily')
    expect(onChange).toHaveBeenLastCalledWith('daily')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Recurrence' }), 'weekdays')
    expect(onChange).toHaveBeenLastCalledWith('weekdays')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Recurrence' }), 'monthly')
    expect(onChange).toHaveBeenLastCalledWith('monthly:1')
    // No Last day checkbox: 31 is the last day of every month, and the field says so.
    expect(screen.queryByRole('checkbox', { name: 'Last day of the month' })).not.toBeInTheDocument()
    expect(screen.getByText('31 = last day of the month')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Day of month' }), { target: { value: '31' } })
    expect(onChange).toHaveBeenLastCalledWith('monthly:31')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Recurrence' }), 'every')
    expect(onChange).toHaveBeenLastCalledWith('every:1')
    // A compact number field (1-999), stepped by the arrow keys and its stepper.
    const every = screen.getByRole('spinbutton', { name: 'Every N days' })
    expect(every).toHaveAttribute('min', '1')
    expect(every).toHaveAttribute('max', '999')
    expect(every.closest('.recurrence-picker-number')).not.toBeNull()
    fireEvent.change(every, { target: { value: '3' } })
    expect(onChange).toHaveBeenLastCalledWith('every:3')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Recurrence' }), 'yearly')
    expect(onChange).toHaveBeenLastCalledWith('yearly')
  })

  it('reports the stored string on blur, including a preset just chosen', async () => {
    const user = userEvent.setup()
    const onBlur = vi.fn()
    render(<RecurrencePicker label="Recurrence" value="" onChange={vi.fn()} onBlur={onBlur} />)

    await user.selectOptions(screen.getByRole('combobox', { name: 'Recurrence' }), 'weekly')
    fireEvent.blur(screen.getByRole('combobox', { name: 'Recurrence' }))
    expect(onBlur).toHaveBeenCalledWith(expect.stringMatching(/^weekly:(?:sun|mon|tue|wed|thu|fri|sat)$/u))
    expect(onBlur).not.toHaveBeenCalledWith('weekly')
  })
})

describe('RecurrencePicker — a routine\'s When (format cron, B15)', () => {
  it('picks a preset at a time and stores its cron, never an invalid one', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness format="cron" initial="0 5 * * *" onChange={onChange} />)
    const when = screen.getByRole('combobox', { name: 'When' })
    expect(when).toHaveValue('daily')
    expect(screen.getByLabelText('Time')).toHaveValue('05:00')

    await user.selectOptions(when, 'weekdays')
    expect(onChange).toHaveBeenLastCalledWith('0 5 * * 1-5')
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '07:30' } })
    expect(onChange).toHaveBeenLastCalledWith('30 7 * * 1-5')

    await user.selectOptions(when, 'weekly')
    expect(onChange).toHaveBeenLastCalledWith('30 7 * * 1')
    await user.click(screen.getByRole('checkbox', { name: 'Thursday' }))
    expect(onChange).toHaveBeenLastCalledWith('30 7 * * 1,4')
    await user.click(screen.getByRole('checkbox', { name: 'Thursday' }))
    await user.click(screen.getByRole('checkbox', { name: 'Monday' }))
    expect(onChange).toHaveBeenLastCalledWith('30 7 * * 1')

    await user.selectOptions(when, 'monthly')
    expect(onChange).toHaveBeenLastCalledWith('30 7 1 * *')
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Day of month' }), { target: { value: '31' } })
    expect(onChange).toHaveBeenLastCalledWith('30 7 1 * *')
  })

  it('gives the monthly Day of month field its own bounds and only the task picker its description', () => {
    const task = render(<RecurrencePicker label="Recurrence" value="monthly:5" describedBy="why" onChange={() => {}} />)
    const taskDay = screen.getByRole('spinbutton', { name: 'Day of month' })
    expect(taskDay).toHaveAttribute('max', '31')
    expect(taskDay).toHaveAttribute('min', '1')
    expect(taskDay).toHaveValue(5)
    expect(taskDay).toHaveAttribute('aria-describedby', 'why')
    task.unmount()

    render(<RecurrencePicker format="cron" label="When" value="30 7 5 * *" describedBy="why" onChange={() => {}} />)
    const cronDay = screen.getByRole('spinbutton', { name: 'Day of month' })
    expect(cronDay).toHaveAttribute('max', '28')
    expect(cronDay).toHaveValue(5)
    expect(cronDay).not.toHaveAttribute('aria-describedby')
  })

  it('opens a cron no preset reads in Advanced (cron), as editable text', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness format="cron" initial="*/15 9-17 * * 1-5" onChange={onChange} />)
    expect(screen.getByRole('combobox', { name: 'When' })).toHaveValue('advanced')
    const text = screen.getByRole('textbox', { name: 'Cron expression' })
    expect(text).toHaveValue('*/15 9-17 * * 1-5')
    await user.clear(text)
    await user.type(text, '0 6 * * *')
    expect(onChange).toHaveBeenLastCalledWith('0 6 * * *')
    // Still Advanced while typing: the text is not replaced by a preset under the caret.
    expect(screen.getByRole('combobox', { name: 'When' })).toHaveValue('advanced')
    await user.selectOptions(screen.getByRole('combobox', { name: 'When' }), 'daily')
    expect(screen.getByLabelText('Time')).toHaveValue('06:00')
  })
})
