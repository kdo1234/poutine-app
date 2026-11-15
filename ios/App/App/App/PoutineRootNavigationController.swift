import UIKit
import WebKit
import PoutineMobileCore
import PoutinePlugins
import PoutineSyncCore

private struct NativeChromePalette {
  let background: UIColor
  let text: UIColor
  let icon: UIColor
  let divider: UIColor
  let disabled: UIColor
  let pressedBackground: UIColor
  let interfaceStyle: UIUserInterfaceStyle
  let statusBarStyle: UIStatusBarStyle

  init(
    background: UIColor,
    text: UIColor,
    icon: UIColor,
    divider: UIColor,
    disabled: UIColor,
    pressedBackground: UIColor,
    interfaceStyle: UIUserInterfaceStyle,
    statusBarStyle: UIStatusBarStyle
  ) {
    self.background = background
    self.text = text
    self.icon = icon
    self.divider = divider
    self.disabled = disabled
    self.pressedBackground = pressedBackground
    self.interfaceStyle = interfaceStyle
    self.statusBarStyle = statusBarStyle
  }

  static let light = NativeChromePalette(
    background: UIColor.poutineChromeColor(0xFBF8F1),
    text: UIColor.poutineChromeColor(0x1F1A14),
    icon: UIColor.poutineChromeColor(0x6F5F49),
    divider: UIColor.poutineChromeColor(0xD6C8B6),
    disabled: UIColor.poutineChromeColor(0x8A8176),
    pressedBackground: UIColor.poutineChromeColor(0xEEE7DA),
    interfaceStyle: .light,
    statusBarStyle: .darkContent
  )

  static let dark = NativeChromePalette(
    background: UIColor.poutineChromeColor(0x17130F),
    text: UIColor.poutineChromeColor(0xF5EADB),
    icon: UIColor.poutineChromeColor(0xC9B79F),
    divider: UIColor.poutineChromeColor(0x5B4B39),
    disabled: UIColor.poutineChromeColor(0xA99884),
    pressedBackground: UIColor.poutineChromeColor(0x342B22),
    interfaceStyle: .dark,
    statusBarStyle: .lightContent
  )

  init(theme: String) {
    self = theme == "dark" ? .dark : .light
  }
}

private extension UIColor {
  static func poutineChromeColor(_ hex: UInt32, alpha: CGFloat = 1) -> UIColor {
    UIColor(
      red: CGFloat((hex >> 16) & 0xFF) / 255,
      green: CGFloat((hex >> 8) & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255,
      alpha: alpha
    )
  }
}

/// Root container for the iPhone layout.
///
/// Hosts the single shared Capacitor web view (`contentViewController`) inside a
/// native `UINavigationController`. The navigation bar shows a left menu/title
/// cluster (`leftBarButtonItem`) that opens the web slide-out menu.
///
/// The navigation bar is configured with an **opaque** background so the web
/// content (whose view *is* the WKWebView) is laid out *below* the bar instead
/// of underlapping it. Combined with `viewport-fit=cover` + `env(safe-area-*)`
/// in CSS, this keeps panel content clear of the status bar, notch, nav bar,
/// and home indicator.
@objc(PoutineRootNavigationController)
final class PoutineRootNavigationController: UINavigationController, @MainActor PoutineNativeChromeController {
  /// The shared web content view controller (the Capacitor bridge VC).
  private let contentViewController: UIViewController
  private var actionButtonIdsByTag: [Int: String] = [:]
  private weak var menuButton: UIButton?
  private var currentTitle = ""
  private var currentTitleSystemImageName: String?
  private var chromePalette = NativeChromePalette.light
  private var rightBarButtonItemCount: Int = 0
  /// Width cap on the leading title so the trailing X/ellipsis bar items always
  /// fit and are never collapsed into a UIKit overflow menu. Recomputed on every
  /// layout pass because the real bar width is unknown when JS first sets state.
  private var titleWidthConstraint: NSLayoutConstraint?
  /// Live references to the leading title views so a title change can mutate them in
  /// place instead of rebuilding leftBarButtonItem (which resigns the web view's first
  /// responder and dismisses the keyboard).
  private weak var leadingTitleStack: UIStackView?
  private weak var leadingTitleLabel: UILabel?
  private weak var leadingTitleImageView: UIImageView?

