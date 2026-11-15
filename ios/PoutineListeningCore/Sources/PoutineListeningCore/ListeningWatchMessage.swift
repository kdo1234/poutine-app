import Foundation

public enum ListeningWatchMessageError: Error, Equatable, LocalizedError {
  case invalidFormat(String)
  case unknownCommand(String)

  public var errorDescription: String? {
    switch self {
    case .invalidFormat(let format): "Unsupported listening command format: \(format)"
    case .unknownCommand(let command): "Unknown listening command: \(command)"
    }
  }
}

/// A `ListeningCommand` sent from the Watch to the iPhone over the app's one
/// WatchConnectivity session (`WCSession.sendMessage`, property-list values
/// only). The iPhone's WC owner (WatchCapturePhoneBridge) hands any message
/// that is not a capture to the listening player, which checks `isEnvelope`.
public struct ListeningWatchMessage: Equatable, Sendable {
  public static let format = "poutine.listening_command.v1"
  public static let messageKey = "poutineMessage"
  public static let messageValue = "listeningCommand"

  public var id: String
  public var command: ListeningCommand

  public init(id: String = UUID().uuidString.lowercased(), command: ListeningCommand) {
    self.id = id
    self.command = command
  }

  public var payload: [String: Any] {
    [Self.messageKey: Self.messageValue, "format": Self.format, "id": id, "command": command.rawValue]
  }

  public static func isEnvelope(_ payload: [String: Any]) -> Bool {
    payload[messageKey] as? String == messageValue
  }

  public static func decode(_ payload: [String: Any]) throws -> ListeningWatchMessage {
    let format = payload["format"] as? String ?? ""
    guard format == Self.format else { throw ListeningWatchMessageError.invalidFormat(format) }
    let raw = payload["command"] as? String ?? ""
    guard let command = ListeningCommand(rawValue: raw) else { throw ListeningWatchMessageError.unknownCommand(raw) }
    let id = payload["id"] as? String ?? UUID().uuidString.lowercased()
    return ListeningWatchMessage(id: id, command: command)
  }

  /// The iPhone's reply: whether the command was accepted, and the player's state after it.
  public static func reply(accepted: Bool, status: ListeningPlaybackStatus?, awaitingAnswer: Bool, error: String? = nil) -> [String: Any] {
    var reply: [String: Any] = [messageKey: "listeningCommandReply", "accepted": accepted, "awaitingAnswer": awaitingAnswer]
    if let status { reply["status"] = status.rawValue }
    if let error { reply["error"] = error }
    return reply
  }
}
