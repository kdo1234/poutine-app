import Foundation

/// Hybrid "thinking" models (Qwen3, Qwen3.5) can emit a `<think>…</think>`
/// reasoning block before the answer. On the phone chat and task extraction run
/// with a 256–512 token budget, so the bridge turns thinking off in the chat
/// template (`chatTemplateContext`) and strips whatever reasoning still comes
/// back (`stripped`) before the text reaches the UI or the YAML parser.
public enum MobileModelThinkingOutput {
  /// Chat-template context that turns Qwen-style thinking off. Templates that
  /// don't know the flag ignore it.
  public static let chatTemplateContext: [String: any Sendable] = ["enable_thinking": false]

  private static let open = "<think>"
  private static let close = "</think>"

  public static func stripped(_ text: String) -> String {
    var remaining = Substring(text)
    // The template may have opened the block in the prompt: everything before a
    // leading, unmatched "</think>" is reasoning.
    if let closeRange = remaining.range(of: close),
       remaining.range(of: open).map({ $0.lowerBound > closeRange.lowerBound }) ?? true {
      remaining = remaining[closeRange.upperBound...]
    }
    var output = ""
    while let openRange = remaining.range(of: open) {
      output += remaining[..<openRange.lowerBound]
      let afterOpen = remaining[openRange.upperBound...]
      guard let closeRange = afterOpen.range(of: close) else {
        // Unterminated: the budget ran out mid-thought, nothing after it is an answer.
        remaining = ""
        break
      }
      remaining = afterOpen[closeRange.upperBound...]
    }
    output += remaining
    guard output != text else { return text }
    // Drop only the whitespace that separated the removed block from the answer;
    // the answer's own trailing newline matters to YAML.
    return String(output.drop(while: \.isWhitespace))
  }
}