  init(contentViewController: UIViewController) {
    self.contentViewController = contentViewController
    super.init(nibName: nil, bundle: nil)
    setViewControllers([contentViewController], animated: false)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func viewDidLoad() {
    super.viewDidLoad()
    configureOpaqueNavigationBar()
    poutineSetMenuButton("Menu")
  }

  /// Opaque, non-translucent bar so UIKit insets the hosted web view beneath it
  /// (content does not extend under opaque bars by default).
  private func configureOpaqueNavigationBar() {
    let appearance = UINavigationBarAppearance()
    appearance.configureWithOpaqueBackground()
    applyNavigationBarAppearance(appearance)
    navigationBar.isTranslucent = false
    navigationBar.prefersLargeTitles = false
    navigationBar.tintColor = chromePalette.icon
  }

  // MARK: - PoutineNativeChromeController

  func poutineSetTitle(_ title: String, systemImageName: String?) {
    DispatchQueue.main.async {
      guard title != self.currentTitle || systemImageName != self.currentTitleSystemImageName else { return }
      self.currentTitle = title
      self.currentTitleSystemImageName = systemImageName
      // Mutate the live title views in place when they exist. Rebuilding the leading bar
      // item (configureLeadingNavigationItem) reassigns navigationItem.leftBarButtonItem,
      // which makes UIKit resign the hosted web view's first responder and dismisses the
      // composer keyboard. The web layer re-pushes the chat title whenever its thread
      // store re-emits — including right as you tap the composer — so an in-place update
      // is required to keep the keyboard up even when the title actually changes.
      if self.leadingTitleLabel != nil {
        self.applyLeadingTitleContents(title: title, systemImageName: systemImageName)
      } else {
        self.configureLeadingNavigationItem()
      }
    }
  }

  private func configureLeadingNavigationItem() {
    // Reuse the existing leading bar item when it's already built. Reassigning
    // navigationItem.leftBarButtonItem (a fresh UIStackView custom view) makes UIKit
    // resign the hosted web view's first responder and dismisses the composer keyboard.
    // The action/menu/ellipsis setters call this only to re-cap the title width after the
    // trailing item count changes — which can be done in place — so they must NOT rebuild.
    if leadingTitleStack != nil {
      titleWidthConstraint?.constant = maxLeadingTitleWidth()
      applyLeadingTitleContents(title: currentTitle, systemImageName: currentTitleSystemImageName)
      return
    }
    let button = menuButton ?? makeMomentaryChromeButton(
      systemImageName: "sidebar.leading",
      accessibilityLabel: "Menu",
      action: #selector(menuButtonTapped(_:))
    )
    menuButton = button

    let titleView = makeLeadingTitleView(title: currentTitle, systemImageName: currentTitleSystemImageName)
    let stack = UIStackView(arrangedSubviews: [button, titleView])
    stack.axis = .horizontal
    stack.alignment = .center
    stack.spacing = 3
    stack.distribution = .fill
    stack.isAccessibilityElement = false
    stack.translatesAutoresizingMaskIntoConstraints = false
    titleView.setContentHuggingPriority(.defaultLow, for: .horizontal)
    titleView.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    button.setContentHuggingPriority(.required, for: .horizontal)
    button.setContentCompressionResistancePriority(.required, for: .horizontal)
    let widthConstraint = titleView.widthAnchor.constraint(lessThanOrEqualToConstant: maxLeadingTitleWidth())
    widthConstraint.priority = .required
    widthConstraint.isActive = true
    titleWidthConstraint = widthConstraint

    contentViewController.navigationItem.leftBarButtonItem = UIBarButtonItem(customView: stack)
    if NativeLeadingChrome.clearsCenteredTitleView {
      contentViewController.navigationItem.titleView = nil
    }
  }

  /// Largest width the leading title may occupy while guaranteeing room for the
  /// menu button, every trailing bar button item, system layout margins, and a
  /// safety gap. The title truncates to fit; the trailing X/ellipsis never get
  /// collapsed into an overflow menu. Generous per-item reserve (52pt) covers the
  /// 44pt tap target plus UIKit inter-item spacing.
  private func maxLeadingTitleWidth() -> CGFloat {
    let measured = navigationBar.bounds.width > 0 ? navigationBar.bounds.width : view.bounds.width
    let barWidth = measured > 0 ? measured : 375
    let menuCluster: CGFloat = NativeLeadingChrome.menuButtonSide + 3 // menu button + stack spacing
    let trailing = CGFloat(rightBarButtonItemCount) * 52
    let sideMargins: CGFloat = 40 // ~20pt system margin each side
    let safetyGap: CGFloat = 20 // keeps UIKit from collapsing trailing items
    return max(48, barWidth - menuCluster - trailing - sideMargins - safetyGap)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    // The real bar width is unknown when JS first pushes title/action state, so
    // recompute the title cap once UIKit has laid the bar out (and on rotation).
    guard let constraint = titleWidthConstraint else { return }
    let target = maxLeadingTitleWidth()
    if abs(constraint.constant - target) > 0.5 {
      constraint.constant = target
    }
  }

  /// Builds a stable [image, label] stack and stores live references so later title
  /// changes can update it in place (see applyLeadingTitleContents) instead of rebuilding
  /// the bar item. The image is hidden — and excluded from stack layout — when there is no
  /// system image, so this single structure covers both the icon+title and title-only cases.
  private func makeLeadingTitleView(title: String, systemImageName: String?) -> UIView {
      let font = UIFont.preferredFont(forTextStyle: .headline)
      let label = UILabel()
      label.font = font
      label.textColor = self.chromePalette.text
      label.textAlignment = NativeLeadingChrome.titleAlignsLeading ? .left : .natural
      label.adjustsFontForContentSizeCategory = true
      label.lineBreakMode = NativeLeadingChrome.titleTruncatesTail ? .byTruncatingTail : .byClipping
      label.numberOfLines = 1
      label.isAccessibilityElement = false
      label.setContentHuggingPriority(.defaultLow, for: .horizontal)
      label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

      let imageView = UIImageView()
      imageView.tintColor = self.chromePalette.icon
      imageView.contentMode = .scaleAspectFit
      imageView.setContentHuggingPriority(.required, for: .horizontal)
      imageView.setContentCompressionResistancePriority(.required, for: .horizontal)
      imageView.widthAnchor.constraint(equalToConstant: font.pointSize).isActive = true
      imageView.heightAnchor.constraint(equalToConstant: font.pointSize).isActive = true

      let stack = UIStackView(arrangedSubviews: [imageView, label])
      stack.axis = .horizontal
      stack.alignment = .center
      stack.spacing = 6
      stack.distribution = .fill
      stack.isAccessibilityElement = true
      stack.setContentHuggingPriority(.defaultLow, for: .horizontal)
      stack.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

      self.leadingTitleStack = stack
      self.leadingTitleLabel = label
      self.leadingTitleImageView = imageView
      applyLeadingTitleContents(title: title, systemImageName: systemImageName)
      return stack
  }

  /// Updates the existing leading title label/image without touching navigationItem, so
  /// (unlike rebuilding leftBarButtonItem) it never resigns the web view's first responder.
  private func applyLeadingTitleContents(title: String, systemImageName: String?) {
    leadingTitleLabel?.text = title
    let image = systemImageName.flatMap { name in name.isEmpty ? nil : chromeImage(named: name) }
    leadingTitleImageView?.image = image
    leadingTitleImageView?.isHidden = (image == nil)
    leadingTitleStack?.accessibilityLabel = title
  }

  private func chromeImage(named name: String) -> UIImage? {
    if name == NativeLeadingChrome.tabsStackImageName {
      return makeTabsStackImage()
    }
    return UIImage(systemName: name)
  }

  private func makeTabsStackImage() -> UIImage {
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: 24, height: 24))
    return renderer.image { _ in
      let path = UIBezierPath(roundedRect: CGRect(x: 8, y: 4, width: 12, height: 12), cornerRadius: 2)
      path.append(UIBezierPath(roundedRect: CGRect(x: 4, y: 8, width: 12, height: 12), cornerRadius: 2))
      UIColor.black.setStroke()
      path.lineWidth = 1.75
      path.lineCapStyle = .round
      path.lineJoinStyle = .round
      path.stroke()
    }.withRenderingMode(.alwaysTemplate)
  }

