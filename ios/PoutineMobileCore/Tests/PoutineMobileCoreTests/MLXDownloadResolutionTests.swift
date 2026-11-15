import Testing
@testable import PoutineMobileCore

@Test func cancelOfAFirstDownloadPublishesNotInstalledAndDropsThePartialCache() {
  let partial = MLXDownloadResolution.resolve(.cancelled, completeInstallRemains: false)
  #expect(partial.markInstalled == false)
  #expect(partial.state == "notInstalled")
  #expect(partial.deletePartialCache == true)

  let kept = MLXDownloadResolution.resolve(.cancelled, completeInstallRemains: true)
  #expect(kept.markInstalled == false)
  #expect(kept.state == "installed")
  #expect(kept.deletePartialCache == false)

  let late = MLXDownloadResolution.lateSuccessAfterCancel()
  #expect(late.markInstalled == false)
  #expect(late.state == nil)
  #expect(late.deletePartialCache == false)
}

@Test func failedDownloadKeepsACompleteInstallAndDropsAPartialOne() {
  let kept = MLXDownloadResolution.resolve(.failed("network"), completeInstallRemains: true)
  #expect(kept.state == "installed")
  #expect(kept.markInstalled == false)
  #expect(kept.deletePartialCache == false)
  #expect(kept.errorMessage == "network")

  let missing = MLXDownloadResolution.resolve(.failed("network"), completeInstallRemains: false)
  #expect(missing.state == "notInstalled")
  #expect(missing.markInstalled == false)
  #expect(missing.deletePartialCache == true)
  #expect(missing.errorMessage == "network")
}
