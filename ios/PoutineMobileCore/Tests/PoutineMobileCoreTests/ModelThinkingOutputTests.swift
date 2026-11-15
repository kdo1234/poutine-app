import Testing
@testable import PoutineMobileCore

// E4: Qwen3.5 (and Qwen3) are hybrid thinking models. Chat and task extraction
// on the phone run with a 256–512 token budget, so a reasoning preamble either
// leaks "<think>…</think>" into the chat bubble or eats the whole budget before
// the YAML answer. The bridge turns thinking off in the chat template and strips
// whatever reasoning still comes back.
@Test func thinkingOutputRemovesAClosedThinkBlock() {
  let raw = "<think>\nThe user wants tasks. Alex owns the budget.\n</think>\n\n- title: Send budget\n  assignees: []\n"
  #expect(MobileModelThinkingOutput.stripped(raw) == "- title: Send budget\n  assignees: []\n")
}

@Test func thinkingOutputRemovesAnEmptyThinkBlockFromNonThinkingTemplates() {
  #expect(MobileModelThinkingOutput.stripped("<think>\n\n</think>\n\nHello there.") == "Hello there.")
}

@Test func thinkingOutputDropsReasoningWhenTheTemplateOpenedTheBlock() {
  // Some templates put "<think>" in the prompt, so the output starts mid-thought.
  #expect(MobileModelThinkingOutput.stripped("Let me think about it.\n</think>\nFinal answer.") == "Final answer.")
}

@Test func thinkingOutputTreatsAnUnterminatedBlockAsNoAnswer() {
  // Budget ran out while still thinking: there is no answer to show.
  #expect(MobileModelThinkingOutput.stripped("Sure.<think>\nStill reasoning about the") == "Sure.")
}

@Test func thinkingOutputLeavesPlainAnswersAlone() {
  let plain = "```yaml\n- title: Fix login outage\n```"
  #expect(MobileModelThinkingOutput.stripped(plain) == plain)
}

@Test func thinkingOffTemplateContextDisablesQwenThinking() {
  #expect(MobileModelThinkingOutput.chatTemplateContext["enable_thinking"] as? Bool == false)
}
