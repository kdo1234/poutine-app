import { afterEach, describe, expect, it, vi } from 'vitest'

async function loadConfirmDestructive() {
  vi.resetModules()
  return import('./confirmDestructive')
}

describe('confirmDestructiveAction', () => {
  it('chooses the delete warning from the undoable flag', async () => {
    const { deleteConfirmationText } = await loadConfirmDestructive()
    const undoable = deleteConfirmationText('task "Pay rent"', true)
    const permanent = deleteConfirmationText('API key')
    expect(undoable.title).toBe('Delete task "Pay rent"')
    expect(undoable.message).toBe('You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.')
    expect(undoable.message).not.toMatch(/cannot be undone/i)
    expect(permanent.message).toBe('This cannot be undone.')
    expect(deleteConfirmationText('note "Plans"', true, 'The remote keeps its history.').message).toBe('You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine. The remote keeps its history.')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    delete (window as unknown as { poutine?: unknown }).poutine
  })

  it.each([true, false])('answers with the platform dialog (confirmed: %s)', async (answer) => {
    const confirmDestructive = vi.fn(async () => ({ confirmed: answer }))
    ;(window as unknown as { poutine?: unknown }).poutine = { confirmDestructive }
    const { confirmDestructiveAction } = await loadConfirmDestructive()
    const options = { title: 'Delete task', message: 'This cannot be undone.', confirmTitle: 'Delete' }

    await expect(confirmDestructiveAction(options)).resolves.toBe(answer)

    expect(confirmDestructive).toHaveBeenCalledWith(options)
  })

  it('returns the choice index, and nothing when the dialog is cancelled or missing', async () => {
    const confirmDestructive = vi.fn(async (): Promise<{ confirmed: boolean; choice?: number }> => ({ confirmed: true, choice: 1 }))
    ;(window as unknown as { poutine?: unknown }).poutine = { confirmDestructive }
    const { confirmDestructiveChoice } = await loadConfirmDestructive()
    const options = { title: 'Merge 2 notes', message: 'This merge can be undone.', choices: ['Alpha', 'Beta'], defaultChoice: 0 }

    await expect(confirmDestructiveChoice(options)).resolves.toBe(1)
    expect(confirmDestructive).toHaveBeenCalledWith(options)

    confirmDestructive.mockResolvedValueOnce({ confirmed: false })
    await expect(confirmDestructiveChoice(options)).resolves.toBeNull()
    delete (window as unknown as { poutine?: unknown }).poutine
    await expect(confirmDestructiveChoice(options)).resolves.toBeNull()
  })

  it('refuses without a platform: no window.confirm and no in-page dialog (CW1)', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    const { confirmDestructiveAction } = await loadConfirmDestructive()

    await expect(confirmDestructiveAction({ title: 'Delete note', message: 'This cannot be undone.' })).resolves.toBe(false)

    expect(confirm).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  })
})