  func poutineSetMenuButton(_ accessibilityLabel: String) {
    DispatchQueue.main.async {
      let label = accessibilityLabel.isEmpty ? "Menu" : accessibilityLabel
      // If the leading item already exists, just relabel the live button in place —
      // creating a new button + rebuilding the bar item would resign the web view's
      // first responder (the menu icon/action never actually changes).
      if self.leadingTitleStack != nil, let existing = self.menuButton {
        existing.accessibilityLabel = label
        return
      }
      let button = self.makeMomentaryChromeButton(
        systemImageName: "sidebar.leading",
        accessibilityLabel: label,
        action: #selector(self.menuButtonTapped(_:))
      )
      self.menuButton = button
      self.configureLeadingNavigationItem()
    }
  }

  func poutineClearMenuButton() {
    DispatchQueue.main.async {
      self.menuButton = nil
      self.leadingTitleStack = nil
      self.leadingTitleLabel = nil
      self.leadingTitleImageView = nil
      self.contentViewController.navigationItem.leftBarButtonItem = nil
    }
  }

  func poutineSetEllipsisButton() {
    DispatchQueue.main.async {
      self.actionButtonIdsByTag = [:]
      let button = UIBarButtonItem(
        image: UIImage(systemName: "ellipsis"),
        style: .plain,
        target: self,
        action: #selector(self.ellipsisButtonTapped)
      )
      button.accessibilityLabel = "More actions"
      button.tintColor = self.chromePalette.icon
      self.contentViewController.navigationItem.rightBarButtonItems = nil
      self.contentViewController.navigationItem.rightBarButtonItem = button
      self.rightBarButtonItemCount = 1
      self.configureLeadingNavigationItem()
    }
  }

