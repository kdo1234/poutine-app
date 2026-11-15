import Foundation

public struct MobileAppStoreCompliancePolicy: Equatable, Sendable {
  public var usesBackgroundDaemons: Bool
  public var usesLocalHelperServer: Bool
  public var requiresUserInitiatedModelDownloads: Bool
  public var installsAllModelsByDefault: Bool
  public var supportsModelDownloadCancellation: Bool
  public var supportsModelDeletion: Bool
  public var requiresStorageDisclosureBeforeDownload: Bool

  public init(
    usesBackgroundDaemons: Bool = false,
    usesLocalHelperServer: Bool = false,
    requiresUserInitiatedModelDownloads: Bool = true,
    installsAllModelsByDefault: Bool = false,
    supportsModelDownloadCancellation: Bool = true,
    supportsModelDeletion: Bool = true,
    requiresStorageDisclosureBeforeDownload: Bool = true
  ) {
    self.usesBackgroundDaemons = usesBackgroundDaemons
    self.usesLocalHelperServer = usesLocalHelperServer
    self.requiresUserInitiatedModelDownloads = requiresUserInitiatedModelDownloads
    self.installsAllModelsByDefault = installsAllModelsByDefault
    self.supportsModelDownloadCancellation = supportsModelDownloadCancellation
    self.supportsModelDeletion = supportsModelDeletion
    self.requiresStorageDisclosureBeforeDownload = requiresStorageDisclosureBeforeDownload
  }
}

public enum MobileLongJobKind: String, Codable, CaseIterable, Sendable {
  case bluetoothSync
  case transcription
  case indexing
  case modelDownload
  case modelInference
}

public struct MobileLifecyclePolicy: Equatable, Sendable {
  public var resumableJobs: Set<MobileLongJobKind>
  public var persistsProgressBeforeSuspension: Bool
  public var resumesInterruptedJobsOnLaunch: Bool
  public var cancelsSafelyOnUserRequest: Bool

  public init(
    resumableJobs: Set<MobileLongJobKind> = Set(MobileLongJobKind.allCases),
    persistsProgressBeforeSuspension: Bool = true,
    resumesInterruptedJobsOnLaunch: Bool = true,
    cancelsSafelyOnUserRequest: Bool = true
  ) {
    self.resumableJobs = resumableJobs
    self.persistsProgressBeforeSuspension = persistsProgressBeforeSuspension
    self.resumesInterruptedJobsOnLaunch = resumesInterruptedJobsOnLaunch
    self.cancelsSafelyOnUserRequest = cancelsSafelyOnUserRequest
  }
}

public enum MobileSyncPhase: String, Codable, CaseIterable, Sendable {
  case savingDrafts
  case committing
  case exchangingHeads
  case planning
  case creatingBundle
  case sendingBundle
  case receivingBundle
  case verifyingBundle
  case importingBundle
  case merging
  case resolvingConflicts
  case rebuildingIndex
  case complete
}

public enum MobileSyncJournalStepState: String, Codable, Sendable {
  case pending
  case running
  case complete
  case failed
}

public struct MobileSyncJournalEntry: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var phase: MobileSyncPhase
  public var state: MobileSyncJournalStepState
  public var attempt: Int
  public var updatedAt: Date
  public var error: String?

  public init(
    id: String,
    phase: MobileSyncPhase,
    state: MobileSyncJournalStepState = .pending,
    attempt: Int = 0,
    updatedAt: Date = Date(),
    error: String? = nil
  ) {
    self.id = id
    self.phase = phase
    self.state = state
    self.attempt = attempt
    self.updatedAt = updatedAt
    self.error = error
  }
}

public struct MobileSyncJournal: Codable, Equatable, Sendable {
  public var syncId: String
  public var deviceId: String
  public var remoteDeviceId: String
  public var entries: [MobileSyncJournalEntry]

  public init(syncId: String, deviceId: String, remoteDeviceId: String, entries: [MobileSyncJournalEntry] = []) {
    self.syncId = syncId
    self.deviceId = deviceId
    self.remoteDeviceId = remoteDeviceId
    self.entries = entries
  }

  public var pendingResumeEntries: [MobileSyncJournalEntry] {
    entries.filter { $0.state == .pending || $0.state == .running || $0.state == .failed }
  }

  public func marking(_ phase: MobileSyncPhase, state: MobileSyncJournalStepState, at date: Date = Date()) -> MobileSyncJournal {
    var next = self
    if let index = next.entries.firstIndex(where: { $0.phase == phase }) {
      next.entries[index].state = state
      next.entries[index].updatedAt = date
      if state == .running {
        next.entries[index].attempt += 1
      }
    } else {
      next.entries.append(MobileSyncJournalEntry(id: "\(syncId)-\(phase.rawValue)", phase: phase, state: state, attempt: state == .running ? 1 : 0, updatedAt: date))
    }
    return next
  }
}

