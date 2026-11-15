import Testing
@testable import PoutineMobileCore

// E3: MLXRuntimeBridge kept every model warmed this session in `loadedModels`,
// so switching models could hold several resident at once (report
// reports/tech-stt-local-models.md §5.5: "Keep one resident LLM per process and
// unload on switch"). `SingleModelResidency` is the pure eviction policy the
// bridge consults before loading a model; kept pure so it can be unit-tested
// without a real MLX runtime.
@Test func singleModelResidencyEvictsOtherLoadedModelsBeforeLoadingANewOne() {
  let toEvict = SingleModelResidency.idsToEvict(
    loadedModelIds: ["mlx-community/Qwen2.5-1.5B-Instruct-4bit", "mlx-community/Llama-3.2-1B-Instruct-4bit"],
    beforeLoading: "mlx-community/Qwen3-4B-4bit"
  )
  #expect(Set(toEvict) == Set(["mlx-community/Qwen2.5-1.5B-Instruct-4bit", "mlx-community/Llama-3.2-1B-Instruct-4bit"]))
}

@Test func singleModelResidencyEvictsNothingWhenReloadingTheSameModel() {
  let toEvict = SingleModelResidency.idsToEvict(
    loadedModelIds: ["mlx-community/Qwen3-4B-4bit"],
    beforeLoading: "mlx-community/Qwen3-4B-4bit"
  )
  #expect(toEvict.isEmpty)
}

@Test func singleModelResidencyEvictsNothingWhenNoneAreLoaded() {
  let toEvict = SingleModelResidency.idsToEvict(loadedModelIds: [], beforeLoading: "mlx-community/Qwen3-4B-4bit")
  #expect(toEvict.isEmpty)
}

// E4: MLX keeps freed generation buffers in its own cache, and they count toward
// the app's memory footprint (what jetsam kills on). Measured with the app's
// MLXRuntimeAdapter on a Mac: Qwen3.5-2B peaked at 4.8 GB footprint for 2.0 GB
// of live MLX memory; with a 64 MB cache cap it peaked at 1.9 GB at the same
// speed. The bridge caps the cache before loading any model.
@Test func mlxBufferCacheIsCappedWellBelowAModelsWeights() {
  #expect(MobileMLXMemoryPolicy.bufferCacheLimitBytes > 0)
  #expect(MobileMLXMemoryPolicy.bufferCacheLimitBytes <= 64 * 1024 * 1024)
}
