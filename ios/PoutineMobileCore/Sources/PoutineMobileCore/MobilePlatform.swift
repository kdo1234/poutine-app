import Foundation

public enum PoutineMobileDeviceKind: String, Codable, Sendable {
  case iPhone
  case iPad
}

public struct PoutineMobilePlatformPolicy: Equatable, Sendable {
  public let deviceKind: PoutineMobileDeviceKind
  public let supportsMultiplePanelGroups: Bool
  public let showsPinControl: Bool
  public let showsRefreshControl: Bool
  public let showsBranchPill: Bool
  public let showsEvalTools: Bool
  public let showsPairTools: Bool
  public let showsBrowserExtensionTools: Bool
  public let bundlesSafariExtension: Bool
  public let supportsChromeExtension: Bool
  public let safariExtensionUsesContainingAppBridge: Bool
  public let safariExtensionCanWriteVaultFilesDirectly: Bool
  public let usesElectronAPIs: Bool
  public let usesLocalPoutineServer: Bool
  public let usesNativePlatformAdapters: Bool
  public let requiresSystemNotificationPermission: Bool
  public let canEditPaperInk: Bool
  public let usesLongPressForSecondaryActions: Bool
  public let presentsToolbarActionsInOverflowMenu: Bool
  public let avoidsKeyboardCoveredContent: Bool
  public let usesNativeTouchPickers: Bool
  public let minimumTouchTargetPoints: Double

  public init(deviceKind: PoutineMobileDeviceKind) {
    self.deviceKind = deviceKind
    self.supportsMultiplePanelGroups = deviceKind == .iPad
    self.showsPinControl = false
    self.showsRefreshControl = false
    self.showsBranchPill = false
    self.showsEvalTools = false
    self.showsPairTools = false
    self.showsBrowserExtensionTools = true
    self.bundlesSafariExtension = true
    self.supportsChromeExtension = false
    self.safariExtensionUsesContainingAppBridge = true
    self.safariExtensionCanWriteVaultFilesDirectly = false
    self.usesElectronAPIs = false
    self.usesLocalPoutineServer = false
    self.usesNativePlatformAdapters = true
    self.requiresSystemNotificationPermission = true
    self.canEditPaperInk = deviceKind == .iPad
    self.usesLongPressForSecondaryActions = true
    self.presentsToolbarActionsInOverflowMenu = true
    self.avoidsKeyboardCoveredContent = true
    self.usesNativeTouchPickers = true
    self.minimumTouchTargetPoints = 44
  }
}

public enum PoutineMobileSecondaryActionTrigger: String, Codable, Sendable {
  case longPress
}

public func mobileSecondaryActionTrigger(policy _: PoutineMobilePlatformPolicy) -> PoutineMobileSecondaryActionTrigger {
  .longPress
}

public enum PoutineMobilePanelAction: String, Codable, Sendable {
  case openInNewGroup
  case openInFocusedGroup
  case openInRightmostGroup
}

public func mobilePanelActionIsEnabled(_ action: PoutineMobilePanelAction, policy: PoutineMobilePlatformPolicy) -> Bool {
  switch action {
  case .openInNewGroup, .openInRightmostGroup:
    return policy.supportsMultiplePanelGroups
  case .openInFocusedGroup:
    return policy.supportsMultiplePanelGroups
  }
}

public enum PoutineMobileToolbarPresentation: String, Codable, Sendable {
  case overflowMenu
}

public func mobileToolbarPresentation(policy _: PoutineMobilePlatformPolicy) -> PoutineMobileToolbarPresentation {
  .overflowMenu
}

public enum PoutineMobilePermission: String, Codable, CaseIterable, Sendable {
  case bluetooth
  case localNetwork
  case notifications
  case microphone
  case photos
  case camera
  case speechRecognition
  case files
}

public func requiredMobilePermissions() -> [PoutineMobilePermission] {
  [
    .bluetooth,
    .localNetwork,
    .notifications,
    .microphone,
    .photos,
    .camera,
    .speechRecognition,
    .files,
  ]
}

public enum PoutineMobileRuntimeCapability: String, Codable, CaseIterable, Sendable {
  case vaultFileSystem
  case gitRepository
  case notifications
  case contextMenus
  case clipboard
  case windowing
  case localServer
  case safariExtension
  case chromeExtension
}

public func mobileRuntimeCapabilityUsesNativeAdapter(_ capability: PoutineMobileRuntimeCapability, policy: PoutineMobilePlatformPolicy) -> Bool {
  switch capability {
  case .localServer, .chromeExtension:
    return false
  case .vaultFileSystem, .gitRepository, .notifications, .contextMenus, .clipboard, .windowing, .safariExtension:
    return policy.usesNativePlatformAdapters
  }
}

public enum PoutineMobileBrowserExtensionKind: String, Codable, Sendable {
  case safariBundled
}

public enum PoutineMobileBrowserExtensionInstallFlow: String, Codable, Sendable {
  case enableBundledSafariExtensionInSettings
}

public func mobileBrowserExtensionInstallFlow(policy: PoutineMobilePlatformPolicy) -> PoutineMobileBrowserExtensionInstallFlow? {
  policy.bundlesSafariExtension ? .enableBundledSafariExtensionInSettings : nil
}