public struct MobileSyncLock: Codable, Equatable, Sendable {
  public var ownerDeviceId: String
  public var syncId: String
  public var acquiredAt: Date
  public var heartbeatAt: Date

  public init(ownerDeviceId: String, syncId: String, acquiredAt: Date = Date(), heartbeatAt: Date = Date()) {
    self.ownerDeviceId = ownerDeviceId
    self.syncId = syncId
    self.acquiredAt = acquiredAt
    self.heartbeatAt = heartbeatAt
  }

  public func isStale(now: Date = Date(), timeout: TimeInterval = 120) -> Bool {
    now.timeIntervalSince(heartbeatAt) > timeout
  }
}

public struct MobileSyncHealthSnapshot: Codable, Equatable, Sendable {
  public var status: SyncStatus
  public var lastSuccessfulSyncAt: Date?
  public var lastSuccessfulCommitAt: Date?
  public var lastSuccessfulIndexAt: Date?
  public var pendingJournalStepCount: Int
  public var pendingConflictCount: Int
  public var staleLock: MobileSyncLock?
  public var storageWarning: String?

  public init(
    status: SyncStatus,
    lastSuccessfulSyncAt: Date? = nil,
    lastSuccessfulCommitAt: Date? = nil,
    lastSuccessfulIndexAt: Date? = nil,
    pendingJournalStepCount: Int = 0,
    pendingConflictCount: Int = 0,
    staleLock: MobileSyncLock? = nil,
    storageWarning: String? = nil
  ) {
    self.status = status
    self.lastSuccessfulSyncAt = lastSuccessfulSyncAt
    self.lastSuccessfulCommitAt = lastSuccessfulCommitAt
    self.lastSuccessfulIndexAt = lastSuccessfulIndexAt
    self.pendingJournalStepCount = pendingJournalStepCount
    self.pendingConflictCount = pendingConflictCount
    self.staleLock = staleLock
    self.storageWarning = storageWarning
  }
}

public struct MobileDiagnosticBundleManifest: Codable, Equatable, Sendable {
  public var createdAt: Date
  public var repoId: String
  public var deviceId: String
  public var includesSyncJournal: Bool
  public var includesSyncHealth: Bool
  public var includesConflictInbox: Bool
  public var includesRecentLogs: Bool
  public var includesGitRefs: Bool
  public var redactsSecrets: Bool

  public init(
    createdAt: Date = Date(),
    repoId: String,
    deviceId: String,
    includesSyncJournal: Bool = true,
    includesSyncHealth: Bool = true,
    includesConflictInbox: Bool = true,
    includesRecentLogs: Bool = true,
    includesGitRefs: Bool = true,
    redactsSecrets: Bool = true
  ) {
    self.createdAt = createdAt
    self.repoId = repoId
    self.deviceId = deviceId
    self.includesSyncJournal = includesSyncJournal
    self.includesSyncHealth = includesSyncHealth
    self.includesConflictInbox = includesConflictInbox
    self.includesRecentLogs = includesRecentLogs
    self.includesGitRefs = includesGitRefs
    self.redactsSecrets = redactsSecrets
  }
}

public enum MobileConflictResolutionState: String, Codable, Sendable {
  case autoMerged
  case needsDecision
  case resolved
  case dismissed
}

public struct MobileConflictInboxItem: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var objectId: String
  public var objectType: String
  public var sourceDeviceId: String
  public var path: String
  public var state: MobileConflictResolutionState
  public var autoMergedFields: [String]
  public var conflictedFields: [String]
  public var temporaryConflictObjectId: String?
  public var createdAt: Date

  public init(
    id: String,
    objectId: String,
    objectType: String,
    sourceDeviceId: String,
    path: String,
    state: MobileConflictResolutionState,
    autoMergedFields: [String] = [],
    conflictedFields: [String] = [],
    temporaryConflictObjectId: String? = nil,
    createdAt: Date = Date()
  ) {
    self.id = id
    self.objectId = objectId
    self.objectType = objectType
    self.sourceDeviceId = sourceDeviceId
    self.path = path
    self.state = state
    self.autoMergedFields = autoMergedFields
    self.conflictedFields = conflictedFields
    self.temporaryConflictObjectId = temporaryConflictObjectId
    self.createdAt = createdAt
  }
}

public struct MobileConflictInbox: Codable, Equatable, Sendable {
  public var items: [MobileConflictInboxItem]

  public init(items: [MobileConflictInboxItem] = []) {
    self.items = items
  }

  public var unresolvedItems: [MobileConflictInboxItem] {
    items.filter { $0.state == .needsDecision }
  }
}

