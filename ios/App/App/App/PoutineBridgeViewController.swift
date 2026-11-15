import Capacitor
import PoutinePlugins
import PoutineMobileCore
import PoutineSyncCore
import WebKit

/// CAPBridgeViewController subclass that registers all PoutinePlugins
/// with the Capacitor bridge.
@objc(PoutineBridgeViewController)
class PoutineBridgeViewController: CAPBridgeViewController, PoutineWebBridgeHosting {
  private static let logger = PoutineNativeLogger(category: "bridge")
  private var powerDimGestureRecognizer: PowerDimInteractionGestureRecognizer?
  #if DEBUG
    private var powerDimUITestProbe: PowerDimUITestProbeView?
    private var listeningUITestProbe: ListeningUITestProbeView?
  #endif

  /// The underlying Capacitor WKWebView, used to dispatch native → web events.
  var poutineWebView: WKWebView? { bridge?.webView ?? webView }

  /// The hardware key commands live on the web view and are found through the first responder's chain. With no
  /// focused web field nothing was first responder, so a chord reached them only once the page happened to take
  /// focus (slow under load). The web view takes first responder when the controller appears, unless a field already has it.
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if let webView = poutineWebView, !webView.isFirstResponder { webView.becomeFirstResponder() }
  }

  /// Every scene's web view reads the device index through the `poutine-index:` scheme
  /// (READ-6, READ-7): one handler per web view, its own read client.
  ///
  /// No Safe Browsing check: the web view only ever loads the app's bundled page (SEC-1,
  /// WebViewNavigationPolicy sends every other site to the system). With the check on, WebKit
  /// holds the page's first paint until the check answers, and while the device has no Safe
  /// Browsing database yet (a fresh install, an erased device) that took 60 s of a blank white
  /// window, ended by "beginSafeBrowsingCheck: no threat" once the database update finished.
  override open func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
    let configuration = super.webViewConfiguration(for: instanceConfiguration)
    configuration.preferences.isFraudulentWebsiteWarningEnabled = false
    configuration.setURLSchemeHandler(PoutineIndexSchemeHandler(appOrigins: [instanceConfiguration.localURL, instanceConfiguration.serverURL]), forURLScheme: PoutineIndexSchemeHandler.scheme)
    return configuration
  }

  /// SM1: the page's edit menu (a long press, or a trackpad right-click of a selection) gets
  /// Search Vault, the action the removed renderer popover used to offer.
  override open func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
    PoutineWebView(frame: frame, configuration: configuration)
  }

  override open func capacitorDidLoad() {
    super.capacitorDidLoad()
    Self.logger.debug("native.bridge.capacitor_loaded", .safe([
      "hasBridge": .bool(bridge != nil),
    ]))
    // Every PoutinePlugins class, in the order of scripts/lib/iosPluginClasses.mjs (the
    // canonical list; iosPluginClasses.test.mjs keeps this in step). With autoRegisterPlugins
    // the bridge registers from capacitor.config.json packageClassList; this explicit pass
    // only matters when that's off, but it must never be the list that is missing a plugin.
    bridge?.registerPluginType(PoutineVaultPlugin.self)
    bridge?.registerPluginType(PoutineGitPlugin.self)
    bridge?.registerPluginType(PoutineLanSyncPlugin.self)
    bridge?.registerPluginType(PoutineSecurityPlugin.self)
    bridge?.registerPluginType(PoutineSyncPlugin.self)
    bridge?.registerPluginType(PoutinePaperEditorPlugin.self)
    bridge?.registerPluginType(PoutineMLXPlugin.self)
    bridge?.registerPluginType(PoutineSpeechPlugin.self)
    bridge?.registerPluginType(PoutineNotifyPlugin.self)
    bridge?.registerPluginType(PoutineSharePlugin.self)
    bridge?.registerPluginType(PoutineImagePlugin.self)
    bridge?.registerPluginType(PoutineNavBarPlugin.self)
    bridge?.registerPluginType(PoutineDialogPlugin.self)
    bridge?.registerPluginType(PoutineDiagnosticsPlugin.self)
    bridge?.registerPluginType(PoutinePowerDimPlugin.self)
    bridge?.registerPluginType(PoutinePeopleDirectoryPlugin.self)
    bridge?.registerPluginType(PoutineCapturePlugin.self)
    bridge?.registerPluginType(PoutineListeningPlayerPlugin.self)
    bridge?.registerPluginType(PoutineFoundationModelsPlugin.self)
    installFrameCheckedBridgeHandler()
    bridge?.registerPluginType(PoutineTextSizePlugin.self)
    bridge?.registerPluginType(PoutineProviderPlugin.self)
    installPowerDimInteractionObserver()
    #if DEBUG
      installPowerDimUITestProbeIfNeeded()
      installListeningUITestProbeIfNeeded()
      // Before the page boots and reads the vault's settings.
      UITestVaultSeeds.applyIfRequested()
      presentPowerDimPaperEditorUITestIfNeeded()
      // `-PoutineDeviceIndexProbe`: simulator checks of the device index across this process's windows.
      if let webView = poutineWebView { DeviceIndexSimulatorProbe.shared.attach(webView) }
    #endif
    Self.logger.debug("native.bridge.plugins_registered")
    installWebContentTerminationLogging()
  }

  /// OB1: a WebContent process that iOS terminated is logged; Capacitor's own delegate then
  /// resets the bridge and reloads the page (WebViewDelegationHandler), so the window comes back.
  private var webContentTerminationLogger: WebContentTerminationLogger?

  private func installWebContentTerminationLogging() {
    guard webContentTerminationLogger == nil, let webView = poutineWebView, let wrapped = webView.navigationDelegate else { return }
    let logger = WebContentTerminationLogger(wrapping: wrapped, logger: Self.logger)
    webContentTerminationLogger = logger
    webView.navigationDelegate = logger
  }

  /// Capacitor's own name for its message handler (`WebViewDelegationHandler.handlerName`, private there).
  private static let capacitorBridgeHandlerName = "bridge"

  /// SC2: Capacitor registers its `bridge` handler, which dispatches every plugin call, for all
  /// frames of the web view and never reads `frameInfo`. It is re-registered here, before the web
  /// view loads, behind the main-frame/app-origin check, so no sub-frame (a PDF preview or a
  /// nested frame) can call a plugin. No fork of Capacitor; this survives its upgrades.
  private func installFrameCheckedBridgeHandler() {
    guard let bridge, let delegationHandler = (bridge as? CapacitorBridge)?.webViewDelegationHandler else {
      Self.logger.error("native.bridge.frame_check_unavailable")
      assertionFailure("Capacitor's bridge handler could not be wrapped (SC2)")
      return
    }
    let controller = delegationHandler.contentController
    controller.removeScriptMessageHandler(forName: Self.capacitorBridgeHandlerName)
    controller.add(
      FrameCheckedScriptMessageHandler(delegationHandler, appOrigins: bridge.poutineAppOrigins),
      name: Self.capacitorBridgeHandlerName
    )
  }

  private func installPowerDimInteractionObserver() {
    guard powerDimGestureRecognizer == nil else { return }
    guard let targetView = poutineWebView ?? view else { return }
    let recognizer = PowerDimInteractionGestureRecognizer()
    recognizer.cancelsTouchesInView = false
    recognizer.delaysTouchesBegan = false
    recognizer.delaysTouchesEnded = false
    recognizer.delegate = recognizer
    targetView.addGestureRecognizer(recognizer)
    powerDimGestureRecognizer = recognizer
  }

  #if DEBUG
    private func installPowerDimUITestProbeIfNeeded() {
      guard powerDimUITestProbe == nil else { return }
      let arguments = ProcessInfo.processInfo.arguments
      guard arguments.contains("--poutine-ui-test-power-dim-probe") else { return }
      if arguments.contains("--poutine-ui-test-power-dim-persist-on") {
        PoutinePowerDimRuntime.requestSettingsChangeForUITesting(enabled: true, pauseWhileDrawingOrRecording: nil)
      }
      if arguments.contains("--poutine-ui-test-power-dim-persist-off") {
        PoutinePowerDimRuntime.requestSettingsChangeForUITesting(enabled: false, pauseWhileDrawingOrRecording: true)
      }
      let probe = PowerDimUITestProbeView()
      probe.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(probe)
      NSLayoutConstraint.activate([
        probe.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 8),
        probe.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -8),
      ])
      powerDimUITestProbe = probe
    }

    /// `--poutine-ui-test-listening-probe` (ListeningUITests): a small native panel that shows what
    /// the Learn listening player is really playing and sends it headphone-style commands.
    private func installListeningUITestProbeIfNeeded() {
      guard listeningUITestProbe == nil, ProcessInfo.processInfo.arguments.contains("--poutine-ui-test-listening-probe") else { return }
      let probe = ListeningUITestProbeView()
      probe.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(probe)
      NSLayoutConstraint.activate([
        probe.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -8),
        probe.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -8),
      ])
      listeningUITestProbe = probe
    }

    private func presentPowerDimPaperEditorUITestIfNeeded() {
      guard ProcessInfo.processInfo.arguments.contains("--poutine-ui-test-power-dim-paper-editor") else { return }
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        PoutinePaperEditorRuntime.presentUITestEditor(from: self)
      }
    }
  #endif
}

