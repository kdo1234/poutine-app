#if canImport(CoreGraphics)
import CoreGraphics
#else
import Foundation
#endif
import Testing
@testable import PoutineWatchCore

@Test func glyphGrowsWithTheTextSizeUpToTheCircle() {
  #expect(WatchGlyphSize.points(diameter: 100, fraction: 0.4, typeScale: 1) == 40)
  #expect(WatchGlyphSize.points(diameter: 100, fraction: 0.4, typeScale: 1.25) == 50)
  #expect(WatchGlyphSize.points(diameter: 100, fraction: 0.4, typeScale: 3) == 60)
  #expect(WatchGlyphSize.points(diameter: 100, fraction: 0.4, typeScale: 0.8) == 40)
}
