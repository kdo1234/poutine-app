// Native dialogs (open/save panels, message boxes) in automated runs.
//
// A native dialog is a window-modal sheet: while it is up, CDP input to the page is
// swallowed and nothing in the renderer can close it, so an e2e spec or an audit crawl
// that clicks "Choose…", "New attachment" or "Delete" would stall until its timeout — and
// the sheet would sit on the automation display. Automated runs (the Electron e2e harness)
// set POUTINE_NATIVE_DIALOG_LOG to a file: every native dialog is then appended there as
// one JSON line and answered as if the user cancelled it (no files, Cancel button),
// without showing anything. Like POUTINE_EXTERNAL_OPEN_LOG (electron/externalOpen.ts).
// An e2e spec that must pick a folder, or accept a confirm (a destructive one included), queues
// the answer first (`answerNextOpenDialog`, `answerNextMessageBox`), reached only through the
// test control socket of a temporary, unpackaged profile: electron/testControl.ts. Without the
// guard (a packaged build drops POUTINE_NATIVE_DIALOG_LOG, electron/devOnlyEnv.ts) an answer
// cannot even be queued: the user's own dialog is the only one that answers.
import { appendBytesSync } from './atomicWrite'
import { launchSeam } from './devOnlyEnv'
import type { Dialog, MessageBoxOptions, OpenDialogOptions, SaveDialogOptions } from 'electron'

type NativeDialogKind = 'open' | 'save' | 'message-box'

type NativeDialogRecord = { kind: NativeDialogKind; title?: string; message?: string; answered?: string }

type DialogLike = Pick<Dialog, 'showOpenDialog' | 'showSaveDialog' | 'showMessageBox' | 'showOpenDialogSync' | 'showSaveDialogSync' | 'showMessageBoxSync'>

/** Electron's overloads take an optional parent window first. */
function optionsArg<T>(args: unknown[]): T {
  return (args.length > 1 ? args[1] : args[0]) as T
}

/** Set once `installNativeDialogGuard` replaced the dialogs; until then nothing may be queued. */
let guardInstalled = false

function requireGuard() {
  if (!guardInstalled) throw new Error('Native dialogs are answered only in automated runs (POUTINE_NATIVE_DIALOG_LOG).')
}

const queuedOpenAnswers: string[] = []

/** The next guarded open dialog answers `path` as the user's pick (automated runs only). */
export function answerNextOpenDialog(path: string) {
  requireGuard()
  if (typeof path !== 'string' || !path.trim()) throw new Error('An open-dialog answer needs a path.')
  queuedOpenAnswers.push(path)
}

const queuedMessageBoxAnswers: string[] = []

/**
 * The next guarded message box answers the button labelled `button` (automated runs only). A
 * box without that button is answered Cancel, and the answer is dropped, so a spec that queued
 * it for another box fails on the confirm it expected, never on a later one.
 */
export function answerNextMessageBox(button: string) {
  requireGuard()
  if (typeof button !== 'string' || !button.trim()) throw new Error('A message-box answer needs a button label.')
  queuedMessageBoxAnswers.push(button)
}

let holdNextBox = false
const heldReleases: Array<() => void> = []

/**
 * The next guarded async message box is recorded at once but its promise stays pending until
 * `releaseHeldMessageBoxes`, so a spec can do something (take a lock) between the confirm
 * appearing and the app acting on it (automated runs only).
 */
export function holdNextMessageBox() {
  requireGuard()
  holdNextBox = true
}

/** Lets every held message box resolve with the answer it was recorded with. */
export function releaseHeldMessageBoxes() {
  requireGuard()
  holdNextBox = false
  for (const release of heldReleases.splice(0)) release()
}

/** Replaces the dialog methods when POUTINE_NATIVE_DIALOG_LOG is set. Returns whether it did. */
export function installNativeDialogGuard(
  target: DialogLike,
  env: NodeJS.ProcessEnv = process.env,
  appendLine: (file: string, line: string) => void = appendBytesSync,
): boolean {
  const logFile = launchSeam(env, 'POUTINE_NATIVE_DIALOG_LOG')?.trim()
  if (!logFile) return false
  const record = (entry: NativeDialogRecord) => appendLine(logFile, `${JSON.stringify(entry)}\n`)
  const cancelResponse = (options: MessageBoxOptions) => {
    if (typeof options.cancelId === 'number') return options.cancelId
    const cancelIndex = (options.buttons ?? []).findIndex((label) => /cancel|no|don.t/iu.test(label))
    return cancelIndex >= 0 ? cancelIndex : 0
  }
  const open = (...args: unknown[]) => {
    const options = optionsArg<OpenDialogOptions>(args)
    record({ kind: 'open', title: options?.title, message: options?.message })
  }
  const save = (...args: unknown[]) => {
    const options = optionsArg<SaveDialogOptions>(args)
    record({ kind: 'save', title: options?.title, message: options?.message })
  }
  const box = (...args: unknown[]) => {
    const options = optionsArg<MessageBoxOptions>(args) ?? { message: '' }
    const queued = queuedMessageBoxAnswers.shift()
    const answer = queued === undefined ? -1 : (options.buttons ?? []).indexOf(queued)
    record({ kind: 'message-box', title: options.title, message: options.message, ...(answer >= 0 ? { answered: queued } : {}) })
    return answer >= 0 ? answer : cancelResponse(options)
  }
  const mutable = target as unknown as Record<string, unknown>
  mutable.showOpenDialog = (...args: unknown[]) => {
    open(...args)
    const answer = queuedOpenAnswers.shift()
    return Promise.resolve(answer ? { canceled: false, filePaths: [answer] } : { canceled: true, filePaths: [] })
  }
  mutable.showOpenDialogSync = (...args: unknown[]) => { open(...args); return undefined }
  mutable.showSaveDialog = (...args: unknown[]) => { save(...args); return Promise.resolve({ canceled: true, filePath: '' }) }
  mutable.showSaveDialogSync = (...args: unknown[]) => { save(...args); return '' }
  mutable.showMessageBox = async (...args: unknown[]) => {
    const hold = holdNextBox
    holdNextBox = false
    const response = box(...args)
    if (hold) await new Promise<void>((resolve) => { heldReleases.push(resolve) })
    return { response, checkboxChecked: false }
  }
  mutable.showMessageBoxSync = (...args: unknown[]) => box(...args)
  guardInstalled = true
  return true
}