#if DEBUG
  private final class PowerDimUITestProbeView: UIView {
    private let stateLabel = UILabel()
    private var suppressionToken: String?
    private var observers: [NSObjectProtocol] = []

    override init(frame: CGRect) {
      super.init(frame: frame)
      isAccessibilityElement = false
      backgroundColor = UIColor.systemBackground.withAlphaComponent(0.94)
      layer.borderColor = UIColor.systemBlue.cgColor
      layer.borderWidth = 1
      layer.cornerRadius = 8
      setupContent()
      installObservers()
      refresh()
    }

    @available(*, unavailable, message: "Use init(frame:)")
    required init?(coder: NSCoder) {
      fatalError("init(coder:) has not been implemented")
    }

    isolated deinit {
      for observer in observers {
        NotificationCenter.default.removeObserver(observer)
      }
    }

    private func setupContent() {
      stateLabel.font = .systemFont(ofSize: 11, weight: .semibold)
      stateLabel.textColor = .label
      stateLabel.accessibilityIdentifier = "power-dim-test-state"
      stateLabel.numberOfLines = 0

      let stack = UIStackView(arrangedSubviews: [
        stateLabel,
        button(title: "Fast", identifier: "power-dim-test-enable-fast", action: #selector(enableFastTapped)),
        button(title: "Interact", identifier: "power-dim-test-interact", action: #selector(interactTapped)),
        button(title: "Acquire", identifier: "power-dim-test-acquire-drawing", action: #selector(acquireTapped)),
        button(title: "Release", identifier: "power-dim-test-release-suppression", action: #selector(releaseTapped)),
        button(title: "NoPause", identifier: "power-dim-test-disable-pause", action: #selector(disablePauseTapped)),
        button(title: "PersistOn", identifier: "power-dim-test-persist-on", action: #selector(persistOnTapped)),
        button(title: "PersistOff", identifier: "power-dim-test-persist-off", action: #selector(persistOffTapped)),
      ])
      stack.axis = .vertical
      stack.spacing = 4
      stack.translatesAutoresizingMaskIntoConstraints = false
      addSubview(stack)
      NSLayoutConstraint.activate([
        stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 6),
        stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -6),
        stack.topAnchor.constraint(equalTo: topAnchor, constant: 6),
        stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -6),
        widthAnchor.constraint(equalToConstant: 180),
      ])
    }

    private func button(title: String, identifier: String, action: Selector) -> UIButton {
      let button = UIButton(type: .system)
      button.setTitle(title, for: .normal)
      button.titleLabel?.font = .systemFont(ofSize: 11, weight: .medium)
      button.accessibilityIdentifier = identifier
      button.addTarget(self, action: action, for: .touchUpInside)
      return button
    }

    private func installObservers() {
      let center = NotificationCenter.default
      observers.append(center.addObserver(
        forName: Notification.Name("PoutinePowerDimStateChanged"),
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.refresh()
      })
      observers.append(center.addObserver(
        forName: Notification.Name("PoutinePowerDimSettingsChanged"),
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.refresh()
      })
    }

    @objc private func enableFastTapped() {
      PoutinePowerDimRuntime.configureForUITesting(
        enabled: true,
        dimAfter: 1,
        pauseWhileDrawingOrRecording: nil
      )
      refresh()
    }

    @objc private func interactTapped() {
      PoutinePowerDimRuntime.userDidInteract()
      refresh()
    }

    @objc private func acquireTapped() {
      suppressionToken = PoutinePowerDimRuntime.acquireSuppressionForUITesting(
        reason: "drawing",
        owner: "ui-test"
      )
      refresh()
    }

    @objc private func releaseTapped() {
      if let suppressionToken {
        PoutinePowerDimRuntime.releaseSuppressionForUITesting(token: suppressionToken)
      }
      suppressionToken = nil
      refresh()
    }

    @objc private func disablePauseTapped() {
      PoutinePowerDimRuntime.configureForUITesting(
        enabled: true,
        dimAfter: 1,
        pauseWhileDrawingOrRecording: false
      )
      refresh()
    }

    @objc private func persistOnTapped() {
      PoutinePowerDimRuntime.requestSettingsChangeForUITesting(enabled: true, pauseWhileDrawingOrRecording: nil)
    }

    @objc private func persistOffTapped() {
      PoutinePowerDimRuntime.requestSettingsChangeForUITesting(enabled: false, pauseWhileDrawingOrRecording: true)
    }

    private func refresh() {
      let event = PoutinePowerDimRuntime.stateForUITesting()
      let state = event["state"] as? String ?? "unknown"
      let brightnessManaged = event["brightnessManaged"] as? Bool ?? false
      let suppressionReasons = (event["suppressionReasons"] as? [String] ?? []).joined(separator: ",")
      let settings = event["settings"] as? [String: Any] ?? [:]
      let settingsEnabled = settings["enabled"] as? Bool ?? false
      let pause = settings["pauseWhileDrawingOrRecording"] as? Bool ?? true
      let settingsFileJSON = (event["settingsFileJSON"] as? String ?? "")
        .replacingOccurrences(of: "\n", with: " ")
        .replacingOccurrences(of: "\"", with: "'")
      stateLabel.text = "Power Dim Test state \(state) brightnessManaged \(brightnessManaged) settingsEnabled \(settingsEnabled) pause \(pause) suppressions \(suppressionReasons) settingsFileJSON \(settingsFileJSON)"
    }
  }
#endif

#if DEBUG
  /// The listening player's state for XCUITest (`listening-test-state`), refreshed four times a
  /// second, plus Next / Got it buttons that drive the player as the headphones or Watch would.
  private final class ListeningUITestProbeView: UIView {
    private let stateLabel = UILabel()
    private var timer: Timer?

    override init(frame: CGRect) {
      super.init(frame: frame)
      backgroundColor = UIColor.systemBackground.withAlphaComponent(0.94)
      layer.borderColor = UIColor.systemGreen.cgColor
      layer.borderWidth = 1
      layer.cornerRadius = 8
      stateLabel.font = .systemFont(ofSize: 9, weight: .semibold)
      stateLabel.textColor = .label
      stateLabel.numberOfLines = 0
      stateLabel.accessibilityIdentifier = "listening-test-state"
      let buttons = UIStackView(arrangedSubviews: [
        button(title: "Next", identifier: "listening-test-next", command: "nextTrack"),
        button(title: "Got it", identifier: "listening-test-got-it", command: "gotIt"),
      ])
      buttons.axis = .horizontal
      buttons.spacing = 8
      let stack = UIStackView(arrangedSubviews: [stateLabel, buttons])
      stack.axis = .vertical
      stack.spacing = 4
      stack.translatesAutoresizingMaskIntoConstraints = false
      addSubview(stack)
      NSLayoutConstraint.activate([
        stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 6),
        stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -6),
        stack.topAnchor.constraint(equalTo: topAnchor, constant: 6),
        stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -6),
        widthAnchor.constraint(equalToConstant: 170),
      ])
      refresh()
      timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.refresh() }
      }
    }

    @available(*, unavailable, message: "Use init(frame:)")
    required init?(coder: NSCoder) {
      fatalError("init(coder:) has not been implemented")
    }

    isolated deinit {
      timer?.invalidate()
    }

    /// Only the buttons take touches: a tap on the state text reaches the web view under it.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
      var view = super.hitTest(point, with: event)
      while let current = view, current !== self {
        if current is UIButton { return current }
        view = current.superview
      }
      return nil
    }

    private func button(title: String, identifier: String, command: String) -> UIButton {
      let button = UIButton(type: .system, primaryAction: UIAction(title: title) { _ in
        MainActor.assumeIsolated { ListeningPlayerRuntime.commandForUITesting(command) }
      })
      button.titleLabel?.font = .systemFont(ofSize: 11, weight: .medium)
      button.accessibilityIdentifier = identifier
      return button
    }

    private func refresh() {
      stateLabel.text = ListeningPlayerRuntime.diagnosticsForUITesting()
    }
  }
