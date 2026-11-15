import Foundation
import os
import PoutineGitCore

/// SD2 through the web view's notice owner (UI-4): the cloud-deletion questions one window
/// (its PoutineGit plugin) has open, each waiting for the answer its notice's buttons send.
/// The notice is the web view's own markup, so VoiceOver and the web tests reach it like
/// every other notice; nothing here presents native UI.
public final class CloudDeletionWebQuestions: Sendable {
  public struct Open: Sendable {
    public let id: String
    public let question: CloudDeletionQuestion
  }

  private struct Pending {
    var open: [(id: String, question: CloudDeletionQuestion, answer: CheckedContinuation<Bool?, Never>)] = []
    var closed = false
  }

  private let pendingQuestions = OSAllocatedUnfairLock(uncheckedState: Pending())

  public init() {}

  /// Hands `question` to `publish` under a fresh id and waits for its answer: true to save the
  /// deletions, false to keep the files in history, nil when the window closes first.
  public func ask(_ question: CloudDeletionQuestion, publish: @Sendable (Open) -> Void) async -> Bool? {
    let id = UUID().uuidString
    return await withCheckedContinuation { (continuation: CheckedContinuation<Bool?, Never>) in
      let accepted = pendingQuestions.withLockUnchecked { pending -> Bool in
        guard !pending.closed else { return false }
        pending.open.append((id, question, continuation))
        return true
      }
      guard accepted else { return continuation.resume(returning: nil) }
      publish(Open(id: id, question: question))
    }
  }

  /// A notice's answer. False when no open question has `id` (answered already, or another window's).
  @discardableResult
  public func answer(_ id: String, save: Bool) -> Bool { end(id, with: save) }

  /// The user closed the notice without answering: the question ends unanswered (nil), so the
  /// native side is no longer asking and the next commit, or another window, asks again.
  /// False when no open question has `id`.
  @discardableResult
  public func dismiss(_ id: String) -> Bool { end(id, with: nil) }

  private func end(_ id: String, with answer: Bool?) -> Bool {
    let ended = pendingQuestions.withLockUnchecked { pending -> CheckedContinuation<Bool?, Never>? in
      guard let index = pending.open.firstIndex(where: { $0.id == id }) else { return nil }
      return pending.open.remove(at: index).answer
    }
    ended?.resume(returning: answer)
    return ended != nil
  }

  /// The open questions, oldest first: a reloaded web view shows them again.
  public var pending: [Open] {
    pendingQuestions.withLockUnchecked { $0.open.map { Open(id: $0.id, question: $0.question) } }
  }

  /// The window is gone: every open question ends unanswered, so a later commit asks again.
  public func close() {
    let ended = pendingQuestions.withLockUnchecked { pending -> [CheckedContinuation<Bool?, Never>] in
      pending.closed = true
      defer { pending.open.removeAll() }
      return pending.open.map(\.answer)
    }
    for answer in ended { answer.resume(returning: nil) }
  }
}

public extension CloudDeletionWebQuestions.Open {
  /// The web view's `CloudDeletionQuestion` (shared/contracts/native/plugins/PoutineGit.json).
  var payload: [String: Any] {
    [
      "id": id,
      "root": question.root,
      "paths": question.paths,
      "message": question.message,
      "detail": question.detail,
      "keepLabel": CloudDeletionQuestion.keepButton,
      "saveLabel": CloudDeletionQuestion.saveButton,
    ]
  }
}
