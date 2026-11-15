import { describe, expect, it, vi } from 'vitest'
import { answerNextMessageBox, answerNextOpenDialog, holdNextMessageBox, installNativeDialogGuard, releaseHeldMessageBoxes } from './nativeDialogGuard'
import { applyPackagedEnvPolicy } from './devOnlyEnv'
import { at } from '../src/test/at';

function fakeDialog() {
  return {
    showOpenDialog: vi.fn(async (..._args: unknown[]) => ({ canceled: false, filePaths: ['/real/pick'] })),
    showSaveDialog: vi.fn(async (..._args: unknown[]) => ({ canceled: false, filePath: '/real/save' })),
    showMessageBox: vi.fn(async (..._args: unknown[]) => ({ response: 1, checkboxChecked: false })),
    showOpenDialogSync: vi.fn((..._args: unknown[]) => ['/real/pick']),
    showSaveDialogSync: vi.fn((..._args: unknown[]) => '/real/save'),
    showMessageBoxSync: vi.fn((..._args: unknown[]) => 1),
  }
}

describe('installNativeDialogGuard', () => {
  // Without the e2e harness's POUTINE_NATIVE_DIALOG_LOG (never set, or dropped by a packaged
  // build's env policy) the guard stays out: the user's own dialogs answer, and no answer can be
  // queued for a confirm. A fresh module, so no earlier install leaks in.
  it.each<[string, () => NodeJS.ProcessEnv]>([
    ['unset', () => ({})],
    ['dropped by a packaged build', () => {
      const env: NodeJS.ProcessEnv = { POUTINE_NATIVE_DIALOG_LOG: '/tmp/dialogs.log' }
      applyPackagedEnvPolicy(true, env)
      return env
    }],
  ])('leaves the real dialogs alone and queues no answer when the test flag is %s', async (_name, launchEnv) => {
    vi.resetModules()
    const fresh = await import('./nativeDialogGuard')
    const env = launchEnv()
    const dialog = fakeDialog()
    const appendLine = vi.fn()
    expect(fresh.installNativeDialogGuard(dialog as never, env, appendLine)).toBe(false)
    expect(() => fresh.answerNextMessageBox('Delete')).toThrow(/only in automated runs/u)
    expect(() => fresh.answerNextOpenDialog('/vaults/Work')).toThrow(/only in automated runs/u)
    await expect(dialog.showMessageBox({ message: 'Delete task?', buttons: ['Cancel', 'Delete'] })).resolves.toEqual({ response: 1, checkboxChecked: false })
    await expect(dialog.showOpenDialog({})).resolves.toEqual({ canceled: false, filePaths: ['/real/pick'] })
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
    expect(appendLine).not.toHaveBeenCalled()
  })

  it('records every native dialog and answers it as cancelled, with or without a parent window', async () => {
    const dialog = fakeDialog()
    const lines: string[] = []
    const real = { ...dialog }
    expect(installNativeDialogGuard(dialog as never, { POUTINE_NATIVE_DIALOG_LOG: '/tmp/dialogs.log' }, (_file, line) => lines.push(line))).toBe(true)

    const guarded = dialog as unknown as Record<string, (...args: unknown[]) => unknown>
    await expect(at(guarded, 'showOpenDialog')({ title: 'Choose a vault' })).resolves.toEqual({ canceled: true, filePaths: [] })
    await expect(at(guarded, 'showSaveDialog')({ id: 1 }, { title: 'Export' })).resolves.toEqual({ canceled: true, filePath: '' })
    await expect(at(guarded, 'showMessageBox')({ message: 'Delete task?', buttons: ['Delete', 'Cancel'] })).resolves.toEqual({ response: 1, checkboxChecked: false })
    expect(at(guarded, 'showMessageBoxSync')({ message: 'Quit?', buttons: ['Quit', 'Stay'], cancelId: 1 })).toBe(1)
    expect(at(guarded, 'showOpenDialogSync')({})).toBeUndefined()

    expect(real.showOpenDialog).not.toHaveBeenCalled()
    expect(real.showMessageBox).not.toHaveBeenCalled()
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { kind: 'open', title: 'Choose a vault' },
      { kind: 'save', title: 'Export' },
      { kind: 'message-box', message: 'Delete task?' },
      { kind: 'message-box', message: 'Quit?' },
      { kind: 'open' },
    ])
  })

  it('answers the next open dialog with a queued pick once, then cancels again', async () => {
    const dialog = fakeDialog()
    installNativeDialogGuard(dialog as never, { POUTINE_NATIVE_DIALOG_LOG: '/tmp/dialogs.log' }, () => undefined)
    const guarded = dialog as unknown as Record<string, (...args: unknown[]) => unknown>
    answerNextOpenDialog('/vaults/Work')
    await expect(at(guarded, 'showOpenDialog')({ title: 'Choose a Poutine vault' })).resolves.toEqual({ canceled: false, filePaths: ['/vaults/Work'] })
    await expect(at(guarded, 'showOpenDialog')({ title: 'Choose a Poutine vault' })).resolves.toEqual({ canceled: true, filePaths: [] })
    expect(() => answerNextOpenDialog('  ')).toThrow(/needs a path/u)
  })

  it('answers the next message box with the queued button once, a box without it Cancel, then Cancel again', async () => {
    const dialog = fakeDialog()
    const lines: string[] = []
    installNativeDialogGuard(dialog as never, { POUTINE_NATIVE_DIALOG_LOG: '/tmp/dialogs.log' }, (_file, line) => lines.push(line))
    const guarded = dialog as unknown as Record<string, (...args: unknown[]) => unknown>
    const confirm = { message: 'Delete task?', buttons: ['Cancel', 'Delete'], cancelId: 0 }
    answerNextMessageBox('Delete')
    await expect(at(guarded, 'showMessageBox')({ id: 1 }, confirm)).resolves.toEqual({ response: 1, checkboxChecked: false })
    await expect(at(guarded, 'showMessageBox')(confirm)).resolves.toEqual({ response: 0, checkboxChecked: false })
    answerNextMessageBox('Quit')
    expect(at(guarded, 'showMessageBoxSync')(confirm)).toBe(0)
    expect(at(guarded, 'showMessageBoxSync')(confirm)).toBe(0)
    expect(lines.map((line) => JSON.parse(line).answered)).toEqual(['Delete', undefined, undefined, undefined])
    expect(() => answerNextMessageBox(' ')).toThrow(/needs a button label/u)
  })

  it('keeps a held message box pending, recorded with its answer, until released', async () => {
    const dialog = fakeDialog()
    const lines: string[] = []
    installNativeDialogGuard(dialog as never, { POUTINE_NATIVE_DIALOG_LOG: '/tmp/dialogs.log' }, (_file, line) => lines.push(line))
    const guarded = dialog as unknown as Record<string, (...args: unknown[]) => unknown>
    const confirm = { message: 'Delete task?', buttons: ['Cancel', 'Delete'], cancelId: 0 }
    answerNextMessageBox('Delete')
    holdNextMessageBox()
    let settled = false
    const box = (at(guarded, 'showMessageBox')(confirm) as Promise<unknown>).then((value) => { settled = true; return value })
    await Promise.resolve()
    expect(lines.map((line) => JSON.parse(line).answered)).toEqual(['Delete'])
    expect(settled).toBe(false)
    releaseHeldMessageBoxes()
    await expect(box).resolves.toEqual({ response: 1, checkboxChecked: false })
    // Only the one box was held.
    await expect(at(guarded, 'showMessageBox')(confirm)).resolves.toEqual({ response: 0, checkboxChecked: false })
  })
})
