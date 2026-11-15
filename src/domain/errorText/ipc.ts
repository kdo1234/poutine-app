import type { IpcErrorCode } from './errorCodes'

/** A packaged helper or bundled component that is not there, whatever the raw text said. */
export const incompleteInstallCopy = 'This copy of Poutine is incomplete. Reinstall Poutine.'

export const ipcErrorText = {
  'ipc.incomplete-install': incompleteInstallCopy,
  /** X#8: a renderer call whose arguments do not match the channel table (src/platform/ipcChannels.ts). */
  'ipc.bad-argument': 'Poutine refused a malformed request from its window.',
} as const satisfies Record<IpcErrorCode, string>