public enum MobileSharedDomainRule: String, Codable, CaseIterable, Sendable {
  case objectSchemas
  case serialization
  case idGeneration
  case datePolicy
  case searchIndexingRules
  case syncPlanning
  case conflictResolution
  case promptConstruction
  case deterministicDueDateExtraction
}

public enum MobileNonSharedBoundary: String, Codable, CaseIterable, Sendable {
  case reactDesktopUI
  case swiftUIMobileUI
  case electronAdapters
  case mobileNativeAdapters
  case mdxEditor
  case swiftMarkdownEditor
  case pencilKitPaperEditor
}

public struct MobileSharedDomainBoundary: Equatable, Sendable {
  public var sharedRules: Set<MobileSharedDomainRule>
  public var platformSpecificBoundaries: Set<MobileNonSharedBoundary>

  public init(
    sharedRules: Set<MobileSharedDomainRule> = Set(MobileSharedDomainRule.allCases),
    platformSpecificBoundaries: Set<MobileNonSharedBoundary> = Set(MobileNonSharedBoundary.allCases)
  ) {
    self.sharedRules = sharedRules
    self.platformSpecificBoundaries = platformSpecificBoundaries
  }
}

public struct MobileEditorPolicy: Equatable, Sendable {
  public var usesMDXEditorOnIOS: Bool
  public var usesSwiftNativeMarkdownEditor: Bool
  public var supportsMarkdownImageInsertion: Bool
  public var supportsObjectLinks: Bool
  public var supportsThumbnailAssets: Bool
  public var usesNativeMarkdownPopovers: Bool
  public var paperEditorUsesPencilKit: Bool
  public var paperEditorSupportsPalmRejection: Bool
  public var paperEditorSupportsUndo: Bool
  public var paperEditorSupportsEraser: Bool
  public var paperEditorShowsHTRFailureState: Bool

  public init(
    usesMDXEditorOnIOS: Bool = false,
    usesSwiftNativeMarkdownEditor: Bool = true,
    supportsMarkdownImageInsertion: Bool = true,
    supportsObjectLinks: Bool = true,
    supportsThumbnailAssets: Bool = true,
    usesNativeMarkdownPopovers: Bool = true,
    paperEditorUsesPencilKit: Bool = true,
    paperEditorSupportsPalmRejection: Bool = true,
    paperEditorSupportsUndo: Bool = true,
    paperEditorSupportsEraser: Bool = true,
    paperEditorShowsHTRFailureState: Bool = true
  ) {
    self.usesMDXEditorOnIOS = usesMDXEditorOnIOS
    self.usesSwiftNativeMarkdownEditor = usesSwiftNativeMarkdownEditor
    self.supportsMarkdownImageInsertion = supportsMarkdownImageInsertion
    self.supportsObjectLinks = supportsObjectLinks
    self.supportsThumbnailAssets = supportsThumbnailAssets
    self.usesNativeMarkdownPopovers = usesNativeMarkdownPopovers
    self.paperEditorUsesPencilKit = paperEditorUsesPencilKit
    self.paperEditorSupportsPalmRejection = paperEditorSupportsPalmRejection
    self.paperEditorSupportsUndo = paperEditorSupportsUndo
    self.paperEditorSupportsEraser = paperEditorSupportsEraser
    self.paperEditorShowsHTRFailureState = paperEditorShowsHTRFailureState
  }
}

public enum MobileModelInstallState: String, Codable, Sendable {
  case notInstalled
  case downloading
  case installed
  case loading
  case loaded
  case error
}

public struct MobileModelManagerPolicy: Equatable, Sendable {
  public var checksAvailableMemoryBeforeLoad: Bool
  public var hasPerDeviceRecommendedDefaults: Bool
  public var supportsGracefulFallback: Bool
  public var supportsCancellation: Bool
  public var queuesRequests: Bool
  public var observesThermalState: Bool
  public var observesBatteryState: Bool
  public var limitsIPhoneModels: Bool
  public var prioritizesPencilResponsiveness: Bool
  public var pausesHeavyWorkOnLowBatteryOrUnplugged: Bool

  public init(
    checksAvailableMemoryBeforeLoad: Bool = true,
    hasPerDeviceRecommendedDefaults: Bool = true,
    supportsGracefulFallback: Bool = true,
    supportsCancellation: Bool = true,
    queuesRequests: Bool = true,
    observesThermalState: Bool = true,
    observesBatteryState: Bool = true,
    limitsIPhoneModels: Bool = true,
    prioritizesPencilResponsiveness: Bool = true,
    pausesHeavyWorkOnLowBatteryOrUnplugged: Bool = true
  ) {
    self.checksAvailableMemoryBeforeLoad = checksAvailableMemoryBeforeLoad
    self.hasPerDeviceRecommendedDefaults = hasPerDeviceRecommendedDefaults
    self.supportsGracefulFallback = supportsGracefulFallback
    self.supportsCancellation = supportsCancellation
    self.queuesRequests = queuesRequests
    self.observesThermalState = observesThermalState
    self.observesBatteryState = observesBatteryState
    self.limitsIPhoneModels = limitsIPhoneModels
    self.prioritizesPencilResponsiveness = prioritizesPencilResponsiveness
    self.pausesHeavyWorkOnLowBatteryOrUnplugged = pausesHeavyWorkOnLowBatteryOrUnplugged
  }
}

