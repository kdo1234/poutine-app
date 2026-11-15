import Testing

// withDeadline (TestWaiting.swift): the work's answer, or nil when none comes in time.
struct WithDeadlineTests {
  @Test func answersWithTheWorksValueLongBeforeTheDeadline() async {
    #expect(await withDeadline(seconds: 600) { 7 } == 7)
  }

  @Test func answersNilWhenTheWorkNeverAnswers() async {
    let answer: Int? = await withDeadline(seconds: 0.2) {
      await withCheckedContinuation { (_: CheckedContinuation<Int, Never>) in }
    }
    #expect(answer == nil)
  }
}
