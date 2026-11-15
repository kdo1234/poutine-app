import CoreGraphics
import Foundation
import Testing
@testable import PoutineMobileCore

// P1: lasso membership skips strokes whose bounds miss the lasso.

private func squarePath(_ x: Double, _ y: Double, _ size: Double) -> [DigitalInkPoint] {
  [
    DigitalInkPoint(x: x, y: y),
    DigitalInkPoint(x: x + size, y: y),
    DigitalInkPoint(x: x + size, y: y + size),
    DigitalInkPoint(x: x, y: y + size),
  ]
}

private func line(_ id: String, fromX x: Double, y: Double, count: Int = 10) -> DigitalInkStroke {
  DigitalInkStroke(strokeId: id, points: (0..<count).map { DigitalInkPoint(x: x + Double($0) * 2, y: y) })
}

private func pointsBounds(_ stroke: DigitalInkStroke) -> CGRect {
  stroke.points.reduce(CGRect.null) { $0.union(CGRect(x: $1.x, y: $1.y, width: 0, height: 0)) }
}

// MARK: - Lasso bbox prefilter

@Test func lassoPrefilterMatchesTheFullScanAndSkipsFarStrokes() {
  var strokes: [DigitalInkStroke] = []
  for row in 0..<20 {
    for column in 0..<20 {
      strokes.append(line("s_\(row)_\(column)", fromX: Double(column) * 50, y: Double(row) * 50))
    }
  }
  let lasso = squarePath(90, 90, 120)
  var pointsRequested = 0
  let fast = digitalPageStrokeIdsInsideBoundingPath(
    boundingPath: lasso,
    strokeIds: strokes.map(\.strokeId),
    bounds: strokes.map(pointsBounds)
  ) { index in
    pointsRequested += 1
    return strokes[index].points
  }
  #expect(fast == digitalPageStrokeIdsInsideBoundingPath(boundingPath: lasso, strokes: strokes))
  #expect(!fast.isEmpty)
  #expect(pointsRequested < 20) // of 400 strokes, only those near the lasso
}