public struct MobileDataSafetyPolicy: Equatable, Sendable {
  public var atomicObjectWrites: Bool
  public var assetGarbageCollectionTestsRequired: Bool
  public var hasRecoverVaultFlow: Bool
  public var exposesLastSuccessfulSyncCommitAndIndexTimes: Bool
  public var sqliteIsDerivedOnly: Bool
  public var usesPagedVaultQueries: Bool
  public var protectsAgainstHalfSyncedExternalVaultPackages: Bool
  public var explainsLocalVsPoutineSyncedStorage: Bool
  public var supportsDeviceMigrationIdentityRepair: Bool
  public var preservesRepoIdAcrossDeviceRestore: Bool

  public init(
    atomicObjectWrites: Bool = true,
    assetGarbageCollectionTestsRequired: Bool = true,
    hasRecoverVaultFlow: Bool = true,
    exposesLastSuccessfulSyncCommitAndIndexTimes: Bool = true,
    sqliteIsDerivedOnly: Bool = true,
    usesPagedVaultQueries: Bool = true,
    protectsAgainstHalfSyncedExternalVaultPackages: Bool = true,
    explainsLocalVsPoutineSyncedStorage: Bool = true,
    supportsDeviceMigrationIdentityRepair: Bool = true,
    preservesRepoIdAcrossDeviceRestore: Bool = true
  ) {
    self.atomicObjectWrites = atomicObjectWrites
    self.assetGarbageCollectionTestsRequired = assetGarbageCollectionTestsRequired
    self.hasRecoverVaultFlow = hasRecoverVaultFlow
    self.exposesLastSuccessfulSyncCommitAndIndexTimes = exposesLastSuccessfulSyncCommitAndIndexTimes
    self.sqliteIsDerivedOnly = sqliteIsDerivedOnly
    self.usesPagedVaultQueries = usesPagedVaultQueries
    self.protectsAgainstHalfSyncedExternalVaultPackages = protectsAgainstHalfSyncedExternalVaultPackages
    self.explainsLocalVsPoutineSyncedStorage = explainsLocalVsPoutineSyncedStorage
    self.supportsDeviceMigrationIdentityRepair = supportsDeviceMigrationIdentityRepair
    self.preservesRepoIdAcrossDeviceRestore = preservesRepoIdAcrossDeviceRestore
  }
}

public enum IPadPageGestureMode: String, Codable, Sendable {
  case drawing
  case scrolling
  case resizingRow
  case selecting
}

public struct IPadPageGesturePolicy: Equatable, Sendable {
  public var mode: IPadPageGestureMode
  public var pencilDrawingHasPriority: Bool
  public var rowResizeRequiresExplicitHandle: Bool
  public var scrollingDisabledWhileDrawing: Bool
  public var scribbleDisabledInInkCells: Bool
  public var palmRejectionRequired: Bool

  public init(
    mode: IPadPageGestureMode = .drawing,
    pencilDrawingHasPriority: Bool = true,
    rowResizeRequiresExplicitHandle: Bool = true,
    scrollingDisabledWhileDrawing: Bool = true,
    scribbleDisabledInInkCells: Bool = true,
    palmRejectionRequired: Bool = true
  ) {
    self.mode = mode
    self.pencilDrawingHasPriority = pencilDrawingHasPriority
    self.rowResizeRequiresExplicitHandle = rowResizeRequiresExplicitHandle
    self.scrollingDisabledWhileDrawing = scrollingDisabledWhileDrawing
    self.scribbleDisabledInInkCells = scribbleDisabledInInkCells
    self.palmRejectionRequired = palmRejectionRequired
  }
}

public enum IPadPageLayoutClass: String, Codable, Sendable {
  case narrowFloating
  case splitView
  case regular
  case externalDisplay
}

public struct IPadWindowLayoutPolicy: Equatable, Sendable {
  public var minimumUsefulWidth: Double
  public var supportsStageManager: Bool
  public var supportsExternalDisplay: Bool
  public var keepsPagePortrait: Bool

  public init(minimumUsefulWidth: Double = 480, supportsStageManager: Bool = true, supportsExternalDisplay: Bool = true, keepsPagePortrait: Bool = true) {
    self.minimumUsefulWidth = minimumUsefulWidth
    self.supportsStageManager = supportsStageManager
    self.supportsExternalDisplay = supportsExternalDisplay
    self.keepsPagePortrait = keepsPagePortrait
  }

