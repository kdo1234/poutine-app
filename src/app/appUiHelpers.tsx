import { requestRendererFlush } from '../services/rendererVaultFlush'
import type { OpenPanelMenuState, WorkspaceOpenMode } from './types'
import { appErrorEntry, type ShowAppError } from '../services/vaultFileErrorMessage'

export interface RestartAppDeps {
  showAppError: ShowAppError
}

const uiFlushUnsavedDataTimeoutMs = 10_000

async function flushUnsavedDataFromUi(reason: string, timeoutMs = uiFlushUnsavedDataTimeoutMs) {
  await requestRendererFlush(reason, timeoutMs)
}

export async function restartApp(deps: RestartAppDeps) {
  if (!window.poutine?.reopenApp) return
  try {
    await flushUnsavedDataFromUi('restart-button')
    await window.poutine.reopenApp()
  } catch (error) {
    deps.showAppError(appErrorEntry('Poutine restart', error, 'restart-app-failed'), { supersedes: 'restart' })
  }
}

export interface ChooseOpenPanelOptionDeps {
  openPanelMenu: OpenPanelMenuState
  setOpenPanelMenu: (state: OpenPanelMenuState) => void
}

export function chooseOpenPanelOption(
  option: { mode?: WorkspaceOpenMode; action?: () => void },
  deps: ChooseOpenPanelOptionDeps,
) {
  const menu = deps.openPanelMenu
  deps.setOpenPanelMenu(null)
  if (option.action) {
    option.action()
    return
  }
  if (option.mode) menu?.onOpen(option.mode)
}
