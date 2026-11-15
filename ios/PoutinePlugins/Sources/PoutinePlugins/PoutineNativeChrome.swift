import UIKit

/// Implemented by the root navigation controller so plugins living in a
/// separate Swift package can drive the native navigation bar without
/// importing the App module.
///
/// The active view controller is discovered via `UIViewController.poutineChromeController`.
@objc public protocol PoutineNativeChromeController: AnyObject {
  /// Set a leading title next to the menu button on the active navigation item.
  func poutineSetTitle(_ title: String, systemImageName: String?)
  /// Show a left bar button (the `line.3.horizontal` menu glyph) that notifies
  /// the web layer on tap.
  func poutineSetMenuButton(_ accessibilityLabel: String)
  /// Remove the left menu button.
  func poutineClearMenuButton()
  /// Show a right bar button (ellipsis glyph) that notifies the web layer on tap.
  func poutineSetEllipsisButton()
  /// Show one or more concrete right bar action buttons that notify the web layer on tap.
  func poutineSetActionButtons(_ actions: [[String: Any]])
  /// Apply the current app appearance to native chrome colors.
  func poutineSetAppearance(_ theme: String)
  /// Remove the right ellipsis button.
  func poutineClearEllipsisButton()
}

public extension UIViewController {
  /// Walks up the controller hierarchy to find the native chrome controller
  /// (the root navigation controller on iPhone). Returns nil on iPad / plain
  /// layouts.
  var poutineChromeController: PoutineNativeChromeController? {
    var controller: UIViewController? = self
    while let current = controller {
      if let chrome = current as? PoutineNativeChromeController { return chrome }
      if let chrome = current.navigationController as? PoutineNativeChromeController { return chrome }
      controller = current.parent
    }
    return nil
  }
}