  public func layoutClass(width: Double, isExternalDisplay: Bool = false) -> IPadPageLayoutClass {
    if isExternalDisplay { return .externalDisplay }
    if width < minimumUsefulWidth { return .narrowFloating }
    if width < 760 { return .splitView }
    return .regular
  }
}

public struct MobileVaultLoadingPolicy: Equatable, Sendable {
  public var initialPageSize: Int
  public var loadsAssetsLazily: Bool
  public var loadsPaperInkOnDemand: Bool
  public var keepsSQLiteAsIndexOnly: Bool

  public init(initialPageSize: Int = 100, loadsAssetsLazily: Bool = true, loadsPaperInkOnDemand: Bool = true, keepsSQLiteAsIndexOnly: Bool = true) {
    self.initialPageSize = initialPageSize
    self.loadsAssetsLazily = loadsAssetsLazily
    self.loadsPaperInkOnDemand = loadsPaperInkOnDemand
    self.keepsSQLiteAsIndexOnly = keepsSQLiteAsIndexOnly
  }
}

public struct MobileExternalVaultPolicy: Equatable, Sendable {
  public var importsThroughStagingDirectory: Bool
  public var rejectsHalfSyncedICloudPackages: Bool
  public var explainsFilesAppCopiesAreNotLiveSync: Bool
  public var exportsDiagnosticManifest: Bool

  public init(
    importsThroughStagingDirectory: Bool = true,
    rejectsHalfSyncedICloudPackages: Bool = true,
    explainsFilesAppCopiesAreNotLiveSync: Bool = true,
    exportsDiagnosticManifest: Bool = true
  ) {
    self.importsThroughStagingDirectory = importsThroughStagingDirectory
    self.rejectsHalfSyncedICloudPackages = rejectsHalfSyncedICloudPackages
    self.explainsFilesAppCopiesAreNotLiveSync = explainsFilesAppCopiesAreNotLiveSync
    self.exportsDiagnosticManifest = exportsDiagnosticManifest
  }
}

public struct MobileDeviceMigrationPolicy: Equatable, Sendable {
  public var preservesRepoId: Bool
  public var rotatesDeviceIdAfterRestore: Bool
  public var createsNewDeviceBranchAfterRestore: Bool
  public var requiresRepairingPairingKeys: Bool
  public var keepsOldDeviceBranchReadOnly: Bool

  public init(
    preservesRepoId: Bool = true,
    rotatesDeviceIdAfterRestore: Bool = true,
    createsNewDeviceBranchAfterRestore: Bool = true,
    requiresRepairingPairingKeys: Bool = true,
    keepsOldDeviceBranchReadOnly: Bool = true
  ) {
    self.preservesRepoId = preservesRepoId
    self.rotatesDeviceIdAfterRestore = rotatesDeviceIdAfterRestore
    self.createsNewDeviceBranchAfterRestore = createsNewDeviceBranchAfterRestore
    self.requiresRepairingPairingKeys = requiresRepairingPairingKeys
    self.keepsOldDeviceBranchReadOnly = keepsOldDeviceBranchReadOnly
  }
}

public struct MobileSafariHandoffPolicy: Equatable, Sendable {
  public var persistsPayloadBeforeOpeningApp: Bool
  public var supportsRetryAfterSlowLaunch: Bool
  public var usesContainingAppInbox: Bool
  public var validatesScreenshotAndSelectionPayload: Bool

  public init(
    persistsPayloadBeforeOpeningApp: Bool = true,
    supportsRetryAfterSlowLaunch: Bool = true,
    usesContainingAppInbox: Bool = true,
    validatesScreenshotAndSelectionPayload: Bool = true
  ) {
    self.persistsPayloadBeforeOpeningApp = persistsPayloadBeforeOpeningApp
    self.supportsRetryAfterSlowLaunch = supportsRetryAfterSlowLaunch
    self.usesContainingAppInbox = usesContainingAppInbox
    self.validatesScreenshotAndSelectionPayload = validatesScreenshotAndSelectionPayload
  }
}

public struct DigitalPaperConflictPolicy: Equatable, Sendable {
  public var resolvesByRowWhenRowsDoNotOverlap: Bool
  public var createsConflictCopyForSameRowInkEdits: Bool
  public var keepsBothInkVersions: Bool
  public var surfacesConflictInInbox: Bool

