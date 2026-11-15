import Foundation

public enum MobileSpeechToTextBackend: String, Codable, CaseIterable, Identifiable, Sendable {
  case appleSpeech
  case mlxWhisper

  public var id: String { rawValue }

  public var label: String {
    switch self {
    case .appleSpeech: "Apple Speech"
    case .mlxWhisper: "MLX Whisper"
    }
  }
}

public struct MobileSpeechRecognitionSettings: Codable, Equatable, Sendable {
  public var backend: MobileSpeechToTextBackend
  public var appleSpeechOnDeviceOnly: Bool

  public init(
    backend: MobileSpeechToTextBackend = .appleSpeech,
    appleSpeechOnDeviceOnly: Bool = false
  ) {
    self.backend = backend
    self.appleSpeechOnDeviceOnly = appleSpeechOnDeviceOnly
  }

  public var requiresOnDeviceRecognition: Bool {
    backend == .appleSpeech && appleSpeechOnDeviceOnly
  }
}

public struct MobilePromptSettings: Codable, Equatable, Sendable {
  public var vaultSystemPrompt: String
  public var taskExtractorPrompt: String
  public var transcriptPrompt: String

  public init(
    vaultSystemPrompt: String = "",
    taskExtractorPrompt: String = "",
    transcriptPrompt: String = ""
  ) {
    self.vaultSystemPrompt = vaultSystemPrompt
    self.taskExtractorPrompt = taskExtractorPrompt
    self.transcriptPrompt = transcriptPrompt
  }
}
