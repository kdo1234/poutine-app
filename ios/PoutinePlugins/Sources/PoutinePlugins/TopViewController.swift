import UIKit

extension UIViewController {
  /// The view controller on top of `root`: through navigation and tab stacks and whatever it
  /// presents. The one place a plugin finds where to present a native alert.
  static func topmost(from root: UIViewController?) -> UIViewController? {
    if let navigation = root as? UINavigationController { return topmost(from: navigation.visibleViewController) }
    if let tab = root as? UITabBarController { return topmost(from: tab.selectedViewController) }
    if let presented = root?.presentedViewController { return topmost(from: presented) }
    return root
  }
}