  public init(
    resolvesByRowWhenRowsDoNotOverlap: Bool = true,
    createsConflictCopyForSameRowInkEdits: Bool = true,
    keepsBothInkVersions: Bool = true,
    surfacesConflictInInbox: Bool = true
  ) {
    self.resolvesByRowWhenRowsDoNotOverlap = resolvesByRowWhenRowsDoNotOverlap
    self.createsConflictCopyForSameRowInkEdits = createsConflictCopyForSameRowInkEdits
    self.keepsBothInkVersions = keepsBothInkVersions
    self.surfacesConflictInInbox = surfacesConflictInInbox
  }
}

public struct MobileSceneRestorationState: Codable, Equatable, Sendable {
  public var sceneId: String
  public var selectedSection: String
  public var activeModelId: String
  public var selectedPageId: String?
  public var lastSavedPaperInkPath: String?
  public var openRoutes: [String]
  public var unsavedComposerText: String?
  public var inProgressRecordingId: String?
  public var currentPageEditId: String?

  public init(
    sceneId: String,
    selectedSection: String,
    activeModelId: String,
    selectedPageId: String? = nil,
    lastSavedPaperInkPath: String? = nil,
    openRoutes: [String] = [],
    unsavedComposerText: String? = nil,
    inProgressRecordingId: String? = nil,
    currentPageEditId: String? = nil
  ) {
    self.sceneId = sceneId
    self.selectedSection = selectedSection
    self.activeModelId = activeModelId
    self.selectedPageId = selectedPageId
    self.lastSavedPaperInkPath = lastSavedPaperInkPath
    self.openRoutes = openRoutes
    self.unsavedComposerText = unsavedComposerText
    self.inProgressRecordingId = inProgressRecordingId
    self.currentPageEditId = currentPageEditId
  }
}

public struct MobileScenePersistencePolicy: Equatable, Sendable {
  public var storesStatePerScene: Bool
  public var avoidsGlobalLastOpenTabsBlob: Bool
  public var capturesCrashRecoveryDraftsPerScene: Bool
  public var restoresSceneTabsIndependently: Bool

  public init(
    storesStatePerScene: Bool = true,
    avoidsGlobalLastOpenTabsBlob: Bool = true,
    capturesCrashRecoveryDraftsPerScene: Bool = true,
    restoresSceneTabsIndependently: Bool = true
  ) {
    self.storesStatePerScene = storesStatePerScene
    self.avoidsGlobalLastOpenTabsBlob = avoidsGlobalLastOpenTabsBlob
    self.capturesCrashRecoveryDraftsPerScene = capturesCrashRecoveryDraftsPerScene
    self.restoresSceneTabsIndependently = restoresSceneTabsIndependently
  }
}

public struct MobileMultiwindowEditPolicy: Equatable, Sendable {
  public var usesPerSceneDraftIdentity: Bool
  public var detectsSameObjectOpenInMultipleScenes: Bool
  public var serializesSavesPerObject: Bool
  public var warnsBeforeConcurrentPageEditing: Bool
  public var supportsMacAndIPadMultiwindow: Bool

  public init(
    usesPerSceneDraftIdentity: Bool = true,
    detectsSameObjectOpenInMultipleScenes: Bool = true,
    serializesSavesPerObject: Bool = true,
    warnsBeforeConcurrentPageEditing: Bool = true,
    supportsMacAndIPadMultiwindow: Bool = true
  ) {
    self.usesPerSceneDraftIdentity = usesPerSceneDraftIdentity
    self.detectsSameObjectOpenInMultipleScenes = detectsSameObjectOpenInMultipleScenes
    self.serializesSavesPerObject = serializesSavesPerObject
    self.warnsBeforeConcurrentPageEditing = warnsBeforeConcurrentPageEditing
    self.supportsMacAndIPadMultiwindow = supportsMacAndIPadMultiwindow
  }
}

public enum MobileKeyboardShortcut: String, Codable, CaseIterable, Sendable {
  case newObject
  case search
  case save
  case escape
  case arrowNavigation
  case nextTab
  case previousTab
  case send
  case undo
  case redo
}

public struct MobileKeyboardShortcutPolicy: Equatable, Sendable {
  public var supportedShortcuts: Set<MobileKeyboardShortcut>
  public var commandEnterSendsMessages: Bool
  public var escapeDismissesTransientUI: Bool

  public init(
    supportedShortcuts: Set<MobileKeyboardShortcut> = Set(MobileKeyboardShortcut.allCases),
    commandEnterSendsMessages: Bool = true,
    escapeDismissesTransientUI: Bool = true
  ) {
    self.supportedShortcuts = supportedShortcuts
    self.commandEnterSendsMessages = commandEnterSendsMessages
    self.escapeDismissesTransientUI = escapeDismissesTransientUI
  }
}

public struct MobilePointerInteractionPolicy: Equatable, Sendable {
  public var supportsHover: Bool
  public var supportsRightClickContextMenus: Bool
  public var supportsPointerDragAndDrop: Bool
  public var usesVisibleResizeHandles: Bool
  public var keepsTouchAndPointerActionsEquivalent: Bool