#endif

/// The iPadOS menu bar from the shortcuts registry (SM14, KF15): the generated `hardwareKeyMenus`, built for the main
/// menu system. UIKit asks the app delegate for it (`AppDelegate.buildMenu`), never the web view.
enum HardwareKeyMainMenu {
  static func build(with builder: UIMenuBuilder) {
    var previous = UIMenu.Identifier.edit
    for menu in hardwareKeyMenus {
      let identifier = UIMenu.Identifier("com.poutine.menu.\(menu.title.lowercased())")
      builder.insertSibling(UIMenu(title: menu.title, identifier: identifier, children: menu.commands.map { $0.keyCommand() }), afterMenu: previous)
      previous = identifier
    }
  }
}

extension HardwareKeyCommand {
  /// One action serves every command, so the command id is the property list: it tells them apart, and UIKit
  /// rejects a menu whose elements are the same action twice ("Inserted elements contain duplicates").
  func keyCommand() -> UIKeyCommand {
    UIKeyCommand(title: title, action: #selector(PoutineWebView.dispatchHardwareKeyCommand(_:)), input: input, modifierFlags: modifiers, propertyList: commandId)
  }
}

/// The web view with Search Vault in its edit menu. The item is deferred so it shows only while
/// the page has a selection; choosing it sends the page the `searchVaultSelection` key command,
/// which reads the selection itself (src/platform/iosNativeBridge.ts).
final class PoutineWebView: WKWebView {
  static let selectionSearchCommand = "searchVaultSelection"
  private static let hasSelectionScript = """
    (function () {
      var e = document.activeElement;
      if (e && typeof e.selectionStart === 'number' && e.selectionEnd > e.selectionStart) return true;
      return String(window.getSelection()).trim().length > 0;
    })()
    """

