import Foundation
import Testing
@testable import PoutineMobileCore
import PoutineGitCore

/// SD2 through the web notice owner: a window's open cloud-deletion questions wait for the answer
/// their notice sends, a reloaded web view can list them again, and a closed window answers nothing.
struct CloudDeletionWebQuestionsTests {
  private let question = CloudDeletionQuestion(root: "/vault", provider: "iCloud Drive", paths: ["task/task_a.toml"])

  /// Asks `question` from a task; returns that task and the question as published.
  private func ask(_ questions: CloudDeletionWebQuestions) async -> (Task<Bool?, Never>, CloudDeletionWebQuestions.Open?) {
    let (published, publish) = AsyncStream<CloudDeletionWebQuestions.Open>.makeStream()
    let asking = Task { [question] in await questions.ask(question) { publish.yield($0) } }
    var first: CloudDeletionWebQuestions.Open?
    for await open in published {
      first = open
      break
    }
    return (asking, first)
  }

  @Test(arguments: [true, false])
  func theNoticesAnswerEndsTheQuestionAndAReloadedWebViewSeesItWhileItWaits(save: Bool) async throws {
    let questions = CloudDeletionWebQuestions()
    let (asking, published) = await ask(questions)
    let open = try #require(published)

    #expect(open.question == question)
    #expect(questions.pending.map(\.id) == [open.id])
    #expect(open.payload["keepLabel"] as? String == "Keep in History")
    #expect(open.payload["saveLabel"] as? String == "Save as Deleted")
    #expect(open.payload["paths"] as? [String] == ["task/task_a.toml"])
    #expect(!questions.answer("another-window", save: true))

    #expect(questions.answer(open.id, save: save))
    #expect(await asking.value == save)
    #expect(questions.pending.isEmpty)
    #expect(!questions.answer(open.id, save: save))
  }

  @Test func aDismissedNoticeEndsTheQuestionUnansweredSoTheNextCommitAsksAgain() async throws {
    let questions = CloudDeletionWebQuestions()
    let (asking, published) = await ask(questions)
    let open = try #require(published)

    #expect(!questions.dismiss("another-window"))
    #expect(questions.dismiss(open.id))
    #expect(await asking.value == nil)
    #expect(questions.pending.isEmpty)
    #expect(!questions.dismiss(open.id))

    // The window stays open: the question asked again is published again and can be answered.
    let (again, republished) = await ask(questions)
    let second = try #require(republished)
    #expect(second.id != open.id)
    #expect(questions.answer(second.id, save: false))
    #expect(await again.value == false)
  }

  @Test func aClosedWindowAnswersNothingSoALaterCommitAsksAgain() async throws {
    let questions = CloudDeletionWebQuestions()
    let (asking, published) = await ask(questions)
    _ = try #require(published)

    questions.close()

    #expect(await asking.value == nil)
    #expect(questions.pending.isEmpty)
    let late = await questions.ask(question) { _ in Issue.record("a closed window publishes nothing") }
    #expect(late == nil)
  }
}
