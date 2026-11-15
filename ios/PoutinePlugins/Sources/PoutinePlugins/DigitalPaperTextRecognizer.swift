import CoreGraphics
import PoutineMobileCore
import PoutineTextRecognition

/// Vision handwriting OCR for the digital page editors (`PaperEditorViewController`
/// and `FreeformPaperEditorViewController`). One request runs off the main actor
/// (the shared recognizer is `@concurrent`) behind the caller's `DigitalPaperRecognitionGate`, so each editor keeps its own
/// in-flight budget (FIFO acquisition); the request itself is the shared
/// `VisionTextRecognizer` (PoutineTextRecognition), the one chat attachments use too.
enum DigitalPaperTextRecognizer {
  /// The gate is released on success and on error.
  static func recognizeText(in cgImage: CGImage, gate: DigitalPaperRecognitionGate) async throws -> String {
    await gate.acquire()
    do {
      let text = try await VisionTextRecognizer.recognizeText(in: cgImage)
      await gate.release()
      return text
    } catch {
      await gate.release()
      throw error
    }
  }
}