  // MARK: - Hardware keyboard commands
  //
  // Command-backed keys are the desktop command ids in src/platform/iosKeyCommands.ts (same key and
  // label). The page runs that id; it does not synthesize a keypress. The actions live on this view
  // controller, in the key window's responder chain: an action on the app delegate is never reached
  // in a scene-based app (HardwareKeyCommandsUITests found it).
  override var keyCommands: [UIKeyCommand]? {
    hardwareKeyCommands.map { command in
      let key = command.keyCommand()
      // Undo and redo are the page's commands (edit.undo, edit.redo); the system's text undo must not take the chord first.
      key.wantsPriorityOverSystemBehavior = true
      return key
    } + [
      UIKeyCommand(title: "Close / Dismiss", action: #selector(keyEscape), input: UIKeyCommand.inputEscape, modifierFlags: []),
      UIKeyCommand(title: "Send / Confirm", action: #selector(keyConfirm), input: "\r", modifierFlags: .command),
    ]
  }

  /// The action of every registry key command in the menu bar: the sender's property list is the command id.
  @objc func dispatchHardwareKeyCommand(_ sender: UIKeyCommand) {
    guard let commandId = sender.propertyList as? String else { return }
    dispatchKeyCommand(commandId)
  }

  @objc private func keyEscape() { dispatchKeyCommand("escape") }

  @objc private func keyConfirm() { dispatchKeyCommand("confirm") }

  /// A key command goes to the key window's scene and no other.
  private func dispatchKeyCommand(_ command: String) {
    #if DEBUG
      KeyCommandUITestLog.record(command)
    #endif
    SceneWebLayer.keyScene()?.dispatchToWebLayer("poutineKeyCommand", detail: ["command": command])
  }

  override func buildMenu(with builder: UIMenuBuilder) {
    super.buildMenu(with: builder)
    guard builder.system == .context, builder.menu(for: .standardEdit) != nil else { return }
    let search = UIDeferredMenuElement.uncached { [weak self] completion in
      guard let self else { return completion([]) }
      self.evaluateJavaScript(Self.hasSelectionScript) { result, _ in
        guard result as? Bool == true else { return completion([]) }
        completion([
          UIAction(title: "Search Vault", image: UIImage(systemName: "magnifyingglass")) { [weak self] _ in
            let js = "window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: '\(Self.selectionSearchCommand)' } }))"
            self?.evaluateJavaScript(js, completionHandler: nil)
          },
        ])
      }
    }
    builder.insertChild(UIMenu(title: "", options: .displayInline, children: [search]), atEndOfMenu: .standardEdit)
  }
}

private final class PowerDimInteractionGestureRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    signalInteraction()
    state = .possible
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    signalInteraction()
    state = .possible
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent) {
    signalInteraction()
    state = .possible
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }

