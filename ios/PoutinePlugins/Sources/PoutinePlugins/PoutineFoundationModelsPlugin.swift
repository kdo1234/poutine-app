import Foundation
import Capacitor
import PoutineFoundationModels
import PoutineMobileCore

private typealias ErrorCode = NativePluginContracts.PoutineFoundationModels.ErrorCode

/// Capacitor bridge for Apple's on-device Foundation Models engine
/// (FoundationModelsEngine.swift in PoutineSpeechCore's PoutineFoundationModels
/// target, shared with the Mac speech helper). JS name:
/// "PoutineFoundationModels". A thin bridge on purpose: capability mapping
/// (native reason -> EngineAvailabilityState) lives on the TS side
/// (src/services/engines/appleFoundationModelsLlmEngine.ts) so it stays
/// testable with a fake bridge, without real Apple Intelligence hardware.
@objc(PoutineFoundationModelsPlugin)
public class PoutineFoundationModelsPlugin: CAPPlugin, CAPBridgedPlugin {
  @objc public let identifier = "PoutineFoundationModelsPlugin"
  @objc public let jsName = "PoutineFoundationModels"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "availability", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "respond", returnType: CAPPluginReturnPromise),
  ]

  private let engine: any FoundationModelsEngine = FoundationModelsEngineFactory.make()

  @objc func availability(_ call: CAPPluginCall) {
    switch engine.availability() {
    case .available:
      call.resolve(["available": true])
    case .unavailable(let reason):
      call.resolve(["available": false, "reason": reason.wireKey])
    }
  }

  @objc func respond(_ call: CAPPluginCall) {
    guard let prompt = call.getString("prompt") else { return call.reject("prompt is required", code: ErrorCode.invalidRequest) }
    let engine = engine
    Task {
      do {
        let text = try await engine.respond(prompt: prompt)
        call.resolve(["text": text])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }
}