  func poutineSetActionButtons(_ actions: [[String: Any]]) {
    DispatchQueue.main.async {
      self.actionButtonIdsByTag = [:]
      // At most three (nativeNavBarActionLimit in src/components/phoneActionBarModel.tsx):
      // a bar action, More actions and Close; the web side moves anything else into the ••• menu.
      let buttons = actions.prefix(3).enumerated().compactMap { index, action -> UIBarButtonItem? in
        guard
          let id = action["id"] as? String,
          let label = action["label"] as? String,
          let systemImage = action["systemImage"] as? String
        else { return nil }
        let button = UIBarButtonItem(
          image: UIImage(systemName: systemImage),
          style: .plain,
          target: self,
          action: #selector(self.actionButtonTapped(_:))
        )
        let tag = 1000 + index
        button.tag = tag
        button.accessibilityLabel = label
        button.tintColor = self.chromePalette.icon
        button.isEnabled = !(action["disabled"] as? Bool ?? false)
        self.actionButtonIdsByTag[tag] = id
        return button
      }
      self.contentViewController.navigationItem.rightBarButtonItem = nil
      let ordered = NativeLeadingChrome.preservesActionButtonOrder ? buttons : Array(buttons.reversed())
      self.contentViewController.navigationItem.rightBarButtonItems = ordered
      self.rightBarButtonItemCount = buttons.count
      self.configureLeadingNavigationItem()
    }
  }

  func poutineClearEllipsisButton() {
    DispatchQueue.main.async {
      self.actionButtonIdsByTag = [:]
      self.contentViewController.navigationItem.rightBarButtonItem = nil
      self.contentViewController.navigationItem.rightBarButtonItems = nil
      self.rightBarButtonItemCount = 0
      self.configureLeadingNavigationItem()
    }
  }

  func poutineSetAppearance(_ theme: String) {
    DispatchQueue.main.async {
      self.chromePalette = NativeChromePalette(theme: theme)
      self.view.overrideUserInterfaceStyle = self.chromePalette.interfaceStyle
      self.contentViewController.overrideUserInterfaceStyle = self.chromePalette.interfaceStyle
      self.navigationController?.overrideUserInterfaceStyle = self.chromePalette.interfaceStyle
      self.navigationBar.tintColor = self.chromePalette.icon
      let appearance = UINavigationBarAppearance()
      appearance.configureWithOpaqueBackground()
      self.applyNavigationBarAppearance(appearance)
      self.menuButton?.setNeedsUpdateConfiguration()
      self.recolorTitleView(self.contentViewController.navigationItem.titleView)
      self.recolorTitleView(self.contentViewController.navigationItem.leftBarButtonItem?.customView)
      self.contentViewController.navigationItem.rightBarButtonItem?.tintColor = self.chromePalette.icon
      self.contentViewController.navigationItem.rightBarButtonItems?.forEach { $0.tintColor = self.chromePalette.icon }
      self.setNeedsStatusBarAppearanceUpdate()
    }
  }

