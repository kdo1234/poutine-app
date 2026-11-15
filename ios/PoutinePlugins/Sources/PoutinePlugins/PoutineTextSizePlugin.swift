import Capacitor
import UIKit

/// Dynamic Type for the web content (SM6). The web layer has no `-apple-system-body` text
/// style; it reads the user's content-size category as a scale of the default body size and
/// keeps Poutine's own Text Size setting as an offset on top (src/app/appState.ts).
///
/// JS name: "PoutineTextSize". `textScaleChanged` fires whenever the category changes.
// isolation: the observer is written in load and removed in deinit; the callback only notifies.
@objc(PoutineTextSizePlugin)
public class PoutineTextSizePlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
  @objc public let identifier = "PoutineTextSizePlugin"
  @objc public let jsName = "PoutineTextSize"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "getTextScale", returnType: CAPPluginReturnPromise)
  ]

  private var observer: NSObjectProtocol?

  override public func load() {
    super.load()
    observer = NotificationCenter.default.addObserver(
      forName: UIContentSizeCategory.didChangeNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor in
        self?.notifyListeners("textScaleChanged", data: Self.payload())
      }
    }
  }

  deinit {
    if let observer {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  @objc func getTextScale(_ call: CAPPluginCall) {
    Task { @MainActor in
      call.resolve(Self.payload())
    }
  }

  @MainActor
  static func payload() -> [String: Any] {
    let category = UIApplication.shared.preferredContentSizeCategory
    return ["category": category.rawValue, "scale": PoutineTextScale.scale(for: category)]
  }
}

/// UIKit's body text size for each content-size category, over the default (`.large`, 17 pt).
public enum PoutineTextScale {
  static let bodyPoints: [UIContentSizeCategory: Double] = [
    .extraSmall: 14,
    .small: 15,
    .medium: 16,
    .large: 17,
    .extraLarge: 19,
    .extraExtraLarge: 21,
    .extraExtraExtraLarge: 23,
    .accessibilityMedium: 28,
    .accessibilityLarge: 33,
    .accessibilityExtraLarge: 40,
    .accessibilityExtraExtraLarge: 47,
    .accessibilityExtraExtraExtraLarge: 53,
  ]

  public static func scale(for category: UIContentSizeCategory) -> Double {
    (bodyPoints[category] ?? 17) / 17
  }
}
