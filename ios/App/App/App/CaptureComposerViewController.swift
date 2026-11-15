import PoutineCapture
import UIKit

/// Native typed capture (Q1) opened by the "Type a Capture" intent, control
/// and widget. Native so it is ready with the keyboard up well inside the 1 s
/// budget even on a cold launch, before the web layer has booted; Save
/// writes to the outbox (durable ≤ 300 ms) and closes.
final class CaptureComposerViewController: UIViewController, UITextViewDelegate {
  typealias Save = (String, CaptureTarget) throws -> Void

  private let textView = UITextView()
  private let kindControl = UISegmentedControl(items: ["Task", "Note"])
  private let hintLabel = UILabel()
  private let onSave: Save
  private var saveButton: UIBarButtonItem?

  init(target: CaptureTarget, onSave: @escaping Save) {
    self.onSave = onSave
    super.init(nibName: nil, bundle: nil)
    kindControl.selectedSegmentIndex = target == .note ? 1 : 0
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Quick capture"
    view.backgroundColor = .systemBackground
    view.accessibilityIdentifier = "quick-capture-composer"
    navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
    let save = UIBarButtonItem(title: "Save", primaryAction: UIAction { [weak self] _ in self?.save() })
    save.style = .prominent
    save.isEnabled = false
    save.accessibilityIdentifier = "quick-capture-composer-save"
    navigationItem.rightBarButtonItem = save
    saveButton = save

    kindControl.accessibilityIdentifier = "quick-capture-composer-kind"
    textView.font = .preferredFont(forTextStyle: .body)
    textView.adjustsFontForContentSizeCategory = true
    textView.delegate = self
    textView.accessibilityIdentifier = "quick-capture-composer-text"
    textView.accessibilityLabel = "Capture"
    textView.keyboardDismissMode = .interactive
    hintLabel.text = "The first sentence becomes the title."
    hintLabel.font = .preferredFont(forTextStyle: .footnote)
    // Follow the reader's text size live, and wrap instead of clipping at the larger sizes.
    hintLabel.adjustsFontForContentSizeCategory = true
    hintLabel.numberOfLines = 0
    hintLabel.textColor = .secondaryLabel

    let stack = UIStackView(arrangedSubviews: [kindControl, hintLabel, textView])
    stack.axis = .vertical
    stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
      stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
      stack.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -12),
    ])
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    focus()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if !textView.isFirstResponder { focus() }
  }

  func focus() {
    textView.becomeFirstResponder()
  }

  func textViewDidChange(_ textView: UITextView) {
    saveButton?.isEnabled = !textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private func save() {
    let target: CaptureTarget = kindControl.selectedSegmentIndex == 1 ? .note : .task
    do {
      try onSave(textView.text, target)
      dismiss(animated: true)
    } catch {
      let alert = UIAlertController(title: "Not saved", message: CaptureOutboxError.userMessage(for: error), preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "OK", style: .default))
      present(alert, animated: true)
    }
  }
}
