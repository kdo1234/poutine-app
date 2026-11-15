import XCTest
@testable import PoutineMobileCore

/// AI1: the on-device model gets the system text as instructions and the earlier turns as
/// structured history, with the newest user message as the prompt, never one flattened turn.
final class MobileModelChatTurnsTests: XCTestCase {
  func testHistoryDecodesKnownRolesAndDropsTheRest() {
    let history = MobileModelGenerationOptions.history(from: [
      ["role": "user", "content": "first"],
      ["role": "assistant", "content": "reply"],
      ["role": "system", "content": "not a history role"],
      ["role": "user"],
    ])
    XCTAssertEqual(history, [
      MobileModelChatMessage(role: .user, content: "first"),
      MobileModelChatMessage(role: .assistant, content: "reply"),
    ])
  }

  func testTranscriptKeepsEachRoleInOrder() {
    let options = MobileModelGenerationOptions(
      instructions: "Be brief.",
      history: [MobileModelChatMessage(role: .user, content: "hi"), MobileModelChatMessage(role: .assistant, content: "hello")]
    )
    let transcript = options.transcript(prompt: "and now?")
    XCTAssertEqual(transcript.map(\.role), ["system", "user", "assistant", "user"])
    XCTAssertEqual(transcript.map(\.content), ["Be brief.", "hi", "hello", "and now?"])
  }

  func testTranscriptWithoutInstructionsStartsWithTheHistory() {
    let transcript = MobileModelGenerationOptions(instructions: "").transcript(prompt: "q")
    XCTAssertEqual(transcript.map(\.role), ["user"])
  }
}