  private func signalInteraction() {
    Task { @MainActor in
      PoutinePowerDimRuntime.userDidInteract()
    }
  }
}

/// Forwards every navigation callback to Capacitor's delegate and logs a WebContent process
/// termination first (OB1). It holds the wrapped delegate weakly, as WKWebView does.
final class WebContentTerminationLogger: NSObject, WKNavigationDelegate {
  private weak var wrapped: WKNavigationDelegate?
  private let logger: PoutineNativeLogger

  init(wrapping wrapped: WKNavigationDelegate, logger: PoutineNativeLogger) {
    self.wrapped = wrapped
    self.logger = logger
  }

  override func responds(to aSelector: Selector?) -> Bool {
    super.responds(to: aSelector) || (wrapped?.responds(to: aSelector) ?? false)
  }

  override func forwardingTarget(for aSelector: Selector?) -> Any? {
    wrapped?.responds(to: aSelector) == true ? wrapped : super.forwardingTarget(for: aSelector)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    logger.error("native.webview.content_process_terminated", .safe(["reloading": .bool(true)]))
    if wrapped?.responds(to: #selector(WKNavigationDelegate.webViewWebContentProcessDidTerminate(_:))) == true {
      wrapped?.webViewWebContentProcessDidTerminate?(webView)
    } else {
      webView.reload()
    }
  }
}
