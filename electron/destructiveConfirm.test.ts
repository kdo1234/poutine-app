import { describe, expect, it, vi } from 'vitest'
import { confirmDestructiveInMain, destructiveConfirmMessageBox } from './destructiveConfirm'

describe('destructive confirm message box (CW1)', () => {
  it('names the action, separates title and message, and defaults to Cancel', () => {
    expect(destructiveConfirmMessageBox({ title: 'Restore Vault From Backup?', message: 'A safety backup is saved first.', confirmTitle: 'Restore' })).toEqual({
      type: 'warning',
      message: 'Restore Vault From Backup?',
      detail: 'A safety backup is saved first.',
      buttons: ['Restore', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    expect(destructiveConfirmMessageBox({ title: 'Delete note', message: 'You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.' })?.buttons).toEqual(['Delete', 'Cancel'])
  })

  it.each([
    [0, true],
    [1, false],
  ])('answers response %i as confirmed: %s', async (response, confirmed) => {
    const show = vi.fn(async () => ({ response }))
    await expect(confirmDestructiveInMain({ title: 'Delete Chat', message: 'This cannot be undone.' }, show)).resolves.toEqual({ confirmed })
    expect(show).toHaveBeenCalledTimes(1)
  })

  it('offers each merge title, keeps the default survivor on Return, and cancels on the last button', async () => {
    expect(destructiveConfirmMessageBox({
      title: 'Merge 2 notes',
      message: 'Keep "Alpha". This merge can be undone.',
      choices: ['Alpha', 'Beta'],
      defaultChoice: 0,
      cancelTitle: 'Cancel',
    })).toEqual({
      type: 'warning',
      message: 'Merge 2 notes',
      detail: 'Keep "Alpha". This merge can be undone.',
      buttons: ['Alpha', 'Beta', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    })
    const show = vi.fn()
      .mockResolvedValueOnce({ response: 1 })
      .mockResolvedValueOnce({ response: 2 })
    const input = { title: 'Merge 2 notes', message: 'Keep "Alpha". This merge can be undone.', choices: ['Alpha', 'Beta'] }
    await expect(confirmDestructiveInMain(input, show)).resolves.toEqual({ confirmed: true, choice: 1 })
    await expect(confirmDestructiveInMain(input, show)).resolves.toEqual({ confirmed: false })
  })

  it.each([null, 'Delete?', {}, { title: '', message: 'x' }, { title: 'Delete', message: 3 }, { title: 'Merge', message: 'x', choices: [''] }])('refuses malformed renderer input %j without a box', async (input) => {
    const show = vi.fn(async () => ({ response: 0 }))
    await expect(confirmDestructiveInMain(input, show)).resolves.toEqual({ confirmed: false })
    expect(show).not.toHaveBeenCalled()
  })
})
