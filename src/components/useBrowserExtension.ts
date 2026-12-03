import { useState } from 'react'
import type { BrowserExtensionFailureReason, MacShareExtensionStatus } from '../platform/hostIntegrationTypes'
import { appErrorEntry, type ShowAppError, appErrorDetailEntry } from '../services/vaultFileErrorMessage'

/** The sentence for a closed browser or share-extension installer failure (UI-4). */
function browserExtensionFailureMessage(reason: BrowserExtensionFailureReason | undefined, extensionPath?: string): string {
  switch (reason) {
    case 'mac-share-unsupported': return 'Mac share extension setup is only available on macOS.'
    case 'safari-unsupported': return 'Safari extension installation is only available on macOS.'
    case 'chrome-manifest-missing': return `Chrome extension manifest was not found at ${extensionPath ?? 'the extension folder'}.`
    case 'safari-manifest-missing': return `Safari extension source manifest was not found at ${extensionPath ?? 'the extension folder'}.`
    default: return 'Unable to open the extension installer.'
  }
}

/** The sidebar's Mac Share button. Absent when this host has no share extension, or when it is already enabled. */
export function macShareSidebarAction(status: MacShareExtensionStatus | null, shareExtension: boolean): MacShareExtensionStatus | null {
  if (!shareExtension || !status || status.enabled) return null
  return status
}

export type BrowserExtensionNotice = {
  title: string
  message: string
  browser?: BrowserExtensionBrowser
  target?: 'browser' | 'mac-share'
  extensionPath?: string
  openLabel?: string
  steps?: string[]
} | null

export interface UseBrowserExtensionDeps {
  showAppError: ShowAppError
}

export function useBrowserExtension(deps: UseBrowserExtensionDeps) {
  const { showAppError } = deps
  const [browserExtensionNotice, setBrowserExtensionNotice] = useState<BrowserExtensionNotice>(null)
  const [browserExtensionStatus, setBrowserExtensionStatus] = useState<BrowserExtensionStatus | null>(null)
  const [macShareExtensionStatus, setMacShareExtensionStatus] = useState<MacShareExtensionStatus | null>(null)

  async function openBrowserExtensionInstaller(browser: BrowserExtensionBrowser) {
    try {
      const result = await window.poutine?.openBrowserExtensionInstaller?.(browser)
      if (result?.message) {
        setBrowserExtensionNotice({
          title: result.title ?? 'Browser extension',
          message: result.message,
          browser: result.browser,
          extensionPath: result.extensionPath,
          openLabel: result.openLabel,
          steps: result.steps,
        })
      }
      if (result && !result.ok) showAppError(appErrorDetailEntry('Browser extension', browserExtensionFailureMessage(result.reason, result.extensionPath)), { supersedes: 'open' })
    } catch (error) {
      showAppError(appErrorEntry('Browser extension', error, 'browser-extension-installer-open-failed'), { supersedes: 'open' })
    }
  }

  async function openBrowserExtensionTarget(browser: BrowserExtensionBrowser) {
    try {
      await window.poutine?.openBrowserExtensionTarget?.(browser)
    } catch (error) {
      showAppError(appErrorEntry('Browser extension', error, 'browser-extension-target-open-failed'), { supersedes: 'open' })
    }
  }

  async function openMacShareExtensionInstaller() {
    try {
      const result = await window.poutine?.openMacShareExtensionInstaller?.()
      if (result?.message) {
        setBrowserExtensionNotice({
          title: result.title ?? 'Mac Share Extension',
          message: result.message,
          target: 'mac-share',
          extensionPath: result.extensionPath,
          openLabel: result.openLabel,
          steps: result.steps,
        })
      }
      if (window.poutine?.macShareExtensionStatus) setMacShareExtensionStatus(await window.poutine.macShareExtensionStatus())
      if (result && !result.ok) showAppError(appErrorDetailEntry('Mac Share Extension', browserExtensionFailureMessage(result.reason, result.extensionPath)), { supersedes: 'open' })
    } catch (error) {
      showAppError(appErrorEntry('Mac Share Extension', error, 'share-extension-settings-open-failed'), { supersedes: 'open' })
    }
  }

  async function openMacShareExtensionTarget() {
    try {
      await window.poutine?.openMacShareExtensionTarget?.()
    } catch (error) {
      showAppError(appErrorEntry('Mac Share Extension', error, 'share-extension-settings-open-failed'), { supersedes: 'open' })
    }
  }

  return {
    browserExtensionNotice,
    setBrowserExtensionNotice,
    browserExtensionStatus,
    setBrowserExtensionStatus,
    macShareExtensionStatus,
    setMacShareExtensionStatus,
    openBrowserExtensionInstaller,
    openBrowserExtensionTarget,
    openMacShareExtensionInstaller,
    openMacShareExtensionTarget,
  }
}
