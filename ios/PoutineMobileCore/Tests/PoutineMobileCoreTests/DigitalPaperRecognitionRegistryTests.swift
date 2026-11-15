import CoreGraphics
import Foundation
import Testing
@testable import PoutineMobileCore

// P1: region recognition is cancelled when the editor is dismissed.

// MARK: - Recognition cancelled on dismiss

@MainActor
private final class Flag {
  var value = false
}

@MainActor
@Test func closingTheRegistryCancelsRecognitionAndRefusesNewWork() async {
  let registry = DigitalPaperRecognitionTaskRegistry<String>()
  let observedCancellation = Flag()
  registry.start("r1") {
    try? await Task.sleep(nanoseconds: 5_000_000_000)
    observedCancellation.value = Task.isCancelled
  }
  #expect(registry.activeCount == 1)
  let task = registry.task(for: "r1")
  registry.close()
  await task?.value
  #expect(observedCancellation.value)
  #expect(registry.activeCount == 0)
  let ranAfterClose = Flag()
  #expect(!registry.start("r2") { ranAfterClose.value = true })
  await Task.yield()
  #expect(!ranAfterClose.value)
}

@MainActor
@Test func restartingARegionCancelsItsPreviousRecognition() async {
  let registry = DigitalPaperRecognitionTaskRegistry<String>()
  let firstCancelled = Flag()
  registry.start("r1") {
    try? await Task.sleep(nanoseconds: 5_000_000_000)
    firstCancelled.value = Task.isCancelled
  }
  let first = registry.task(for: "r1")
  let secondRan = Flag()
  registry.start("r1") { secondRan.value = true }
  let second = registry.task(for: "r1")
  await first?.value
  await second?.value
  #expect(firstCancelled.value)
  #expect(secondRan.value)
  #expect(registry.activeCount == 0)
}
