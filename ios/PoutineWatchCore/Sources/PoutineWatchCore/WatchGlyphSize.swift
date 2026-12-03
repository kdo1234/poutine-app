#if canImport(CoreGraphics)
import CoreGraphics
#else
import Foundation
#endif

/// The size of the glyph inside a round Watch button. The circle is sized from the screen, so the
/// glyph follows the reader's text size (`typeScale`, a `@ScaledMetric` of 1) only as far as it
/// still fits inside the circle: at most `maxScale` times its base fraction of the diameter.
public enum WatchGlyphSize {
  public static let maxScale: CGFloat = 1.5

  public static func points(diameter: CGFloat, fraction: CGFloat, typeScale: CGFloat) -> CGFloat {
    diameter * fraction * min(max(typeScale, 1), maxScale)
  }
}