  public init(
    supportsHover: Bool = true,
    supportsRightClickContextMenus: Bool = true,
    supportsPointerDragAndDrop: Bool = true,
    usesVisibleResizeHandles: Bool = true,
    keepsTouchAndPointerActionsEquivalent: Bool = true
  ) {
    self.supportsHover = supportsHover
    self.supportsRightClickContextMenus = supportsRightClickContextMenus
    self.supportsPointerDragAndDrop = supportsPointerDragAndDrop
    self.usesVisibleResizeHandles = usesVisibleResizeHandles
    self.keepsTouchAndPointerActionsEquivalent = keepsTouchAndPointerActionsEquivalent
  }
}

public enum MobileDropPayloadKind: String, Codable, CaseIterable, Sendable {
  case image
  case pdf
  case url
  case text
  case mailSnippet
  case file
}

public struct MobileDropAndSharePolicy: Equatable, Sendable {
  public var acceptedDropPayloads: Set<MobileDropPayloadKind>
  public var validatesSecurityScopedResources: Bool
  public var copiesImportedFilesIntoVaultAssets: Bool
  public var supportsShareExtension: Bool
  public var shareSources: Set<String>

  public init(
    acceptedDropPayloads: Set<MobileDropPayloadKind> = Set(MobileDropPayloadKind.allCases),
    validatesSecurityScopedResources: Bool = true,
    copiesImportedFilesIntoVaultAssets: Bool = true,
    supportsShareExtension: Bool = true,
    shareSources: Set<String> = ["Photos", "Files", "Mail", "Safari", "Notes"]
  ) {
    self.acceptedDropPayloads = acceptedDropPayloads
    self.validatesSecurityScopedResources = validatesSecurityScopedResources
    self.copiesImportedFilesIntoVaultAssets = copiesImportedFilesIntoVaultAssets
    self.supportsShareExtension = supportsShareExtension
    self.shareSources = shareSources
  }
}

public struct MobileCaptureAndPDFPolicy: Equatable, Sendable {
  public var supportsDocumentScanner: Bool
  public var supportsCameraImport: Bool
  public var supportsPDFAttachments: Bool
  public var supportsPDFPreview: Bool
  public var supportsPDFPageLinks: Bool
  public var supportsPDFTextExtraction: Bool

  public init(
    supportsDocumentScanner: Bool = true,
    supportsCameraImport: Bool = true,
    supportsPDFAttachments: Bool = true,
    supportsPDFPreview: Bool = true,
    supportsPDFPageLinks: Bool = true,
    supportsPDFTextExtraction: Bool = true
  ) {
    self.supportsDocumentScanner = supportsDocumentScanner
    self.supportsCameraImport = supportsCameraImport
    self.supportsPDFAttachments = supportsPDFAttachments
    self.supportsPDFPreview = supportsPDFPreview
    self.supportsPDFPageLinks = supportsPDFPageLinks
    self.supportsPDFTextExtraction = supportsPDFTextExtraction
  }
}

public struct MobileStorageBreakdown: Codable, Equatable, Sendable {
  public var vaultBytes: Int
  public var assetBytes: Int
  public var modelBytes: Int
  public var paperInkBytes: Int

  public init(vaultBytes: Int = 0, assetBytes: Int = 0, modelBytes: Int = 0, paperInkBytes: Int = 0) {
    self.vaultBytes = vaultBytes
    self.assetBytes = assetBytes
    self.modelBytes = modelBytes
    self.paperInkBytes = paperInkBytes
  }

  public var totalBytes: Int {
    vaultBytes + assetBytes + modelBytes + paperInkBytes
  }
}

public struct MobileRecordingPolicy: Equatable, Sendable {
  public var handlesAudioRouteChanges: Bool
  public var usesIntentionalAudioSessionCategory: Bool
  public var avoidsInterruptingOtherAudioUnlessRequired: Bool
  public var checkpointsInProgressRecordings: Bool
  public var supportsTranscriptLiveActivity: Bool

  public init(
    handlesAudioRouteChanges: Bool = true,
    usesIntentionalAudioSessionCategory: Bool = true,
    avoidsInterruptingOtherAudioUnlessRequired: Bool = true,
    checkpointsInProgressRecordings: Bool = true,
    supportsTranscriptLiveActivity: Bool = true
  ) {
    self.handlesAudioRouteChanges = handlesAudioRouteChanges
    self.usesIntentionalAudioSessionCategory = usesIntentionalAudioSessionCategory
    self.avoidsInterruptingOtherAudioUnlessRequired = avoidsInterruptingOtherAudioUnlessRequired
    self.checkpointsInProgressRecordings = checkpointsInProgressRecordings
    self.supportsTranscriptLiveActivity = supportsTranscriptLiveActivity
  }
}

