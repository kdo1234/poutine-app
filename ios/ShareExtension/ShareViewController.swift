import PoutineCapture
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// isolation: a share loads each provider once and does not use it after staging returns.
extension NSItemProvider: @retroactive @unchecked Sendable {}

/// Share → Poutine (Q1). Loads what was shared, lets the user pick a project
/// (optional), and writes ONE capture to the shared outbox. By default a link
/// becomes a source, text a note, and an image or file a source. The phone
/// does not extract text. Save as task is off; turning it on makes text and
/// links a task, and a file stays a source. The app processes it later, so
/// this works when Poutine isn't running.
final class ShareViewController: UIViewController {
  private let model = ShareCaptureModel()

  override func viewDidLoad() {
    super.viewDidLoad()
    model.onFinish = { [weak self] saved in
      if saved {
        self?.extensionContext?.completeRequest(returningItems: nil)
      } else {
        self?.extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
      }
    }
    let host = UIHostingController(rootView: ShareCaptureView(model: model))
    addChild(host)
    host.view.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(host.view)
    NSLayoutConstraint.activate([
      host.view.topAnchor.constraint(equalTo: view.topAnchor),
      host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
    ])
    host.didMove(toParent: self)
    let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
    Task { await model.load(items) }
  }
}

@MainActor
final class ShareCaptureModel: ObservableObject {
  @Published var payloads: [SharedPayload] = []
  @Published var loading = true
  @Published var projectId = ""
  @Published var saveAsTask = false
  @Published var error: String?
  let projects: [CaptureProjectOption]
  var onFinish: ((Bool) -> Void)?
  private let outbox = CaptureOutbox.shared(appGroupId: QuickCaptureRules.appGroupId)
  /// This share's copies of the provider files: removed once saved (the outbox copied them) or
  /// cancelled.
  private let staging = ShareStaging()
  /// Set when a provider file could not be copied. Distinct from a later save error.
  private var copyFailed = false

  init() {
    // The projects of the vault the share is saved to (the app writes them per vault from the
    // device index), never another vault's.
    let settings = CaptureSettingsStore.shared(appGroupId: QuickCaptureRules.appGroupId)
    projects = settings.context.projects(forVault: settings.resolvedVaultRoot)
  }

  var summary: String {
    ShareCopyFailure.summary(payloads: payloads, loading: loading, copyFailed: copyFailed)
  }

  var preview: String {
    payloads.compactMap { payload -> String? in
      switch payload {
      case .text(let text): text
      case .url(let url): url.isFileURL ? url.lastPathComponent : url.absoluteString
      case .image(_, let name): name
      case .file(let url): url.lastPathComponent
      }
    }.joined(separator: "\n")
  }

  func load(_ items: [NSExtensionItem]) async {
    // Copies an earlier share left behind (the system ended it before it cleaned up).
    ShareStaging.removeLeftovers()
    var loaded: [SharedPayload] = []
    var copyError: String?
    for item in items {
      if let text = item.attributedContentText?.string, !text.isEmpty { loaded.append(.text(text)) }
      for provider in item.attachments ?? [] {
        let (payload, failure) = await payload(from: provider)
        if let payload { loaded.append(payload) }
        if copyError == nil { copyError = failure }
      }
    }
    payloads = loaded
    if let copyError {
      error = copyError
      copyFailed = true
    }
    loading = false
  }

  func save() {
    do {
      let capture = try ShareCaptureMapper.capture(from: payloads, projectId: projectId.isEmpty ? nil : projectId, asTask: saveAsTask)
      try outbox.add(capture.item, attachments: capture.attachments)
      // The outbox holds its own copies now.
      staging.discard()
      CaptureSignals.postOutboxChanged()
      onFinish?(true)
    } catch {
      self.error = CaptureOutboxError.userMessage(for: error)
    }
  }

  func cancel() {
    staging.discard()
    onFinish?(false)
  }

  private func payload(from provider: NSItemProvider) async -> (SharedPayload?, String?) {
    if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier), !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
      if let url = await SurfacedMobileFailure.flattened("share.load_url", { try await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL }) {
        return (.url(url), nil)
      }
    }
    // An image as a file (never its bytes in memory: the extension's memory budget is small).
    var copyError: String?
    if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
      let accepted = ShareCopyFailure.accept(await stageFile(provider, type: .image), into: [], as: { .image($0, name: provider.suggestedName ?? "Image") })
      if let image = accepted.payloads.first { return (image, nil) }
      copyError = accepted.error
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
      if let text = await SurfacedMobileFailure.flattened("share.load_text", { try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String }) {
        return (.text(text), copyError)
      }
    }
    let type = provider.registeredContentTypes.first(where: { $0.conforms(to: .data) || $0.conforms(to: .content) }) ?? .data
    let accepted = ShareCopyFailure.accept(await stageFile(provider, type: type), into: [], as: { .file($0) })
    if let file = accepted.payloads.first { return (file, nil) }
    return (nil, copyError ?? accepted.error)
  }

  /// The provider's file, copied into this share's staging folder (ShareStaging, shared with the
  /// Mac extension). A nil URL, a provider error, or a thrown copy stays on `error` instead of disappearing.
  private func stageFile(_ provider: NSItemProvider, type: UTType) async -> ShareStageOutcome {
    await staging.stageFile(provider, type: type, errorText: ShareCopyFailure.errorText)
  }
}

struct ShareCaptureView: View {
  @ObservedObject var model: ShareCaptureModel

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Toggle("Save as task", isOn: $model.saveAsTask)
            .accessibilityIdentifier("share-capture-as-task")
        }
        Section(model.summary) {
          Text(model.preview.isEmpty ? " " : model.preview)
            .lineLimit(6)
            .foregroundStyle(.secondary)
            .accessibilityIdentifier("share-capture-preview")
        }
        if !model.projects.isEmpty {
          Section {
            Picker("Project", selection: $model.projectId) {
              Text("Inbox").tag("")
              ForEach(model.projects, id: \.id) { project in
                Text(project.name).tag(project.id)
              }
            }
          }
        }
        if let error = model.error {
          Section { Text(error).foregroundStyle(.red) }
        }
      }
      .navigationTitle("Save to Poutine")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { model.cancel() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") { model.save() }
            .disabled(model.loading || model.payloads.isEmpty)
            .accessibilityIdentifier("share-capture-save")
        }
      }
    }
  }
}
