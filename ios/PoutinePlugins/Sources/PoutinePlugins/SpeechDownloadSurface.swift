import Foundation
import PoutineSpeechCore
#if canImport(UIKit)
import UIKit
#endif

/// iPhone and iPad name themselves. The Mac plugin target does not.
func speechDownloadSurface() -> SpeechSystemDownloadSurface {
  #if canImport(UIKit)
  return UIDevice.current.userInterfaceIdiom == .pad ? .pad : .phone
  #else
  return .mac
  #endif
}
