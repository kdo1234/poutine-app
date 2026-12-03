import { Suspense, type ComponentProps, type MouseEvent, useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { runPanelAction } from './panelLifecycle'
import { memoizeByKey } from '../domain/boundedCache'
import { queueAppSettingsPatch } from '../services/appSettingsPatch'
import { CommandPalette, type CommandPaletteRunMode } from '../components/CommandPalette'
import { DeleteBlockedDialog, ListFilterControls, OpenPanelMenu, PhoneNavigationShell, QuickEntryDialog, WorkspaceOverlayMenus } from '../components/lazyOverlays'
import { NoticeCard } from '../components/NoticeCard'
import { BrowserExtensionNoticeModal } from '../components/BrowserExtensionNoticeModal'
import type { QuickEntryRequest, QuickEntrySubmit, QuickEntryVaultSearches } from '../components/QuickEntryDialog'
import type { QuickEntryOutcome } from './quickEntryQueue'
import { TextareaCopyOverlay } from '../components/TextareaCopyOverlay'
import type { PhoneNavigationShell as PhoneNavigationShellComponent } from '../components/PhoneNavigationShell'
import { useMotionPresenceValue } from '../components/motionHooks'
import { isPhoneDeviceClass } from './deviceClass'
import { useDeviceClass } from './deviceClassContext'
import { useVaultSettings } from './contexts/VaultSettingsContextHooks'
import { useReadModelView } from './readModel/hooks'
import { useReadModel } from './readModel/useReadModel'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import type { ProjectRecord } from '../domain/types'
import { quickEntryProjectLabel, quickEntryProjectSearch } from './quickEntryProject'
import { referenceDraftValueId } from '../domain/referenceDraft'
import { platformApi } from '../platform/platformApi'
import { cancelFrame, requestFrame } from '../platform/animationFrame'
import { capturedSaveRequest, saveCapturedFiles, saveCapturedPages } from './captureSourceActions'
import { persistQuickEntryImport, persistQuickEntryToMountedVault } from './quickEntryActions'
import { referenceSearchesFor } from './referenceOptionSearch'
import { quickAddTagSearch } from './quickAddTagSearch'
import { vaultWriteCoordinatorFor } from '../services/vaultWriteCoordinatorRegistry'
import { useOptionalMountedVaults } from './contexts/MountedVaultsContext'
import { throwIfMutationFailed, type ObjectMutationReport, type SaveManyRequest } from './objectMutationCoordinator'
import type { BrowserExtensionNotice } from '../components/useBrowserExtension'
import type { OpenPanelMenuState, UtilityNavItem, WorkspaceOpenMode } from './types'
import type { PoutineAppCommand, PoutineAppCommandId } from '../platform/appCommandTypes'
import type { GitRepoArchiveSaved } from '../platform/gitPlatformTypes'
import type { CommandPaletteItem } from './commandPaletteModel'
import type { WorkspaceOverlayMenusDeps } from '../components/WorkspaceOverlayMenus'
import { AppAction } from './appActions'
import type { ActionRegistry } from './actions/actionRegistry'
import { runNavAction } from './makeRunAppAction'
import { useMainNotices } from './useMainNotices'
import { appNoticeButtons, commitHealthVaultPaths, dismissAppNotice, publishAppNotice, useAppNoticeClock, useAppNotices, useAppSettingsRecoveryNotices, useAppStatusAnnouncement, useCloudDeletionQuestionNotices, useReclipNotices, useVaultCommitHealthNotices } from './appNoticeStore'
import { appNoticeDetailsText, appNoticeMessage, appNoticeTimesOut, isInfoNotice, isVaultReadErrorNotice, sourceCapturedNotice, sourceRefusedNotice, trayErrorCount, trayNotices, vaultReadErrorSummaryKey } from '../domain/appNotices'
import { weekStartStore } from '../services/appPreferenceStores'
import { useAppSetting } from './useAppSetting'
import { useNoticeTimeoutSeconds } from './useNoticeTimeout'
import { GitRepoBackupPrompt, type GitRepoBackupPromptState } from './GitRepoBackupPrompt'
import {
  GIT_BACKUP_SNOOZE_SETTINGS_KEY,
  decideGitBackupReminder,
  gitBackupSnoozePatch,
  nextGitBackupPrompt,
  normalizeGitBackupSnoozedUntil,
  shouldSuppressGitBackupReminder,
} from './gitBackupReminderPolicy'
import { errorMessageOr } from '../domain/errors.ts'
import type { QuickAddDictation } from '../components/QuickAddField'
import { logRuntimeError } from '../services/logger'
import type { TaskEvalViewerTab, UtilityPanelType } from './types'

type PhoneNavItem = Parameters<typeof PhoneNavigationShellComponent>[0]['items'][number]

/**
 * Props the AppOverlays component needs from AppShell. Values available from
 * domain contexts (deviceClass → isPhone; config-file errors from VaultSettings) are
 * read inside the component instead of being threaded as props.
 */
export interface AppOverlaysProps {
  // workspace + popovers
  workspaceOverlayMenusDeps: WorkspaceOverlayMenusDeps
  listFilterControlsProps: ComponentProps<typeof ListFilterControls>

  // command palette
  commandPaletteOpen: boolean
  setCommandPaletteOpen: (open: boolean) => void
  commandPaletteItemsForQuery: (query: string) => readonly CommandPaletteItem[]
  commandPaletteSemanticItemsForQuery?: (query: string, signal: AbortSignal) => Promise<CommandPaletteItem[]>
  runAppCommand: (id: PoutineAppCommandId | PoutineAppCommand) => Promise<void> | void
  /** The open Quick Entry request (the head of the window's queue, src/app/quickEntryQueue.ts). */
  quickEntryRequest: QuickEntryRequest | null
  /** Requests waiting behind it. */
  quickEntryWaiting: number
  /** Quick Entry's mic and the dictated names' chooser (the same as the add rows'). */
  quickEntryDictation?: QuickAddDictation
  /** The open request was saved or discarded: the next one opens (a share is acknowledged). */
  finishQuickEntryRequest: (request: QuickEntryRequest, outcome: QuickEntryOutcome) => void
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  projectRecords: ProjectRecord[]

  copyText: (text: string) => Promise<void> | void

  // browser-extension notice modal
  browserExtensionNotice: BrowserExtensionNotice
  setBrowserExtensionNotice: (next: BrowserExtensionNotice) => void
  openBrowserExtensionTarget: (browser: BrowserExtensionBrowser) => Promise<void> | void
  openMacShareExtensionTarget: () => Promise<void> | void

  // open panel menu
  openPanelMenu: OpenPanelMenuState
  setOpenPanelMenu: (next: OpenPanelMenuState | null) => void
  chooseOpenPanelOption: (option: { mode?: WorkspaceOpenMode; action?: () => void }) => void

  // phone nav
  phoneNavItems: PhoneNavItem[]
  activePhoneSection: string | undefined
  phoneMenuOpen: boolean
  setPhoneMenuOpen: (open: boolean) => void
  currentVaultName: string
  gitBranch: string | null | undefined
  /** The action runtime: the palette and the phone menu run `nav.*` actions through it. */
  navActions: ActionRegistry
  // phone nav — sidebar parity
  activeModelUsageLabel: string
  advancedMode: boolean
  visibleUtilityNavRows: UtilityNavItem[][]
  settingsSidebarItem: { icon: React.ReactNode; label: string }
  toggleAppMode: () => Promise<void> | void
  openUtilityPanel: (view: UtilityPanelType, mode?: WorkspaceOpenMode) => void
  openEvalPanel: (view: TaskEvalViewerTab, filePath?: string, mode?: WorkspaceOpenMode) => void
  openCloseTabsMenu: (event: MouseEvent<HTMLElement>) => void
  openTabOverview: () => void
  tabOverviewDisabled: boolean
}

async function getGitBackupSnoozedUntil(): Promise<number | null> {
  const api = platformApi()
  const readAppSettings = api?.readAppSettings?.bind(api) ?? window.poutine?.readAppSettings
  const settings = await (readAppSettings?.() ?? Promise.resolve(null)).catch((error: unknown) => { logRuntimeError('settings.git_backup_snooze_read_failed', error); return null })
  return normalizeGitBackupSnoozedUntil(settings?.[GIT_BACKUP_SNOOZE_SETTINGS_KEY])
}

/** Snoozes the reminder one cadence and returns the snooze deadline. */
function snoozeGitBackupReminder(): number {
  const { until, settings } = gitBackupSnoozePatch()
  queueAppSettingsPatch(settings, platformApi() ?? window.poutine)
  return until
}

export function AppOverlays({
  workspaceOverlayMenusDeps, listFilterControlsProps,
  commandPaletteOpen, setCommandPaletteOpen, commandPaletteItemsForQuery, commandPaletteSemanticItemsForQuery, runAppCommand,
  quickEntryRequest, quickEntryWaiting, quickEntryDictation, finishQuickEntryRequest, saveManyObjectMutations, projectRecords,
  copyText,
  browserExtensionNotice, setBrowserExtensionNotice, openBrowserExtensionTarget, openMacShareExtensionTarget,
  openPanelMenu, setOpenPanelMenu, chooseOpenPanelOption,
  phoneNavItems, activePhoneSection, phoneMenuOpen, setPhoneMenuOpen,
  currentVaultName, gitBranch, navActions,
  activeModelUsageLabel, advancedMode, visibleUtilityNavRows,
  settingsSidebarItem,
  toggleAppMode, openUtilityPanel, openEvalPanel,
  openCloseTabsMenu, openTabOverview, tabOverviewDisabled,
}: AppOverlaysProps) {
  const deviceClass = useDeviceClass()
  const isPhone = isPhoneDeviceClass(deviceClass)
  const { vaultPath, workspaceReady, vaultSettings } = useVaultSettings()
  const appNotices = useAppNotices()
  const noticeTimeoutSeconds = useNoticeTimeoutSeconds()
  useAppSetting(weekStartStore)
  const shownNotices = trayNotices(appNotices)
  const noticeNow = useAppNoticeClock(appNotices.some((notice) => notice.countdown))
  useAppSettingsRecoveryNotices()
  // The project picker searches in render (the tracked view); a submit resolves through the client.
  const readModelView = useReadModelView()
  const { primary: readModel } = useReadModel()
  const mountedVaults = useOptionalMountedVaults()
  useMainNotices()
  useVaultCommitHealthNotices(commitHealthVaultPaths(workspaceReady ? vaultPath : null, mountedVaults?.mounted ?? []))
  useCloudDeletionQuestionNotices()
  useReclipNotices()
  const backupReminderSuppressed = shouldSuppressGitBackupReminder({
    vaultCreatedAt: vaultSettings.createdAt,
    onboardingActive: !vaultSettings.currentUserId,
  })
  const backupReminderSuppressedRef = useRef(backupReminderSuppressed)
  backupReminderSuppressedRef.current = backupReminderSuppressed
  const [gitRepoBackupPrompt, setGitRepoBackupPrompt] = useState<GitRepoBackupPromptState | null>(null)
  const gitRepoBackupPromptRef = useRef<GitRepoBackupPromptState | null>(null)
  useEffect(() => {
    gitRepoBackupPromptRef.current = gitRepoBackupPrompt
  }, [gitRepoBackupPrompt])
  const gitBackupSnoozedUntilRef = useRef<number | null>(null)
  const [gitRepoBackupPromptPhase, setGitRepoBackupPromptPhase] = useState<'idle' | 'creating'>('idle')
  const [gitRepoBackupPromptError, setGitRepoBackupPromptError] = useState<string | null>(null)
  const gitRepoBackupPromptPresence = useMotionPresenceValue(gitRepoBackupPrompt)
  const [quickEntryPhase, setQuickEntryPhase] = useState<'idle' | 'saving'>('idle')
  const [quickEntryError, setQuickEntryError] = useState<string | null>(null)

  const checkGitRepoBackupStatus = useCallback(async () => {
    if (!workspaceReady || vaultPath === noVaultSelectedLabel) return
    const applyPrompt = (next: GitRepoBackupPromptState | null) => {
      if (next === gitRepoBackupPromptRef.current) return
      gitRepoBackupPromptRef.current = next
      setGitRepoBackupPrompt(next)
      if (next) setGitRepoBackupPromptError(null)
    }
    // New vault or onboarding: clear a prompt that an earlier check already showed.
    if (backupReminderSuppressed) {
      applyPrompt(nextGitBackupPrompt({
        suppressed: true,
        shown: gitRepoBackupPromptRef.current,
        decision: 'pending',
      }))
      return
    }
    // Don't stack a second popup if one is already visible.
    if (gitRepoBackupPromptRef.current !== null) return
    const api = platformApi()
    const checker = api?.gitRepoBackupStatus?.bind(api) ?? window.poutine?.gitRepoBackupStatus
    // Respect the reminder snooze from pressing "Later" or creating a backup.
    const decision = await decideGitBackupReminder({
      cachedSnoozedUntil: () => gitBackupSnoozedUntilRef.current,
      setCachedSnoozedUntil: (until) => { gitBackupSnoozedUntilRef.current = until },
      readPersistedSnoozedUntil: getGitBackupSnoozedUntil,
      checkStatus: checker ? (options) => checker(vaultPath, options) : undefined,
    })
    // createdAt or the current user may have arrived while the status check ran.
    applyPrompt(nextGitBackupPrompt({
      suppressed: backupReminderSuppressedRef.current,
      shown: gitRepoBackupPromptRef.current,
      decision,
    }))
  }, [backupReminderSuppressed, vaultPath, workspaceReady])

  useEffect(() => {
    const frame = requestFrame(() => {
      void checkGitRepoBackupStatus()
    })
    return () => cancelFrame(frame)
  }, [checkGitRepoBackupStatus])

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') void checkGitRepoBackupStatus()
    }
    const handleFocus = () => { void checkGitRepoBackupStatus() }
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [checkGitRepoBackupStatus])

  const createGitRepoBackup = useCallback(async () => {
    if (!gitRepoBackupPrompt || vaultPath === noVaultSelectedLabel) return
    const api = platformApi()
    const backup = api?.backupVaultGitRepo?.bind(api) ?? window.poutine?.backupVaultGitRepo
    if (!backup) {
      setGitRepoBackupPromptError('Git repo backup is not available in this app build.')
      return
    }
    setGitRepoBackupPromptPhase('creating')
    setGitRepoBackupPromptError(null)
    let result: GitRepoArchiveSaved
    try {
      result = await backup(vaultPath)
    } catch (error) {
      setGitRepoBackupPromptError(errorMessageOr(error, 'Unable to create git repo backup.'))
      return
    } finally {
      setGitRepoBackupPromptPhase('idle')
    }
    // A cancelled backup leaves the reminder up, with no error.
    if (!result.ok) return
    gitBackupSnoozedUntilRef.current = snoozeGitBackupReminder()
    setGitRepoBackupPrompt(null)
  }, [gitRepoBackupPrompt, vaultPath])

  const dismissGitRepoBackupPrompt = useCallback(() => {
    gitBackupSnoozedUntilRef.current = snoozeGitBackupReminder()
    setGitRepoBackupPrompt(null)
    setGitRepoBackupPromptError(null)
  }, [])

  const runCommandPaletteItem = useCallback((item: CommandPaletteItem, mode: CommandPaletteRunMode) => {
    const action = item.action
    if (action.type === 'none') return
    if (action.type === 'command') {
      void runAppCommand(action.command)
      return
    }
    if (action.type === 'focus-panel') {
      runPanelAction(navActions, 'panel.focus', action.panelId)
      return
    }
    if (action.type === 'open-utility') {
      openUtilityPanel(action.utility, mode)
      return
    }
    if (action.type === 'open-eval') {
      openEvalPanel(action.evalTab, undefined, mode)
      return
    }
    if (action.type === 'open-object') {
      // Multi-vault M2: another mounted vault's result opens in that vault (brought forward).
      const primaryVaultId = mountedVaults?.mounted.find((vault) => vault.primary)?.vaultId
      if (mountedVaults && action.vaultId && action.vaultId !== primaryVaultId && action.kind !== 'day') {
        mountedVaults.openInVault(action.vaultId, { kind: action.kind, id: action.id, mode })
        return
      }
      void runNavAction(navActions, AppAction.openObject(action.kind, action.id, mode))
      return
    }
    if (action.type === 'open-browser') {
      void runNavAction(navActions, AppAction.openBrowser(action.url, mode))
      return
    }
    if (action.type === 'create-object') {
      void runNavAction(navActions, AppAction.newObject(action.kind, mode, action.name))
    }
  }, [mountedVaults, openEvalPanel, openUtilityPanel, navActions, runAppCommand])

  const quickEntryProjectSearchForIndex = useMemo(() => quickEntryProjectSearch(readModelView), [readModelView])
  const quickEntryPersonSearchForIndex = useMemo(() => referenceSearchesFor(readModelView).forKind('person'), [readModelView])
  const quickEntryTagSearchForIndex = useMemo(() => quickAddTagSearch(readModelView), [readModelView])
  // An entry sent to another mounted vault searches that vault (READ-1, scoped), once per vault.
  const quickEntrySearchesForVault = useMemo(() => memoizeByKey((vaultId: string): QuickEntryVaultSearches => {
    const view = readModelView?.withScope(vaultId)
    return {
      people: referenceSearchesFor(view).forKind('person'),
      projects: quickEntryProjectSearch(view),
      tag: quickAddTagSearch(view),
      projectLabel: (id) => quickEntryProjectLabel(view, id, []),
    }
  }, 32), [readModelView])
  const finishQuickEntry = useCallback((request: QuickEntryRequest, outcome: QuickEntryOutcome) => {
    setQuickEntryError(null)
    finishQuickEntryRequest(request, outcome)
  }, [finishQuickEntryRequest])
  const submitQuickEntry = useCallback(async (request: QuickEntryRequest, value: QuickEntrySubmit) => {
    if (!workspaceReady || vaultPath === noVaultSelectedLabel) {
      setQuickEntryError('Choose a vault before adding to Inbox.')
      return
    }
    setQuickEntryPhase('saving')
    setQuickEntryError(null)
    try {
      // The project field holds the picked project's id (KIND-3); unpicked text names none.
      const projectId = referenceDraftValueId(value.projectReference, 'project')
      if (value.projectReference.trim() && !projectId) {
        setQuickEntryError('Pick a project from the list, or leave Project set to Inbox.')
        return
      }
      const api = platformApi()
      const writeBinaryFile = api?.writeBinaryFile?.bind(api) ?? window.poutine?.writeBinaryFile
      if (!writeBinaryFile && value.imageDataUrl && !value.files?.length) {
        setQuickEntryError('Image saving is not available in this app build.')
        return
      }
      // Multi-vault M2: a capture sent to another mounted vault goes through that vault's runtime.
      const destination = value.vaultId ? mountedVaults?.mounted.find((vault) => vault.vaultId === value.vaultId && !vault.primary) : undefined
      const destinationRuntime = destination ? mountedVaults?.runtime(destination.vaultId) : null
      if (destination && !destinationRuntime) {
        setQuickEntryError(`${destination.name} is no longer mounted.`)
        return
      }
      if (value.files?.length || value.captures?.length) {
        const root = destinationRuntime ? destinationRuntime.path : vaultPath
        const deps = {
          vaultPath: root,
          ...(projectId ? { links: { projectId } } : {}),
          save: async (items: Parameters<typeof capturedSaveRequest>[1]) => {
            if (destinationRuntime) {
              for (const item of items) await destinationRuntime.writeCoordinator.saveObject(root, item.kind, item.object)
              return
            }
            const report = await saveManyObjectMutations(capturedSaveRequest('quick-entry', items))
            throwIfMutationFailed(report, 'Unable to save the source.')
          },
        }
        const outcome = await saveCapturedFiles(
          { ...deps, origin: request.source === 'dock' ? 'dock' : 'mac-share', note: value.text },
          (value.files ?? []).map((file) => ({ name: file.name, bytes: file.bytes, byteSize: file.bytes.byteLength })),
        )
        // Each camera capture is ONE source with all its pages; the text is the note of the files, else of the first capture.
        for (const [index, pages] of (value.captures ?? []).entries()) {
          const captured = await saveCapturedPages({ ...deps, ...(!value.files?.length && index === 0 ? { note: value.text } : {}) }, pages)
          outcome.saved.push(...captured.saved)
          outcome.refusals.push(...captured.refusals)
        }
        if (outcome.saved.length === 0) {
          setQuickEntryError(outcome.refusals.join(' ') || 'Nothing was saved as a source.')
          return
        }
        for (const item of outcome.saved) publishAppNotice(sourceCapturedNotice(item.source, item.updated))
        for (const message of outcome.refusals) publishAppNotice(sourceRefusedNotice(message))
        finishQuickEntry(request, 'saved')
        return
      }
      if (destinationRuntime) {
        // The project field holds an id of that vault's (its own search), or that vault's Inbox.
        const { projectReference: _projectReference, vaultId: _vaultId, ...rest } = value
        void _projectReference
        void _vaultId
        const entry = { ...rest, projectId }
        if (await persistQuickEntryToMountedVault({
          runtime: destinationRuntime,
          // That vault's index answers its own lookups (scoped to it by the action).
          readModel,
          currentUserId: vaultSettings.currentUserId ?? '',
          // A job of that vault's write coordinator (STORE-9).
          writeBinaryFile: async (path, bytes) => {
            if (!writeBinaryFile) throw new Error('Image saving is not available in this app build.')
            await destinationRuntime.writeCoordinator.writeVaultFile(destinationRuntime.path, path, bytes)
          },
        }, entry)) finishQuickEntry(request, 'saved')
        return
      }
      if (await persistQuickEntryImport({
        saveManyObjectMutations,
        vaultPath,
        readModel,
        currentUserId: vaultSettings.currentUserId ?? '',
        writeBinaryFile: async (path, bytes) => {
          if (!writeBinaryFile) throw new Error('Image saving is not available in this app build.')
          await vaultWriteCoordinatorFor(vaultPath).writeVaultFile(vaultPath, path, bytes)
        },
      }, { ...value, projectId })) finishQuickEntry(request, 'saved')
    } catch (error) {
      setQuickEntryError(errorMessageOr(error, 'Unable to add to Inbox.'))
    } finally {
      setQuickEntryPhase('idle')
    }
  }, [finishQuickEntry, mountedVaults, readModel, saveManyObjectMutations, vaultPath, vaultSettings.currentUserId, workspaceReady])

  return (
    <>
      <Suspense fallback={null}><WorkspaceOverlayMenus deps={workspaceOverlayMenusDeps} /></Suspense>
      <Suspense fallback={null}><ListFilterControls {...listFilterControlsProps} /></Suspense>
      <Suspense fallback={null}><DeleteBlockedDialog /></Suspense>
      <CommandPalette
        open={commandPaletteOpen}
        itemsForQuery={commandPaletteItemsForQuery}
        semanticItemsForQuery={commandPaletteSemanticItemsForQuery}
        onClose={() => setCommandPaletteOpen(false)}
        onRun={runCommandPaletteItem}
      />
      <Suspense fallback={null}><QuickEntryDialog
        open={Boolean(quickEntryRequest)}
        request={quickEntryRequest}
        disabled={!workspaceReady}
        phase={quickEntryPhase}
        error={quickEntryError}
        waiting={quickEntryWaiting}
        projectSearch={quickEntryProjectSearchForIndex}
        personSearch={quickEntryPersonSearchForIndex}
        tagSearch={quickEntryTagSearchForIndex}
        dictation={quickEntryDictation}
        searchesForVault={quickEntrySearchesForVault}
        projectLabel={(id) => quickEntryProjectLabel(readModelView, id, projectRecords)}
        destinations={mountedVaults?.mounted.filter((vault) => vault.status === 'ready').map((vault) => ({ vaultId: vault.vaultId, name: vault.name }))}
        defaultVaultId={mountedVaults?.mounted.find((vault) => vault.primary)?.vaultId}
        onClose={() => { if (quickEntryRequest) finishQuickEntry(quickEntryRequest, 'discarded') }}
        onSubmit={(value) => (quickEntryRequest ? submitQuickEntry(quickEntryRequest, value) : undefined)}
      /></Suspense>

      {appNotices.length > 0 ? (
        <div className="vault-error-tray">
          {shownNotices.map((notice) => (
            <NoticeCard
              key={notice.key}
              title={notice.title}
              heading={notice.title}
              message={appNoticeMessage(notice, noticeNow)}
              reference={notice.ref}
              tone={isInfoNotice(notice) ? 'info' : undefined}
              autoDismissMs={appNoticeTimesOut(notice) ? noticeTimeoutSeconds * 1000 : undefined}
              toast={appNoticeTimesOut(notice) && !notice.action && !notice.secondaryAction}
              onCopy={() => void copyText(appNoticeDetailsText(notice))}
              onDismiss={() => {
                if (notice.key !== vaultReadErrorSummaryKey) dismissAppNotice(notice.key)
                else for (const unreadable of appNotices.filter(isVaultReadErrorNotice)) dismissAppNotice(unreadable.key)
              }}
              {...(notice.key === vaultReadErrorSummaryKey
                ? { action: { label: 'Open Recovery Center', onClick: () => openUtilityPanel('settings') } }
                : appNoticeButtons(notice))}
            />
          ))}
          {trayErrorCount(shownNotices, 0) > 1 ? (
            <NoticeCard
              title="Close all errors"
              heading="Close all errors"
              message={`${trayErrorCount(shownNotices, 0)} errors shown.`}
              dismissLabel="Close all errors"
              onDismiss={() => {
                for (const notice of appNotices) dismissAppNotice(notice.key)
              }}
            />
          ) : null}
        </div>
      ) : null}
      <AppStatusRegion />
      <BrowserExtensionNoticeModal
        notice={browserExtensionNotice}
        onClose={() => setBrowserExtensionNotice(null)}
        onOpenTarget={(browser) => void openBrowserExtensionTarget(browser)}
        onOpenMacShareTarget={() => void openMacShareExtensionTarget()}
        copyText={(text) => void copyText(text)}
      />
      <Suspense fallback={null}><OpenPanelMenu menu={openPanelMenu} onClose={() => setOpenPanelMenu(null)} onChoose={chooseOpenPanelOption} /></Suspense>
      <TextareaCopyOverlay />
      <GitRepoBackupPrompt
        open={gitRepoBackupPrompt !== null}
        status={gitRepoBackupPromptPresence.present}
        phase={gitRepoBackupPromptPhase}
        error={gitRepoBackupPromptError}
        onCreateBackup={createGitRepoBackup}
        onDismiss={dismissGitRepoBackupPrompt}
      />
      {isPhone ? (
        <Suspense fallback={null}><PhoneNavigationShell
          items={phoneNavItems}
          activeSection={activePhoneSection}
          onSelectItem={(item) => { void runNavAction(navActions, item.action); setPhoneMenuOpen(false) }}
          onRunAction={(action) => { void runNavAction(navActions, action); setPhoneMenuOpen(false) }}
          isOpen={phoneMenuOpen}
          onClose={() => setPhoneMenuOpen(false)}
          currentVaultName={currentVaultName}
          gitBranch={gitBranch}
          activeModelUsageLabel={activeModelUsageLabel}
          advancedMode={advancedMode}
          visibleUtilityNavRows={visibleUtilityNavRows}
          settingsSidebarItem={settingsSidebarItem}
          toggleAppMode={() => void toggleAppMode()}
          navActions={navActions}
          openUtilityPanel={openUtilityPanel}
          openEvalPanel={openEvalPanel}
          openCloseTabsMenu={openCloseTabsMenu}
          openTabOverview={openTabOverview}
          tabOverviewDisabled={tabOverviewDisabled}
        /></Suspense>
      ) : null}
    </>
  )
}

/** The notify owner's one polite status region (A11-5): announcements only, nothing visible. */
function AppStatusRegion() {
  const announcement = useAppStatusAnnouncement()
  return <div className="sr-only app-status-region" aria-live="polite" aria-atomic="true"><span key={announcement.serial}>{announcement.text}</span></div>
}