  override var preferredStatusBarStyle: UIStatusBarStyle {
    chromePalette.statusBarStyle
  }

  private func applyNavigationBarAppearance(_ appearance: UINavigationBarAppearance) {
    appearance.backgroundColor = chromePalette.background
    appearance.shadowColor = chromePalette.divider
    appearance.titleTextAttributes = [.foregroundColor: chromePalette.text]
    appearance.buttonAppearance.normal.titleTextAttributes = [.foregroundColor: chromePalette.icon]
    appearance.buttonAppearance.disabled.titleTextAttributes = [.foregroundColor: chromePalette.disabled]
    navigationBar.standardAppearance = appearance
    navigationBar.scrollEdgeAppearance = appearance
    navigationBar.compactAppearance = appearance
  }

  private func recolorTitleView(_ view: UIView?) {
    guard let view else { return }
    if let label = view as? UILabel {
      label.textColor = chromePalette.text
    } else if let imageView = view as? UIImageView {
      imageView.tintColor = chromePalette.icon
    }
    view.tintColor = chromePalette.icon
    view.subviews.forEach { self.recolorTitleView($0) }
  }

  private func makeMomentaryChromeButton(
    systemImageName: String,
    accessibilityLabel: String,
    action: Selector
  ) -> UIButton {
    var configuration = UIButton.Configuration.plain()
    configuration.image = UIImage(systemName: systemImageName)
    configuration.baseForegroundColor = chromePalette.icon
    configuration.contentInsets = NSDirectionalEdgeInsets(
      top: NativeLeadingChrome.contentInsetTop,
      leading: NativeLeadingChrome.contentInsetLeading,
      bottom: NativeLeadingChrome.contentInsetBottom,
      trailing: NativeLeadingChrome.contentInsetTrailing
    )
    configuration.background.cornerRadius = 9

    let button = UIButton(type: .system)
    button.configuration = configuration
    button.accessibilityLabel = accessibilityLabel
    button.translatesAutoresizingMaskIntoConstraints = false
    button.widthAnchor.constraint(equalToConstant: NativeLeadingChrome.menuButtonSide).isActive = true
    button.heightAnchor.constraint(equalToConstant: NativeLeadingChrome.menuButtonSide).isActive = true
    button.addTarget(self, action: action, for: .touchUpInside)
    button.addTarget(self, action: #selector(clearChromeButtonHighlight(_:)), for: [.touchCancel, .touchDragExit, .touchUpOutside])
    button.configurationUpdateHandler = { [weak self] button in
      guard var updated = button.configuration else { return }
      let palette = self?.chromePalette ?? .light
      updated.baseForegroundColor = palette.icon
      updated.background.backgroundColor = button.isHighlighted
        ? palette.pressedBackground
        : .clear
      button.configuration = updated
    }
    return button
  }

  @objc private func clearChromeButtonHighlight(_ sender: UIButton) {
    sender.isHighlighted = false
    sender.setNeedsUpdateConfiguration()
  }

  @objc private func menuButtonTapped(_ sender: UIButton) {
    clearChromeButtonHighlight(sender)
    dispatchToWeb("poutineNavBarMenuTap", detail: [:])
  }

  @objc private func ellipsisButtonTapped() {
    dispatchToWeb("poutineNavBarEllipsisTap", detail: [:])
  }

  @objc private func actionButtonTapped(_ sender: UIBarButtonItem) {
    guard let id = actionButtonIdsByTag[sender.tag] else { return }
    dispatchToWeb("poutineNavBarActionTap", detail: ["id": id])
  }

  // MARK: - Web messaging

  private func dispatchToWeb(_ eventName: String, detail: [String: Any]) {
    guard
      let bridgeVC = contentViewController as? PoutineWebBridgeHosting,
      let webView = bridgeVC.poutineWebView,
      let json = SurfacedSyncFailure.optional("nav.web_event_json", { try JSONSerialization.data(withJSONObject: detail) }),
      let jsonString = String(data: json, encoding: .utf8)
    else { return }
    let js = "window.dispatchEvent(new CustomEvent('\(eventName)', { detail: \(jsonString) }))"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }
}

/// Lets the navigation controller reach the Capacitor web view without
/// depending on Capacitor symbols directly.
@MainActor
protocol PoutineWebBridgeHosting: AnyObject {
  var poutineWebView: WKWebView? { get }
}
