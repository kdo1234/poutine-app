// swift-tools-version: 6.3

import PackageDescription

// Speech session logic shared by the iOS PoutineSpeechPlugin and the Mac
// speech helper. `PoutineSpeechCore` is pure and dependency-free (error
// classification, restart backoff, periodic finalization, graceful stop,
// background-recording policy, engine selection, transcript accumulation);
// `PoutineSpeechAnalyzer` wraps Apple's SpeechAnalyzer/SpeechTranscriber
// (iOS 26 / macOS 26). `PoutineFoundationModels` wraps Apple's on-device
// Foundation Models (`SystemLanguageModel`, the `apple-fm` LlmEngine) for the
// iOS PoutineFoundationModels plugin AND the Mac speech helper, which serves
// speech and the on-device LLM from one long-running process (E3).
// `PoutineTextRecognition` is the one Apple Vision text recognizer, used by
// the iOS paper editors and PoutineImage plugin and by the Mac speech
// helper's `recognizePage` command (page images, chat attachments), with the
// `DocumentRectifier` and `PageImageEncoder` of the camera capture work (D4). Kept
// separate from PoutineMobileCore so its tests build without MLX.
// `PoutineSpeechCore` is portable and also builds on Windows and Linux. The other three targets wrap Apple's
// Speech, Foundation Models and Vision frameworks, so only Apple platforms declare them.
var products: [Product] = [
  .library(name: "PoutineSpeechCore", targets: ["PoutineSpeechCore"]),
]
var targets: [Target] = [
  .target(name: "PoutineSpeechCore", dependencies: [
    .product(name: "PoutineFileProtection", package: "PoutineFileProtection"),
    .product(name: "PoutinePermissionWords", package: "PoutinePermissionWords"),
  ]),
  .testTarget(name: "PoutineSpeechCoreTests", dependencies: ["PoutineSpeechCore"]),
]
#if !os(Windows) && !os(Linux)
products += [
  .library(name: "PoutineSpeechAnalyzer", targets: ["PoutineSpeechAnalyzer"]),
  .library(name: "PoutineFoundationModels", targets: ["PoutineFoundationModels"]),
  .library(name: "PoutineTextRecognition", targets: ["PoutineTextRecognition"]),
]
targets += [
  .target(name: "PoutineSpeechAnalyzer", dependencies: ["PoutineSpeechCore"]),
  .target(name: "PoutineFoundationModels"),
  .target(name: "PoutineTextRecognition"),
  .testTarget(name: "PoutineSpeechAnalyzerTests", dependencies: ["PoutineSpeechAnalyzer", "PoutineSpeechCore"]),
  .testTarget(name: "PoutineFoundationModelsTests", dependencies: ["PoutineFoundationModels"]),
  .testTarget(name: "PoutineTextRecognitionTests", dependencies: ["PoutineTextRecognition"]),
]
#endif
let package = Package(
  name: "PoutineSpeechCore",
  platforms: [
    .iOS("26.5"),
    .macOS(.v15),
  ],
  products: products,
  dependencies: [
    .package(path: "../../swift/PoutineFileProtection"),
    .package(path: "../../swift/PoutinePermissionWords"),
  ],
  targets: targets
)
