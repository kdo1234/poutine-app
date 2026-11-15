import CoreGraphics
import Foundation

/// The iOS root navigation chrome the app target applies (TEST-1). The app
/// target has no windowless test, so the contract lives here and the controller
/// reads it.
public enum NativeLeadingChrome {
  public static let menuButtonSide: CGFloat = 44
  public static let contentInsetTop: CGFloat = 9
  public static let contentInsetLeading: CGFloat = 4
  public static let contentInsetBottom: CGFloat = 9
  public static let contentInsetTrailing: CGFloat = 9
  /// The title is the leading stack, never a centered `titleView`.
  public static let clearsCenteredTitleView = true
  public static let titleAlignsLeading = true
  public static let titleTruncatesTail = true
  /// JS order is the bar order: the first action stays beside the title, the last at the far edge.
  public static let preservesActionButtonOrder = true
  public static let tabsStackImageName = "poutine.tabs.stack"
}
