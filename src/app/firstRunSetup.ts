import type { DeviceClass } from './deviceClass'
import { isMobileDeviceClass } from './deviceClass'
import { noVaultSelectedLabel } from '../domain/vaultSelection'

export type FirstRunCheckStatus = 'passed' | 'pending' | 'failed' | 'skipped'

export type FirstRunProbeStatus = {
  status: Exclude<FirstRunCheckStatus, 'skipped'>
  detail?: string
}

export type FirstRunSetupCheck = {
  id: 'vaultPath' | 'appGroupAccess' | 'gitInitialized' | 'sqliteIndex' | 'currentPerson' | 'modelAvailability'
  label: string
  status: FirstRunCheckStatus
  detail: string
  actionId?: 'chooseVault' | 'rebuildIndex' | 'setCurrentPerson' | 'refreshModels' | 'installCommandLineTools'
}

export type FirstRunSetupModel = {
  checks: FirstRunSetupCheck[]
  complete: boolean
  passedCount: number
  requiredCount: number
}

export type BuildFirstRunSetupModelInput = {
  vaultPath: string
  workspaceReady: boolean
  workspaceIndexReady: boolean
  reindexPhase?: string
  /** Set when the last rebuild failed: the notice shows this instead of the generic rebuild sentence. */
  indexError?: string
  currentUserId: string
  currentUserResolved: boolean
  availableModelCount: number
  selectedModelLabel: string
  deviceClass: DeviceClass
  appGroupAccess: FirstRunProbeStatus
  gitInitialized: FirstRunProbeStatus
  /** IN8: false when this Mac has no git for version history (no Command Line Tools); undefined while unknown or not a desktop. */
  gitAvailable?: boolean
}

export function buildFirstRunSetupModel(input: BuildFirstRunSetupModelInput): FirstRunSetupModel {
  const hasVaultPath = Boolean(input.vaultPath && input.vaultPath !== noVaultSelectedLabel)
  const mobile = isMobileDeviceClass(input.deviceClass)
  const checks: FirstRunSetupCheck[] = [
    {
      id: 'vaultPath',
      label: 'Vault',
      status: hasVaultPath ? 'passed' : 'pending',
      detail: hasVaultPath ? input.vaultPath : `${vaultExplanation}${mobile ? ` ${mobileVaultLossWarning}` : ''} Create one or open an existing vault to start.`,
      actionId: hasVaultPath ? undefined : 'chooseVault',
    },
    mobile ? {
      id: 'appGroupAccess',
      label: 'Storage access',
      status: input.appGroupAccess.status,
      detail: plainSetupDetail(input.appGroupAccess.detail, appGroupDetail(input.appGroupAccess.status)),
    } : null,
    input.gitAvailable === false ? {
      // IN8: a hidden prerequisite named, with Apple's own installer one click away.
      id: 'gitInitialized',
      label: 'Version history needs Git',
      status: 'failed',
      detail: "Version history needs Apple's Command Line Tools, which include Git. Your notes still save normally. Install them, then reopen Poutine.",
      actionId: 'installCommandLineTools',
    } : {
      id: 'gitInitialized',
      label: 'Version history',
      status: hasVaultPath ? input.gitInitialized.status : 'pending',
      detail: hasVaultPath ? plainSetupDetail(input.gitInitialized.detail, gitDetail(input.gitInitialized.status)) : 'Choose a vault first.',
    },
    {
      id: 'sqliteIndex',
      label: 'Search index',
      status: input.workspaceIndexReady ? 'passed' : !hasVaultPath || input.reindexPhase === 'indexing' ? 'pending' : 'failed',
      detail: input.workspaceIndexReady
        ? 'Search index is loaded.'
        : !hasVaultPath
          ? 'Choose a vault first.'
          : input.reindexPhase === 'indexing'
          ? 'Indexing is still running.'
          : input.reindexPhase === 'error' && input.indexError?.trim()
          ? input.indexError.trim()
          : 'Rebuild the search index before relying on search and linked-object views.',
      actionId: input.workspaceIndexReady || !hasVaultPath || input.reindexPhase === 'indexing' ? undefined : 'rebuildIndex',
    },
    {
      id: 'currentPerson',
      label: 'You',
      status: input.currentUserId && input.currentUserResolved ? 'passed' : 'pending',
      detail: input.currentUserId && input.currentUserResolved
        ? 'You are set up in this vault.'
        : input.currentUserId
          ? 'You are not a person in this vault yet. Add yourself again.'
          : 'Add yourself so tasks and notes can be assigned to you.',
      actionId: input.currentUserId && input.currentUserResolved ? undefined : 'setCurrentPerson',
    },
    {
      id: 'modelAvailability',
      label: 'AI model',
      // Optional (X11): no model is skipped, never a failed setup step.
      status: input.availableModelCount > 0 ? 'passed' : 'skipped',
      detail: input.availableModelCount > 0
        ? `${input.availableModelCount} model${input.availableModelCount === 1 ? '' : 's'} available. Selected: ${input.selectedModelLabel}.`
        : 'No AI model is set up yet. Poutine works without one; add one later in Settings → Model.',
      actionId: input.availableModelCount > 0 ? undefined : 'refreshModels',
    },
  ].filter((check): check is FirstRunSetupCheck => check !== null)
  const required = checks.filter((check) => check.status !== 'skipped')
  const passedCount = required.filter((check) => check.status === 'passed').length
  return {
    checks,
    passedCount,
    requiredCount: required.length,
    complete: required.length > 0 && passedCount === required.length,
  }
}

function appGroupDetail(status: FirstRunProbeStatus['status']) {
  if (status === 'passed') return 'Poutine can read and write your vault on this device.'
  if (status === 'failed') return 'Poutine could not open your vault on this device. Try choosing the vault again.'
  return 'Checking access to your vault…'
}

function gitDetail(status: FirstRunProbeStatus['status']) {
  if (status === 'passed') return 'Every change is kept, so you can go back to an earlier version.'
  if (status === 'failed') return 'Version history isn’t available on this device yet. Your notes still save normally.'
  return 'Checking version history…'
}

/** One sentence the first-run screens use to say what a vault is. */
const vaultExplanation = 'A vault is a folder of plain-text files where Poutine keeps your notes, tasks, projects and people.'

/** IN12: on iOS the vault lives in the app's container, which deleting the app deletes. */
const mobileVaultLossWarning = 'Deleting the app deletes this vault unless it is synced or backed up.'

// Raw platform/plugin/exception text that must never reach a setup screen.
const rawTechnicalDetailPattern = /plugin|not implemented|Error Domain=|NSCocoaErrorDomain|\bE[A-Z]{3,}\b|^\s*\w*Error:|exception|stack|undefined|null\b|\bSQLite\b|\bgit\b|\.tgz\b/iu

/**
 * A setup detail safe to show a user: the platform's own message when it is
 * already plain language, otherwise the check's friendly fallback.
 */
function plainSetupDetail(detail: string | undefined, fallback: string): string {
  const trimmed = detail?.trim()
  if (!trimmed || rawTechnicalDetailPattern.test(trimmed)) return fallback
  return trimmed
}