public struct MobileLayoutAdaptationPolicy: Equatable, Sendable {
  public var iPhonePortraitOnly: Bool
  public var iPadPagesPortraitOnly: Bool
  public var iPadNonPageScreensSupportLandscape: Bool
  public var handlesFloatingKeyboard: Bool
  public var handlesSplitKeyboard: Bool
  public var respectsSafeAreas: Bool

  public init(
    iPhonePortraitOnly: Bool = true,
    iPadPagesPortraitOnly: Bool = true,
    iPadNonPageScreensSupportLandscape: Bool = true,
    handlesFloatingKeyboard: Bool = true,
    handlesSplitKeyboard: Bool = true,
    respectsSafeAreas: Bool = true
  ) {
    self.iPhonePortraitOnly = iPhonePortraitOnly
    self.iPadPagesPortraitOnly = iPadPagesPortraitOnly
    self.iPadNonPageScreensSupportLandscape = iPadNonPageScreensSupportLandscape
    self.handlesFloatingKeyboard = handlesFloatingKeyboard
    self.handlesSplitKeyboard = handlesSplitKeyboard
    self.respectsSafeAreas = respectsSafeAreas
  }
}

public struct MobileUndoIntegrationPolicy: Equatable, Sendable {
  public var mapsThreeFingerUndoRedo: Bool
  public var mapsKeyboardUndoRedo: Bool
  public var routesUndoToActiveEditor: Bool
  public var separatesPageCellUndoFromObjectCreationUndo: Bool

  public init(
    mapsThreeFingerUndoRedo: Bool = true,
    mapsKeyboardUndoRedo: Bool = true,
    routesUndoToActiveEditor: Bool = true,
    separatesPageCellUndoFromObjectCreationUndo: Bool = true
  ) {
    self.mapsThreeFingerUndoRedo = mapsThreeFingerUndoRedo
    self.mapsKeyboardUndoRedo = mapsKeyboardUndoRedo
    self.routesUndoToActiveEditor = routesUndoToActiveEditor
    self.separatesPageCellUndoFromObjectCreationUndo = separatesPageCellUndoFromObjectCreationUndo
  }
}

public struct MobileAccessibilityPolicy: Equatable, Sendable {
  public var voiceOverLabelsRequired: Bool
  public var supportsDynamicType: Bool
  public var supportsReducedMotion: Bool
  public var enforcesContrast: Bool
  public var supportsHardwareKeyboard: Bool
  public var minimumHitTargetPoints: Double

  public init(
    voiceOverLabelsRequired: Bool = true,
    supportsDynamicType: Bool = true,
    supportsReducedMotion: Bool = true,
    enforcesContrast: Bool = true,
    supportsHardwareKeyboard: Bool = true,
    minimumHitTargetPoints: Double = 44
  ) {
    self.voiceOverLabelsRequired = voiceOverLabelsRequired
    self.supportsDynamicType = supportsDynamicType
    self.supportsReducedMotion = supportsReducedMotion
    self.enforcesContrast = enforcesContrast
    self.supportsHardwareKeyboard = supportsHardwareKeyboard
    self.minimumHitTargetPoints = minimumHitTargetPoints
  }
}

public struct MobileSecurityPolicy: Equatable, Sendable {
  public var encryptsSyncPayloads: Bool
  public var signsSyncPayloads: Bool
  public var enforcesRevokedDevices: Bool
  public var supportsKeyRotation: Bool
  public var bindsDeviceIdentityToPublicKey: Bool
  public var preventsReplayWithNonces: Bool
  public var validatesImportedBundlesBeforeFetch: Bool
  public var sanitizesObjectLinks: Bool

  public init(
    encryptsSyncPayloads: Bool = true,
    signsSyncPayloads: Bool = true,
    enforcesRevokedDevices: Bool = true,
    supportsKeyRotation: Bool = true,
    bindsDeviceIdentityToPublicKey: Bool = true,
    preventsReplayWithNonces: Bool = true,
    validatesImportedBundlesBeforeFetch: Bool = true,
    sanitizesObjectLinks: Bool = true
  ) {
    self.encryptsSyncPayloads = encryptsSyncPayloads
    self.signsSyncPayloads = signsSyncPayloads
    self.enforcesRevokedDevices = enforcesRevokedDevices
    self.supportsKeyRotation = supportsKeyRotation
    self.bindsDeviceIdentityToPublicKey = bindsDeviceIdentityToPublicKey
    self.preventsReplayWithNonces = preventsReplayWithNonces
    self.validatesImportedBundlesBeforeFetch = validatesImportedBundlesBeforeFetch
    self.sanitizesObjectLinks = sanitizesObjectLinks
  }
}
