import PencilKit
import Foundation
import UIKit
@preconcurrency import PoutineMobileCore
import PoutineCapture
import PoutineSyncCore

private enum PaperPalette {
  static let mainPaper = UIColor.poutinePaperColor(0xFFFDF8)
  static let alternatePaper = UIColor.poutinePaperColor(0xF6F2EA)
  static let surround = UIColor.poutinePaperColor(0xECE7DE)
  static let activeWash = UIColor.poutinePaperColor(0xF3FAF8)

  static let primaryGrid = UIColor.poutinePaperColor(0xD8D0C4)
  static let secondaryGrid = UIColor.poutinePaperColor(0xE8E1D6)
  static let headerGrid = primaryGrid
  static let activeLine = UIColor.poutinePaperColor(0x168C86)
  static let errorLine = UIColor.poutinePaperColor(0xB8463A)

  static let inkText = UIColor.poutinePaperColor(0x24211D)
  static let secondaryText = UIColor.poutinePaperColor(0x6F675E)
  static let mutedText = UIColor.poutinePaperColor(0x9A9084)
  static let disabledText = UIColor.poutinePaperColor(0xB8AEA2)
  static let ocrText = UIColor.poutinePaperColor(0x2B2722)
  static let modelText = UIColor.poutinePaperColor(0x3D625F)

  static let taskAccent = UIColor.poutinePaperColor(0x168C86)
  static let taskSoftFill = UIColor.poutinePaperColor(0xE7F5F3)
  static let taskStripe = UIColor.poutinePaperColor(0x7BC7C0)
  static let noteAccent = UIColor.poutinePaperColor(0x9A6A1F)
  static let noteSoftFill = UIColor.poutinePaperColor(0xF7EEDC)
  static let noteStripe = UIColor.poutinePaperColor(0xD8B36A)

  static let primaryPressed = UIColor.poutinePaperColor(0x0F6F6A)
  static let primaryDisabledBackground = UIColor.poutinePaperColor(0xD8D0C4)
  static let primaryDisabledText = UIColor.poutinePaperColor(0x8E8579)
  static let secondaryButtonBorder = UIColor.poutinePaperColor(0xCFC6B8)
  static let destructiveText = UIColor.poutinePaperColor(0x5F5850)
  static let urgentAccent = UIColor.poutinePaperColor(0xB8463A)
  static let destructiveHoverBackground = UIColor.poutinePaperColor(0xEFE8DE)

  static let htrBadgeBackground = UIColor.poutinePaperColor(0xE8F1FA)
  static let htrBadgeText = UIColor.poutinePaperColor(0x2E5D86)
  static let normBadgeBackground = UIColor.poutinePaperColor(0xE7F5F3)
  static let normBadgeText = UIColor.poutinePaperColor(0x176F6A)
  static let errorBadgeBackground = UIColor.poutinePaperColor(0xF9E4DF)
  static let errorBadgeText = UIColor.poutinePaperColor(0x9B3329)

  static let segmentedBackground = UIColor.poutinePaperColor(0xEEE7DC)
  static let segmentedBorder = UIColor.poutinePaperColor(0xD3CABD)
}

private extension UIColor {
  static func poutinePaperColor(_ hex: UInt32, alpha: CGFloat = 1) -> UIColor {
    UIColor(
      red: CGFloat((hex >> 16) & 0xFF) / 255,
      green: CGFloat((hex >> 8) & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255,
      alpha: alpha
    )
  }
}

// MARK: - Delegate

protocol PaperEditorDelegate: AnyObject, Sendable {
  func paperEditorDidSave(paperId: String, updatedAt: Date, inkDocument: DigitalPaperInkDocument, sizeWarning: DigitalPaperSizeWarning?, relatedTaskIds: [String], relatedNoteIds: [String])
  func paperEditorDidUpdateRecognition(paperId: String, rowId: String?, cellKey: String, status: HandwritingRecognitionStatus, phase: HandwritingRecognitionPhase?, text: String, errorMessage: String?)
  func paperEditorDidRequestCreate(paperId: String, rowId: String, rowType: DigitalPaperRowType, objectId: String?, fields: [String: String])
  func paperEditorDidCreatePerson(paperId: String, rowId: String, personId: String, firstName: String, lastName: String)
  func paperEditorDidClose(paperId: String)
}

enum PaperEditorMode: Sendable {
  case edit
  case view
}

private struct PaperRowCreateOptions: Equatable {
  var titleBodySource: DigitalPaperTitleBodySource
  var forceSingleLineTitleBody: Bool
}

// MARK: - Page Editor View Controller

@MainActor
final class PaperEditorViewController: UIViewController {
  private var page: DigitalPaperPage {
    // Any row/column edit invalidates the prefix-sum table geometry; it is
    // rebuilt lazily (O(rows + columns)) on the next stroke → cell lookup.
    didSet { tableGeometryCache = nil }
  }
  private var tableGeometryCache: DigitalPaperTableGeometry?
  private let displayTitle: String?
  private let fileStore: DigitalPaperFileStore
  private let mode: PaperEditorMode
  /// Person id of the current vault user — non-empty when configured in
  /// vault settings. Used to resolve "me"/"i" written into an assignee
  /// cell to a real person id (mirrors `currentUserAliasPersonId` in JS).
  private let currentUserId: String
  /// The model the app has selected, for the title and body cleanup (AI8); nil when it is not an on-device one.
  private let selectedModelId: String?
  private weak var paperDelegate: (any PaperEditorDelegate)?
  /// The page's people, through the process's device index owner — never the vault's person
  /// files (READ-1, KIND-3): labels by id, assignee text resolved once when it is written.
  private lazy var people = Self.peopleDirectory(fileStore: fileStore, currentUserId: currentUserId) { [weak self] in
    self?.peopleDidChange()
  }

  /// The editor's people directory over the process's device index owner (the simulator probe
  /// builds the same one: DeviceIndexSimulatorProbe's `people` phase).
  static func peopleDirectory(fileStore: DigitalPaperFileStore, currentUserId: String, onChange: @escaping @MainActor () -> Void) -> DigitalPaperPersonDirectory {
    DigitalPaperPersonDirectory(reads: PoutineDeviceIndex.owner, root: fileStore.repoPath.path, currentUserId: currentUserId, onChange: onChange)
  }

  var paperId: String { page.id }

  private var canvasView: PKCanvasView!
  private var headerCanvasView: PKCanvasView!
  private var toolPicker: PKToolPicker!
  private var headerView: PaperEditorHeaderView!
  private var columnHeaderView: PaperColumnHeaderView!
  private var tableGridView: PaperTableGridView!
  private var controlLayerView: UIView!
  private var statusLabel: UILabel!
  private var saveAllBarItem: UIBarButtonItem?
  private var powerDimBarItem: UIBarButtonItem?
  private var powerDimSettingsObserver: NSObjectProtocol?
  private var powerDimDrawingSuppressionToken: String?
  private var rowTypeControls: [String: PaperRowTypeSegmentedControl] = [:]
  private var createButtons: [String: UIButton] = [:]
  private var clearButtons: [String: UIButton] = [:]
  private var clearCellButtons: [String: UIButton] = [:]
  private var rerunCellButtons: [String: UIButton] = [:]
  private var createAssigneeButtons: [String: UIButton] = [:]
  private var titleOcrSourceButtons: [String: UIButton] = [:]
  private var titleModelSourceButtons: [String: UIButton] = [:]
  private var noteOneLineButtons: [String: UIButton] = [:]
  private var titleBodyTextViews: [String: PaperTitleBodyTextView] = [:]
  private var assigneeChooserButtons: [String: UIButton] = [:]
  private var dueDatePickers: [String: PaperDueDatePicker] = [:]
  private var dueDatePlaceholderButtons: [String: PaperRowButton] = [:]
  private var urgentCheckboxButtons: [String: PaperRowButton] = [:]
  private var createErrorLabels: [String: UILabel] = [:]
  private var textEditButtons: [String: UIButton] = [:]
  private var textEditTargets: [String: PaperTextEditTarget] = [:]
  private var activeTextEditTarget: PaperTextEditTarget?
  private var activeTextEditView: UITextView?
  private var activeTextEditCloseButton: UIButton?
  private var assigneeChooserCloseButtons: [String: PaperRowButton] = [:]
  private var pendingCreateRowIds = Set<String>()
  private var createQueue: [String] = []
  private var queuedCreateRowIds = Set<String>()
  private var failedCreateRowIds = Set<String>()
  private var rowCreateErrors: [String: String] = [:]
  private var titleBodySourceByRowId: [String: DigitalPaperTitleBodySource] = [:]
  private var oneLineNoteRowIds = Set<String>()
  private var savedCreateOptionsByRowId: [String: PaperRowCreateOptions] = [:]
  private var autosaveTimer: Timer?
  private var recognitionTasks: [PaperRecognitionTarget: Task<Void, Never>] = [:]
  private var recognitionTaskVersions: [PaperRecognitionTarget: Date] = [:]
  private var dirtyRecognitionTargets = Set<PaperRecognitionTarget>()
  private var dirtyRecognitionTextStrokeFingerprints: [PaperRecognitionTarget: Set<String>] = [:]
  private var recognitionTargetVersions: [PaperRecognitionTarget: Date] = [:]
  private var manualRecognitionEditVersions: [String: UUID] = [:]
  private var knownStrokeFingerprints = Set<String>()

  /// Persistent per-cell index of text-stroke fingerprints, maintained
  /// incrementally as the user draws so the hot delegate path
  /// (`canvasViewDrawingDidChange` → `collectDirtyRecognitionTargets`) no
  /// longer iterates every stroke on the page to figure out which cell each
  /// belongs to. Without this, drawing a single stroke triggered O(N_strokes
  /// · R_rows · C_columns) geometric work on every PencilKit event, growing
  /// linearly with how full the page is. Lookups via the index are O(1).
  /// Rebuilt on layout-affecting changes (row resize, column resize, etc.).
  private var strokeTargetByFingerprint: [String: PaperRecognitionTarget] = [:]
  private var strokeCache = DigitalPaperStrokeCache()
  private var strokeFingerprintsByTarget: [PaperRecognitionTarget: Set<String>] = [:]
  private var headerStrokeTargetByFingerprint: [String: PaperRecognitionTarget] = [:]
  private var headerStrokeFingerprintsByTarget: [PaperRecognitionTarget: Set<String>] = [:]
  private var activeResizeTarget: ResizeTarget?
  private let rowResizePolicy = DigitalPaperRowResizePolicy()
  private let modelRunner = MLXRuntimeAdapter()

  /// Bounded concurrency for Vision OCR: when several cells are dirty at
  /// once their requests run off the main actor with at most 2 in flight,
  /// instead of serially blocking the main thread per cell.
  private static let visionRecognitionGate = DigitalPaperRecognitionGate(limit: 2)
  /// The on-device MLX model handles one prompt at a time — serialize
  /// normalization calls FIFO so concurrently recognized cells don't contend.
  private static let normalizationGate = DigitalPaperRecognitionGate(limit: 1)
  private var isApplyingVectorEraseNormalization = false
  private var isFilteringNonDrawableStrokes = false
  private var rowResizeDrawingFingerprints: Set<String>?

  private var drawing: PKDrawing = PKDrawing()
  private var headerDrawing: PKDrawing = PKDrawing()
  /// What this editor loaded or last saved of its page's files (STORE-4): a save over a file
  /// that changed since (a sync, another window) writes nothing and merges the disk first.
  private var inkBase = DigitalPaperInkFileBase(hashes: [:])
  private var baseDrawing = PKDrawing()
  private var baseHeaderDrawing = PKDrawing()
  private var baseRows: [DigitalPaperRow] = []
  private var baseHeaderCells: [DigitalPaperCellKey: HandwritingCell] = [:]
  private var isApplyingDiskInk = false
  private var externalWrites: DigitalPaperExternalInkWrites?
  /// Holds the page for this window while it edits it (one window edits a page at a time).
  var editorSession: DigitalPaperEditorSessionClaim?
  private var isSaving = false
  private var pendingSaveFinal = false
  private var pendingSaveScheduleHTR = false
  private var contentHeight: CGFloat = 4096
  private let headerHeight: CGFloat = 38
  private let columnHeaderHeight: CGFloat = 34
  private let minimumRowHeight: Double = 144
  private let defaultNewRowHeight: Double = 187
  private var bottomPlaceholderRowHeight: Double = 187
  private let taskFieldControlBottomMargin = CGFloat(3)
  private let urgentCheckboxOpticalBottomOffset = CGFloat(6)
  private let resizeHitTolerance: CGFloat = 28
  private var activeInkCanvasIds = Set<ObjectIdentifier>()
  nonisolated private static let headerTargetRowId = "__header"

  private enum ResizeTarget {
    case row(index: Int)
    case bottomPlaceholder(renderedBorderIndex: Int)

    var rowBorderIndex: Int? {
      if case .row(let index) = self { return index }
      if case .bottomPlaceholder(let index) = self { return index }
      return nil
    }
  }

  private enum PaperTextLayer: String {
    case ocr
    case normalized
  }

  private struct PaperTextEditTarget: Equatable {
    var rowId: String
    var cellKey: DigitalPaperCellKey
    var columnKey: PaperColumnKey
    var layer: PaperTextLayer
    var originalText: String
  }

  private struct PaperRecognitionTarget: Hashable {
    var rowId: String
    var cellKey: DigitalPaperCellKey

    var isHeader: Bool { rowId == PaperEditorViewController.headerTargetRowId }
  }

  private struct RowResizeStrokeInfo {
    var fingerprint: String
    var cellKey: DigitalPaperCellKey
    var bounds: CGRect
    var overflow: CGFloat
  }

  static let autosaveInterval: TimeInterval = DigitalPaperPage.autosaveIntervalSeconds

  init(page: DigitalPaperPage, displayTitle: String? = nil, fileStore: DigitalPaperFileStore, mode: PaperEditorMode, currentUserId: String = "", selectedModelId: String? = nil, delegate: (any PaperEditorDelegate)?) {
    self.page = page
    self.displayTitle = displayTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
    self.fileStore = fileStore
    self.mode = mode
    self.currentUserId = currentUserId.trimmingCharacters(in: .whitespacesAndNewlines)
    self.selectedModelId = selectedModelId
    self.paperDelegate = delegate
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .fullScreen
  }

  @available(*, unavailable, message: "Use init(paperId:date:displayTitle:fileStore:mode:currentUserId:delegate:)")
  required init?(coder: NSCoder) { fatalError("not supported") }

  override func viewDidLoad() {
    super.viewDidLoad()
    overrideUserInterfaceStyle = .light
    navigationController?.overrideUserInterfaceStyle = .light
    view.backgroundColor = PaperPalette.surround
    initializeSavedObjectFieldBaselines()
    setupStatusLabel()
    setupNavigationBar()
    setupCanvasView()
    loadExistingDrawing()
    NotificationCenter.default.addObserver(self, selector: #selector(checkpointForLifecycle), name: UIApplication.willResignActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(checkpointForLifecycle), name: UIApplication.didEnterBackgroundNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(checkpointForLifecycle), name: UIApplication.willTerminateNotification, object: nil)
  }

  isolated deinit {
    NotificationCenter.default.removeObserver(self)
    if let powerDimSettingsObserver {
      NotificationCenter.default.removeObserver(powerDimSettingsObserver)
    }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    setupToolPicker()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    updateCanvasContentGeometry()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    toolPicker?.setVisible(false, forFirstResponder: canvasView)
    stopAutosaveTimer()
    releasePowerDimDrawingSuppression()
    Task { await performSave(final: true, scheduleHTR: false) }
  }

  // MARK: Setup

  private func setupNavigationBar() {
    if let displayTitle, !displayTitle.isEmpty {
      title = displayTitle
    } else {
      title = page.name.isEmpty ? "Page" : page.name
    }
    let sectionLabel = UILabel()
    sectionLabel.text = "Poutine · Page"
    sectionLabel.font = UIFont.preferredFont(forTextStyle: .headline)
    sectionLabel.textColor = .label
    sectionLabel.adjustsFontForContentSizeCategory = true
    sectionLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
    sectionLabel.setContentHuggingPriority(.required, for: .horizontal)
    navigationItem.leftBarButtonItem = UIBarButtonItem(customView: sectionLabel)
    let closeItem = UIBarButtonItem(
      barButtonSystemItem: .close,
      target: self,
      action: #selector(closeTapped)
    )
    let undoItem = UIBarButtonItem(
      image: UIImage(systemName: "arrow.uturn.backward"),
      style: .plain,
      target: self,
      action: #selector(undoTapped)
    )
    let redoItem = UIBarButtonItem(
      image: UIImage(systemName: "arrow.uturn.forward"),
      style: .plain,
      target: self,
      action: #selector(redoTapped)
    )
    let statusItem = UIBarButtonItem(customView: statusLabel)
    let powerDimItem = UIBarButtonItem(
      image: UIImage(systemName: "moon.stars"),
      style: .plain,
      target: self,
      action: #selector(powerDimTapped)
    )
    powerDimItem.accessibilityLabel = "Power Dim"
    powerDimBarItem = powerDimItem
    powerDimSettingsObserver = NotificationCenter.default.addObserver(
      forName: PowerDimSettingsStoreNotification.changed,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.refreshPowerDimBarItem()
    }
    if mode == .edit {
      let saveAllItem = UIBarButtonItem(
        title: "Save All",
        style: .plain,
        target: self,
        action: #selector(saveAllTapped)
      )
      saveAllItem.tintColor = PaperPalette.urgentAccent
      saveAllItem.isEnabled = false
      saveAllBarItem = saveAllItem
      navigationItem.rightBarButtonItems = [closeItem, saveAllItem, redoItem, undoItem, powerDimItem, statusItem]
    } else {
      navigationItem.rightBarButtonItems = [closeItem, powerDimItem, statusItem]
    }
    refreshPowerDimBarItem()
  }

  private func setupCanvasView() {
    headerView = PaperEditorHeaderView()
    headerView.translatesAutoresizingMaskIntoConstraints = false
    headerView.configure(project: headerDisplayText(for: .project), participants: headerDisplayText(for: .participants))
    view.addSubview(headerView)

    headerCanvasView = PaperInkCanvasView()
    headerCanvasView.translatesAutoresizingMaskIntoConstraints = false
    headerCanvasView.overrideUserInterfaceStyle = .light
    headerCanvasView.backgroundColor = .clear
    headerCanvasView.isOpaque = false
    headerCanvasView.tool = PKInkingTool(.pen, color: PaperPalette.inkText, width: 2)
    headerCanvasView.allowsFingerDrawing = false
    headerCanvasView.drawingPolicy = .pencilOnly
    headerCanvasView.delegate = self
    headerCanvasView.isScrollEnabled = false
    headerCanvasView.isUserInteractionEnabled = mode == .edit
    (headerCanvasView as? PaperInkCanvasView)?.onInkTouchActivityChanged = { [weak self] canvas, isActive in
      self?.handleInkTouchActivityChanged(canvas: canvas, isActive: isActive)
    }
    view.addSubview(headerCanvasView)

    columnHeaderView = PaperColumnHeaderView()
    columnHeaderView.translatesAutoresizingMaskIntoConstraints = false
    columnHeaderView.columns = page.tableLayout.columns
    view.addSubview(columnHeaderView)

    canvasView = PaperInkCanvasView()
    canvasView.translatesAutoresizingMaskIntoConstraints = false
    canvasView.overrideUserInterfaceStyle = .light
    canvasView.backgroundColor = PaperPalette.mainPaper
    canvasView.isOpaque = true
    canvasView.tool = PKInkingTool(.pen, color: PaperPalette.inkText, width: 2)
    canvasView.allowsFingerDrawing = false
    canvasView.drawingPolicy = .pencilOnly
    canvasView.delegate = self
    canvasView.alwaysBounceVertical = true
    canvasView.isScrollEnabled = true
    canvasView.isUserInteractionEnabled = mode == .edit
    (canvasView as? PaperInkCanvasView)?.onInkTouchActivityChanged = { [weak self] canvas, isActive in
      self?.handleInkTouchActivityChanged(canvas: canvas, isActive: isActive)
    }
    view.addSubview(canvasView)
    NSLayoutConstraint.activate([
      headerView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      headerView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      headerView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      headerView.heightAnchor.constraint(equalToConstant: headerHeight),
      headerCanvasView.topAnchor.constraint(equalTo: headerView.topAnchor),
      headerCanvasView.leadingAnchor.constraint(equalTo: headerView.leadingAnchor),
      headerCanvasView.trailingAnchor.constraint(equalTo: headerView.trailingAnchor),
      headerCanvasView.bottomAnchor.constraint(equalTo: headerView.bottomAnchor),
      columnHeaderView.topAnchor.constraint(equalTo: headerView.bottomAnchor),
      columnHeaderView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      columnHeaderView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      columnHeaderView.heightAnchor.constraint(equalToConstant: columnHeaderHeight),
      canvasView.topAnchor.constraint(equalTo: columnHeaderView.bottomAnchor),
      canvasView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      canvasView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      canvasView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])

    tableGridView = PaperTableGridView()
    tableGridView.backgroundColor = .clear
    tableGridView.isOpaque = false
    tableGridView.isUserInteractionEnabled = false
    canvasView.addSubview(tableGridView)

    controlLayerView = PaperEditorControlLayerView()
    controlLayerView.backgroundColor = .clear
    controlLayerView.isOpaque = false
    controlLayerView.isUserInteractionEnabled = mode == .edit
    canvasView.addSubview(controlLayerView)

    let resizeGesture = UIPanGestureRecognizer(target: self, action: #selector(rowResizePanned(_:)))
    // Cancel touches in subviews once the resize pan is actually recognized.
    // Without this, the touch-end event from lifting the finger still reaches
    // the UITextView under the row border and gets interpreted as a tap →
    // text view becomes first responder when the user was only resizing.
    // The gesture's gestureRecognizerShouldBegin only returns true when the
    // touch starts near a row border, so casual taps on buttons / text views
    // are unaffected — only successful resizes cancel the underlying touch.
    resizeGesture.cancelsTouchesInView = true
    resizeGesture.delegate = self
    canvasView.addGestureRecognizer(resizeGesture)
  }

  private func setupToolPicker() {
    guard mode == .edit else { return }
    let toolItems: [PKToolPickerItem] = [
      PKToolPickerInkingItem(type: .pen),
      PKToolPickerEraserItem(type: .vector),
      PKToolPickerLassoItem(),
    ]
    toolPicker = PKToolPicker(toolItems: toolItems)
    toolPicker.selectedToolItem = toolItems[0]
    toolPicker.setVisible(true, forFirstResponder: canvasView)
    toolPicker.addObserver(canvasView)
    toolPicker.addObserver(headerCanvasView)
    toolPicker.addObserver(self)
    canvasView.becomeFirstResponder()
  }

  private func normalizeEraserTool() {
    guard let eraserTool = activeCanvasTool as? PKEraserTool,
          eraserTool.eraserType != .vector
    else { return }
    let vectorEraser = PKEraserTool(.vector)
    canvasView.tool = vectorEraser
    headerCanvasView.tool = vectorEraser
    toolPicker?.selectedTool = vectorEraser
  }

  private var activeCanvasTool: PKTool {
    headerCanvasView?.isFirstResponder == true ? headerCanvasView.tool : canvasView.tool
  }

  private func setupStatusLabel() {
    statusLabel = UILabel()
    statusLabel.translatesAutoresizingMaskIntoConstraints = false
    statusLabel.text = mode == .edit ? "Autosaved" : "View only"
    statusLabel.font = .preferredFont(forTextStyle: .footnote)
    statusLabel.textColor = .secondaryLabel
    statusLabel.adjustsFontForContentSizeCategory = true
    statusLabel.textAlignment = .right
    statusLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
    statusLabel.setContentHuggingPriority(.required, for: .horizontal)
    NSLayoutConstraint.activate([
      statusLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 72),
    ])
  }

  private func updateCanvasContentGeometry() {
    // Snapshot row heights + column widths so we can update the persistent
    // stroke→cell index iff geometry actually changed. Most calls (e.g. from
    // the stroke-event hot path that just grew contentHeight by 1200 pt)
    // leave row/column sizes alone and skip the update entirely. Pure
    // resizes delta-remap only the affected region; structural changes
    // (row added/removed/reordered) fall back to the full rebuild.
    let preGeometryColumns = strokeIndexGeometryColumns()
    let preGeometryRows = strokeIndexGeometryRows()
    normalizeMinimumRowHeights()
    fitTitleColumnToCanvas()
    headerView.configure(project: headerDisplayText(for: .project), participants: headerDisplayText(for: .participants))
    let rows = renderedRowsForInfiniteScroll()
    let rowHeight = CGFloat(max(1, rows.reduce(0) { $0 + $1.height }))
    let contentWidth = CGFloat(max(page.tableLayout.totalWidth, Double(canvasView.bounds.width), 1))
    contentHeight = max(4096, rowHeight + 1200, canvasView.bounds.height + 1200)
    canvasView.contentSize = CGSize(width: contentWidth, height: contentHeight)
    tableGridView.frame = CGRect(origin: .zero, size: canvasView.contentSize)
    tableGridView.columns = page.tableLayout.columns
    tableGridView.highlightedRowBorderIndex = activeResizeTarget?.rowBorderIndex
    tableGridView.highlightedColumnBorderIndex = nil
    tableGridView.rows = rows.map { row in
      let presentation = rowPresentation(for: row)
      return PaperTableRow(
        id: row.id,
        type: row.type,
        height: CGFloat(row.height),
        cellText: presentation.extractedText,
        cellGeneratedText: tableGeneratedText(for: row, presentation: presentation),
        cellStatuses: row.cells.mapValues(\.status),
        cellPhases: row.cells.mapValues(\.phase),
        cellErrors: row.cells.mapValues { $0.errorMessage ?? "" },
        createErrorMessage: rowCreateErrors[row.id] ?? "",
        showsTitleBodySourceControls: !row.id.hasPrefix("new_"),
        isCreated: row.objectId != nil
      )
    }
    tableGridView.setNeedsDisplay()
    controlLayerView.frame = CGRect(origin: .zero, size: canvasView.contentSize)
    columnHeaderView.columns = page.tableLayout.columns
    columnHeaderView.contentOffsetX = canvasView.contentOffset.x
    updateHeaderScrollAffordance()
    columnHeaderView.highlightedColumnBorderIndex = nil
    columnHeaderView.setNeedsDisplay()
    layoutTextEditButtons()
    layoutRowControls()
    switch digitalPageStrokeIndexUpdate(
      previousColumns: preGeometryColumns,
      nextColumns: strokeIndexGeometryColumns(),
      previousRows: preGeometryRows,
      nextRows: strokeIndexGeometryRows()
    ) {
    case .unchanged:
      break
    case .remap(let affectedXStart, let affectedYStart):
      remapStrokeTargetIndexForResizedGeometry(
        affectedXStart: CGFloat(affectedXStart),
        affectedYStart: CGFloat(affectedYStart)
      )
    case .rebuild:
      rebuildStrokeTargetIndexes()
    }
  }

  private func strokeIndexGeometryColumns() -> [DigitalPaperGeometryItem] {
    page.tableLayout.columns.map { DigitalPaperGeometryItem(id: $0.key.rawValue, size: $0.width) }
  }

  private func strokeIndexGeometryRows() -> [DigitalPaperGeometryItem] {
    page.rows.map { DigitalPaperGeometryItem(id: $0.id, size: $0.height) }
  }

  /// Geometry signature for the stroke→cell index cache. Changes whenever
  /// row heights or column widths shift — i.e. whenever a stroke that was
  /// previously inside one cell might now belong to a different one.
  private func paperGeometryFingerprint() -> String {
    let columns = page.tableLayout.columns.map { "\($0.key.rawValue)=\($0.width)" }.joined(separator: ",")
    let rows = page.rows.map { "\($0.id)=\($0.height)" }.joined(separator: ",")
    return "\(columns)|\(rows)"
  }

  private func tableGeneratedText(for row: DigitalPaperRow, presentation: DigitalPaperRowPresentation) -> [PaperColumnKey: String] {
    var generatedText = presentation.generatedText
    let assigneeId = (row.assigneeId ?? row.generatedValue(for: .assignee)).trimmingCharacters(in: .whitespacesAndNewlines)
    let assigneeDisplayText = (generatedText[.assignee] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !assigneeId.isEmpty, !assigneeDisplayText.isEmpty, assigneeDisplayText != digitalPageNoExtractedTextPlaceholder {
      generatedText[.assignee] = ""
    }
    let urgentDisplayText = (generatedText[.urgent] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if urgentDisplayText == "yes" || urgentDisplayText == "no" {
      generatedText[.urgent] = ""
    }
    return generatedText
  }

  private func headerDisplayText(for key: DigitalPaperCellKey) -> String {
    let recognized = page.headerCells[key]?.recognizedText.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !recognized.isEmpty {
      if key == .project, let projectId = page.projectId, recognized == projectId {
        return projectDisplayName(forId: projectId) ?? projectId
      }
      if key == .participants, recognized == page.participants.joined(separator: ", ") {
        return page.participants.map { personDisplayName(forId: $0) ?? $0 }.joined(separator: ", ")
      }
      return recognized
    }
    switch key {
    case .project:
      guard let projectId = page.projectId, !projectId.isEmpty else { return "" }
      return projectDisplayName(forId: projectId) ?? projectId
    case .participants:
      return page.participants.map { personDisplayName(forId: $0) ?? $0 }.joined(separator: ", ")
    default:
      return ""
    }
  }

  private func updateHeaderScrollAffordance() {
    guard canvasView != nil, columnHeaderView != nil else { return }
    let maxHorizontalOffset = max(0, canvasView.contentSize.width - canvasView.bounds.width)
    columnHeaderView.configureScrollAffordance(
      isScrolled: canvasView.contentOffset.y > 0.5,
      showsLeadingShadow: canvasView.contentOffset.x > 0.5,
      showsTrailingShadow: canvasView.contentOffset.x < maxHorizontalOffset - 0.5
    )
  }

  private func normalizeMinimumRowHeights() {
    var didChange = false
    page.rows = page.rows.map { row in
      guard row.height < minimumRowHeight else { return row }
      didChange = true
      return row.resizing(to: minimumRowHeight)
    }
    if didChange {
      tableGridView?.setNeedsDisplay()
    }
  }

  private func renderedRowsForInfiniteScroll() -> [DigitalPaperRow] {
    page.rows + [DigitalPaperRow(id: "new_\(page.rows.count + 1)", type: .task, height: bottomPlaceholderRowHeight)]
  }

  private func fitTitleColumnToCanvas() {
    let targetWidth = Double(max(canvasView.bounds.width, 1))
    page.tableLayout = page.tableLayout.fittingTitleColumn(toTotalWidth: targetWidth)
  }

  private func rowPresentation(for row: DigitalPaperRow) -> DigitalPaperRowPresentation {
    DigitalPaperRowPresentation(row: row) { [weak self] id in
      self?.personDisplayName(forId: id)
    }
  }

  /// An owner answer changed a label, a resolution or the chooser page: lay the page out again.
  private func peopleDidChange() {
    guard isViewLoaded, canvasView != nil else { return }
    updateCanvasContentGeometry()
  }

  private func layoutRowControls() {
    let visibleRows = renderedRowsForInfiniteScroll()
    let visibleIds = Set(visibleRows.map(\.id))
    removeStaleViews(&rowTypeControls, keeping: visibleIds)
    removeStaleViews(&createButtons, keeping: visibleIds)
    removeStaleViews(&clearButtons, keeping: visibleIds)
    removeStaleViews(&titleOcrSourceButtons, keeping: visibleIds) { id in
      self.titleBodySourceByRowId[id] = nil
    }
    removeStaleViews(&titleModelSourceButtons, keeping: visibleIds)
    removeStaleViews(&noteOneLineButtons, keeping: visibleIds) { id in
      self.oneLineNoteRowIds.remove(id)
    }
    removeStaleViews(&titleBodyTextViews, keeping: visibleIds)
    removeStaleViews(&assigneeChooserButtons, keeping: visibleIds)
    removeStaleViews(&assigneeChooserCloseButtons, keeping: visibleIds)
    removeStaleViews(&dueDatePickers, keeping: visibleIds)
    removeStaleViews(&dueDatePlaceholderButtons, keeping: visibleIds)
    removeStaleViews(&urgentCheckboxButtons, keeping: visibleIds)
    let visibleClearCellKeys = Set(visibleRows.flatMap { row in
      clearableCellKeys.map { clearCellButtonKey(rowId: row.id, cellKey: $0) }
    })
    removeStaleViews(&clearCellButtons, keeping: visibleClearCellKeys)
    removeStaleViews(&rerunCellButtons, keeping: visibleClearCellKeys)
    removeStaleViews(&createAssigneeButtons, keeping: visibleClearCellKeys)
    removeStaleViews(&createErrorLabels, keeping: visibleIds) { id in
      self.failedCreateRowIds.remove(id)
      self.pendingCreateRowIds.remove(id)
      self.rowCreateErrors[id] = nil
    }

    var y: CGFloat = 0
    for row in visibleRows {
      let rowHeight = CGFloat(row.height)
      let typeColumnFrame = columnRect(.type, y: y, height: rowHeight).insetBy(dx: 6, dy: 8)
      let typeHeight = min(CGFloat(68), max(CGFloat(52), min(typeColumnFrame.height, 64)))
      let stackedButtonHeight = min(CGFloat(30), max(CGFloat(24), (typeColumnFrame.height - typeHeight - 12) / 2))
      let segmentedTypeFrame = CGRect(x: typeColumnFrame.minX, y: typeColumnFrame.minY, width: typeColumnFrame.width, height: typeHeight)
      let createFrame = CGRect(x: typeColumnFrame.minX, y: segmentedTypeFrame.maxY + 4, width: typeColumnFrame.width, height: stackedButtonHeight)
      let clearFrame = CGRect(x: typeColumnFrame.minX, y: typeColumnFrame.maxY - stackedButtonHeight, width: typeColumnFrame.width, height: stackedButtonHeight)
      let typeControl = rowTypeControl(for: row)
      typeControl.frame = segmentedTypeFrame
      let createButton = createButtonControl(for: row)
      createButton.frame = createFrame
      configureCreateButton(createButton, for: row)
      let clearButton = clearButtonControl(for: row)
      clearButton.frame = clearFrame
      configureClearButton(clearButton, for: row)
      layoutClearCellButtons(for: row, y: y, height: rowHeight)
      layoutTitleBodySourceButtons(for: row, y: y, height: rowHeight)
      layoutPersistentFieldControls(for: row, y: y, height: rowHeight)
      if failedCreateRowIds.contains(row.id) {
        let errorLabel = createErrorLabel(for: row)
        errorLabel.frame = CGRect(
          x: typeColumnFrame.minX,
          y: createFrame.maxY + 4,
          width: typeColumnFrame.width,
          height: 18
        )
        errorLabel.isHidden = false
      } else if let errorLabel = createErrorLabels[row.id] {
        errorLabel.isHidden = true
      }
      layoutNoteOneLineButton(for: row, typeColumnFrame: typeColumnFrame, createFrame: createFrame, clearFrame: clearFrame, hasCreateError: failedCreateRowIds.contains(row.id))
      y += rowHeight
    }
    updateSaveAllBarItem()
  }

  private func removeStaleViews<Key: Hashable, View: UIView>(
    _ views: inout [Key: View],
    keeping visibleKeys: Set<Key>,
    onRemove: ((Key) -> Void)? = nil
  ) {
    for key in views.keys.filter({ !visibleKeys.contains($0) }) {
      views[key]?.removeFromSuperview()
      views[key] = nil
      onRemove?(key)
    }
  }

  private var clearableCellKeys: [DigitalPaperCellKey] {
    page.tableLayout.columns.compactMap { column in
      guard let cellKey = page.tableLayout.cellKey(for: column.key),
            ![DigitalPaperCellKey.rowType, .create, .extracted].contains(cellKey) else { return nil }
      return cellKey
    }
  }

  private func layoutClearCellButtons(for row: DigitalPaperRow, y: CGFloat, height: CGFloat) {
    let isRealRow = !row.id.hasPrefix("new_")
    let canUseCellButton = mode == .edit && isRealRow
    for column in page.tableLayout.columns {
      guard let cellKey = page.tableLayout.cellKey(for: column.key),
            clearableCellKeys.contains(cellKey) else { continue }
      // Skip control instantiation entirely for placeholder rows — the
      // buttons would only be created to be hidden, and UIButton allocation
      // multiplied by clearableCellKeys × rows is a real page-open cost.
      // Same trick for the per-cell add-assignee button: only the assignee
      // cell will ever show it, so skip the other three.
      guard isRealRow else {
        clearCellButtons[clearCellButtonKey(rowId: row.id, cellKey: cellKey)]?.isHidden = true
        rerunCellButtons[clearCellButtonKey(rowId: row.id, cellKey: cellKey)]?.isHidden = true
        createAssigneeButtons[clearCellButtonKey(rowId: row.id, cellKey: cellKey)]?.isHidden = true
        continue
      }
      let rect = columnRect(column.key, y: y, height: height)
      let clearButton = clearCellButton(rowId: row.id, cellKey: cellKey)
      let rerunButton = rerunCellButton(rowId: row.id, cellKey: cellKey)
      let size = CGFloat(18)
      let clearFrame = CGRect(x: rect.maxX - size, y: rect.maxY - size, width: size, height: size)
      clearButton.frame = clearFrame
      clearButton.layer.cornerRadius = 0
      rerunButton.frame = CGRect(x: clearFrame.minX, y: clearFrame.minY - size - 2, width: size, height: size)
      rerunButton.layer.cornerRadius = 0
      controlLayerView.bringSubviewToFront(rerunButton)
      controlLayerView.bringSubviewToFront(clearButton)
      clearButton.isEnabled = canUseCellButton
      clearButton.tintColor = canUseCellButton ? PaperPalette.destructiveText : PaperPalette.disabledText
      clearButton.isHidden = false
      rerunButton.isEnabled = canUseCellButton && cellHasTextInk(rowId: row.id, cellKey: cellKey)
      rerunButton.tintColor = rerunButton.isEnabled ? PaperPalette.secondaryText : PaperPalette.disabledText
      rerunButton.isHidden = false
      if cellKey == .assignee {
        let addAssigneeButton = createAssigneeButton(rowId: row.id, cellKey: cellKey)
        addAssigneeButton.frame = CGRect(x: clearFrame.minX, y: rerunButton.frame.minY - size - 2, width: size, height: size)
        addAssigneeButton.layer.cornerRadius = 0
        controlLayerView.bringSubviewToFront(addAssigneeButton)
        let canCreateAssignee = canUseCellButton && unresolvedAssigneeName(for: row) != nil
        addAssigneeButton.isEnabled = canCreateAssignee
        addAssigneeButton.tintColor = canCreateAssignee ? PaperPalette.secondaryText : PaperPalette.disabledText
        addAssigneeButton.isHidden = false
      } else {
        createAssigneeButtons[clearCellButtonKey(rowId: row.id, cellKey: cellKey)]?.isHidden = true
      }
    }
  }

  private func layoutTitleBodySourceButtons(for row: DigitalPaperRow, y: CGFloat, height: CGFloat) {
    let ocrButton = sourceCheckboxButton(rowId: row.id, source: .ocr)
    let modelButton = sourceCheckboxButton(rowId: row.id, source: .model)
    guard !row.id.hasPrefix("new_") else {
      ocrButton.isHidden = true
      modelButton.isHidden = true
      return
    }
    let cellRect = columnRect(.title, y: y, height: height)
    let presentation = rowPresentation(for: row)
    let text = presentation.extractedText[.title] ?? ""
    let generatedText = presentation.generatedText[.title] ?? ""
    let checkboxSize: CGFloat = 22
    let layout = PaperCellTextLayout.layout(
      extractedText: text,
      normalizedText: generatedText,
      rowHeight: height,
      cellRect: cellRect,
      columnKey: .title,
      showsTitleBodySourceControls: true,
      statusReservedHeight: 16
    )
    let selectedSource = titleBodySource(for: row.id)

    if let generatedRect = layout.normalizedRect {
      modelButton.frame = CGRect(x: cellRect.minX + 4, y: generatedRect.minY - 1, width: checkboxSize, height: checkboxSize)
      modelButton.isHidden = false
      configureSourceCheckbox(modelButton, selected: selectedSource == .model)
    } else {
      modelButton.isHidden = true
    }

    if let extractedRect = layout.extractedRect {
      ocrButton.frame = CGRect(x: cellRect.minX + 4, y: max(cellRect.minY + 4, extractedRect.minY - 1), width: checkboxSize, height: checkboxSize)
      ocrButton.isHidden = false
      configureSourceCheckbox(ocrButton, selected: selectedSource == .ocr)
    } else {
      ocrButton.isHidden = true
    }
  }

  private func layoutPersistentFieldControls(for row: DigitalPaperRow, y: CGFloat, height: CGFloat) {
    guard mode == .edit, !row.id.hasPrefix("new_") else {
      titleBodyTextViews[row.id]?.isHidden = true
      assigneeChooserButtons[row.id]?.isHidden = true
      assigneeChooserCloseButtons[row.id]?.isHidden = true
      dueDatePickers[row.id]?.isHidden = true
      dueDatePlaceholderButtons[row.id]?.isHidden = true
      urgentCheckboxButtons[row.id]?.isHidden = true
      return
    }
    titleBodyTextViews[row.id]?.isHidden = true
    layoutAssigneeChooser(for: row, y: y, height: height)
    assigneeChooserCloseButtons[row.id]?.isHidden = true
    layoutDueDatePicker(for: row, y: y, height: height)
    layoutUrgentCheckbox(for: row, y: y, height: height)
  }

  private func layoutTitleBodyTextView(for row: DigitalPaperRow, y: CGFloat, height: CGFloat) {
    let cellRect = columnRect(.title, y: y, height: height)
    guard let titleColumn = page.tableLayout.columns.first(where: { $0.key == .title }) else { return }
    let presentation = rowPresentation(for: row)
    let extracted = presentation.extractedText[.title] ?? ""
    let normalized = presentation.generatedText[.title] ?? ""
    let rects = textEditRects(
      extractedText: extracted,
      normalizedText: normalized,
      row: row,
      column: titleColumn,
      cellRect: cellRect
    )
    let fallbackHeight = min(max(CGFloat(42), height * 0.36), CGFloat(72))
    let frame = (rects.normalized ?? CGRect(
      x: cellRect.minX + 34,
      y: cellRect.maxY - fallbackHeight - 8,
      width: max(1, cellRect.width - 42),
      height: fallbackHeight
    )).insetBy(dx: -4, dy: -4)
    let textView = titleBodyTextView(for: row)
    textView.frame = frame
    textView.isHidden = false
    textView.isEditable = mode == .edit
    if !textView.isFirstResponder {
      textView.text = editableStoredText(for: PaperTextEditTarget(rowId: row.id, cellKey: .title, columnKey: .title, layer: .normalized, originalText: normalized))
    }
  }

  private func layoutAssigneeChooser(for row: DigitalPaperRow, y: CGFloat, height: CGFloat) {
    let cellRect = columnRect(.assignee, y: y, height: height)
    let button = assigneeChooserButton(for: row)
    let buttonHeight = min(CGFloat(34), max(CGFloat(28), height * 0.23))
    let buttonWidth = naturalFieldButtonWidth(
      title: assigneeChooserTitle(for: row),
      maximum: max(1, cellRect.width - 12),
      minimum: 84
    )
    button.frame = CGRect(
      x: cellRect.midX - buttonWidth / 2,
      y: cellRect.maxY - buttonHeight - taskFieldControlBottomMargin,
      width: buttonWidth,
      height: buttonHeight
    )
    button.isHidden = false
    configureAssigneeChooser(button, for: row)
  }

  private func layoutDueDatePicker(for row: DigitalPaperRow, y: CGFloat, height: CGFloat) {
    let cellRect = columnRect(.dueDate, y: y, height: height)
    // UIDatePicker is expensive to construct (~50-100 ms each). When a row
    // has no due date set, don't materialize the picker at all — just show
    // the placeholder button. The picker only gets instantiated the first
    // time the row actually carries a date, by which point the cost is in
    // response to a real user action instead of stalled page-open work.
    guard let currentDate = dateFromLocalDateKey(normalizedDueDateKey(for: row)) else {
      dueDatePickers[row.id]?.isHidden = true
      layoutDueDatePlaceholderButton(for: row, cellRect: cellRect)
      return
    }
    let picker = dueDatePicker(for: row)
    dueDatePlaceholderButtons[row.id]?.isHidden = true
    let pickerHeight = CGFloat(34)
    let pickerWidth = min(max(CGFloat(108), cellRect.width * 0.64), max(1, cellRect.width - 12))
    picker.frame = CGRect(x: cellRect.minX + 8, y: cellRect.maxY - pickerHeight - taskFieldControlBottomMargin, width: pickerWidth, height: pickerHeight)
    picker.isHidden = false
    picker.isEnabled = mode == .edit && row.type == .task
    picker.alpha = row.type == .task ? 1 : 0.45
    if !Calendar.current.isDate(picker.date, inSameDayAs: currentDate) {
      picker.setDate(currentDate, animated: false)
    }
  }

  private func layoutDueDatePlaceholderButton(for row: DigitalPaperRow, cellRect: CGRect) {
    let button = dueDatePlaceholderButton(for: row)
    let buttonHeight = CGFloat(34)
    let buttonWidth = naturalFieldButtonWidth(title: "Due Date", maximum: max(1, cellRect.width - 12), minimum: 86)
    button.frame = CGRect(
      x: cellRect.midX - buttonWidth / 2,
      y: cellRect.maxY - buttonHeight - taskFieldControlBottomMargin,
      width: buttonWidth,
      height: buttonHeight
    )
    button.isHidden = false
    button.isEnabled = mode == .edit && row.type == .task
    button.alpha = row.type == .task ? 1 : 0.45
    configureDueDatePlaceholderButton(button)
  }

  private func layoutUrgentCheckbox(for row: DigitalPaperRow, y: CGFloat, height: CGFloat) {
    let cellRect = columnRect(.urgent, y: y, height: height)
    let button = urgentCheckboxButton(for: row)
    let size = CGFloat(34)
    button.frame = CGRect(
      x: cellRect.minX + 18,
      y: cellRect.maxY - size - taskFieldControlBottomMargin + urgentCheckboxOpticalBottomOffset,
      width: size,
      height: size
    )
    button.isHidden = false
    button.isEnabled = mode == .edit && row.type == .task
    button.alpha = row.type == .task ? 1 : 0.45
    configureUrgentCheckbox(button, for: row)
  }

  private func normalizedDueDateKey(for row: DigitalPaperRow) -> String {
    let generated = row.generatedValue(for: .dueDate).trimmingCharacters(in: .whitespacesAndNewlines)
    if dateFromLocalDateKey(generated) != nil { return generated }
    let stored = (row.dueDate ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if dateFromLocalDateKey(stored) != nil { return stored }
    return generated
  }

  private func normalizedUrgentChecked(for row: DigitalPaperRow) -> Bool {
    let generated = row.generatedValue(for: .urgent).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if ["yes", "true"].contains(generated) { return true }
    if ["no", "false"].contains(generated) { return false }
    return row.urgent
  }

  private func naturalFieldButtonWidth(title: String, maximum: CGFloat, minimum: CGFloat) -> CGFloat {
    let font = UIFont.systemFont(ofSize: 13, weight: .semibold)
    let measured = ceil((title as NSString).size(withAttributes: [.font: font]).width)
    return min(maximum, max(minimum, measured + 24))
  }

  private func layoutNoteOneLineButton(for row: DigitalPaperRow, typeColumnFrame: CGRect, createFrame: CGRect, clearFrame: CGRect, hasCreateError: Bool) {
    guard row.type == .note && !row.id.hasPrefix("new_") else {
      noteOneLineButtons[row.id]?.isHidden = true
      return
    }
    let button = noteOneLineButton(for: row)
    let height = clearFrame.height
    let preferredY = createFrame.maxY + (hasCreateError ? 22 : 4)
    let maxY = clearFrame.minY - height - 2
    let y = max(createFrame.maxY + 2, min(preferredY, maxY))
    button.frame = CGRect(x: typeColumnFrame.minX, y: y, width: typeColumnFrame.width, height: height)
    button.isHidden = false
    configureNoteOneLineButton(button, selected: oneLineNoteRowIds.contains(row.id))
  }

  private func layoutTextEditButtons() {
    let visibleRows = renderedRowsForInfiniteScroll()
    var visibleKeys = Set<String>()
    var y: CGFloat = 0
    for row in visibleRows {
      let rowHeight = CGFloat(row.height)
      defer { y += rowHeight }
      guard mode == .edit, !row.id.hasPrefix("new_") else { continue }
      let presentation = rowPresentation(for: row)
      let cellText = presentation.extractedText
      let generatedText = presentation.generatedText
      for column in page.tableLayout.columns where column.key != .type && column.key != .create {
        guard let cellKey = page.tableLayout.cellKey(for: column.key),
              ![DigitalPaperCellKey.rowType, .create, .extracted].contains(cellKey)
        else { continue }
        var extracted = cellText[column.key] ?? ""
        let normalized = generatedText[column.key] ?? ""
        if column.key.isTaskOnly,
           extracted == digitalPageNoExtractedTextPlaceholder,
           row.cells[cellKey]?.status == nil {
          extracted = ""
        }
        guard !extracted.isEmpty || !normalized.isEmpty else { continue }
        let cellRect = columnRect(column.key, y: y, height: rowHeight)
        let rects = textEditRects(
          extractedText: extracted,
          normalizedText: normalized,
          row: row,
          column: column,
          cellRect: cellRect
        )
        let usesPersistentNormalizedControl = column.key == .dueDate || column.key == .urgent
        let hasEditableNormalized = isEditableCellText(normalized)
        let hasEditableExtracted = isEditableCellText(extracted)
        if !usesPersistentNormalizedControl, hasEditableNormalized, let frame = rects.normalized {
          let target = PaperTextEditTarget(rowId: row.id, cellKey: cellKey, columnKey: column.key, layer: .normalized, originalText: normalized)
          let key = textEditButtonKey(for: target)
          visibleKeys.insert(key)
          layoutTextEditButton(key: key, target: target, frame: column.key == .assignee ? assigneeTapFrame(cellRect: cellRect, normalizedFrame: frame) : frame)
        }
        if hasEditableExtracted, let frame = rects.ocr {
          let target = PaperTextEditTarget(rowId: row.id, cellKey: cellKey, columnKey: column.key, layer: .ocr, originalText: extracted)
          let key = textEditButtonKey(for: target)
          visibleKeys.insert(key)
          layoutTextEditButton(key: key, target: target, frame: frame)
        }
      }
    }
    for key in textEditButtons.keys.filter({ !visibleKeys.contains($0) }) {
      textEditButtons[key]?.removeFromSuperview()
      textEditButtons[key] = nil
      textEditTargets[key] = nil
    }
  }

  private func textEditRects(
    extractedText: String,
    normalizedText: String,
    row: DigitalPaperRow,
    column: PaperColumn,
    cellRect: CGRect
  ) -> (ocr: CGRect?, normalized: CGRect?) {
    let layout = PaperCellTextLayout.layout(
      extractedText: extractedText,
      normalizedText: normalizedText,
      rowHeight: CGFloat(row.height),
      cellRect: cellRect,
      columnKey: column.key,
      showsTitleBodySourceControls: column.key == .title && !row.id.hasPrefix("new_"),
      statusReservedHeight: statusReservedHeight(for: row, columnKey: column.key)
    )
    return (layout.extractedRect?.insetBy(dx: -4, dy: -4), layout.normalizedRect?.insetBy(dx: -4, dy: -4))
  }

  private func isEditableCellText(_ text: String) -> Bool {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty && trimmed != digitalPageNoExtractedTextPlaceholder
  }

  private func assigneeTapFrame(cellRect: CGRect, normalizedFrame: CGRect) -> CGRect {
    let bottomArea = CGRect(
      x: cellRect.minX + 4,
      y: max(cellRect.minY + 4, normalizedFrame.minY - 10),
      width: max(1, cellRect.width - 8),
      height: max(normalizedFrame.height + 20, cellRect.maxY - max(cellRect.minY + 4, normalizedFrame.minY - 10) - 4)
    )
    return bottomArea
  }

  private func statusReservedHeight(for row: DigitalPaperRow, columnKey: PaperColumnKey) -> CGFloat {
    var reserved: CGFloat = 16
    var createReserved: CGFloat = 0
    if columnKey == .title, !(rowCreateErrors[row.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      reserved = 24
      createReserved = 24
    }
    guard let cellKey = page.tableLayout.cellKey(for: columnKey),
          let cell = row.cells[cellKey],
          cell.status == .recognizing || cell.status == .error
    else { return reserved }
    reserved = max(reserved, createReserved + 18)
    if cell.status == .error, !(cell.errorMessage ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      reserved = max(reserved, createReserved + 44)
    }
    return reserved
  }

  private func layoutTextEditButton(key: String, target: PaperTextEditTarget, frame: CGRect) {
    let button: UIButton
    if let existing = textEditButtons[key] {
      button = existing
    } else {
      button = UIButton(type: .custom)
      button.backgroundColor = .clear
      button.accessibilityLabel = target.layer == .ocr ? "Edit OCR text" : "Edit normalized text"
      button.addTarget(self, action: #selector(textEditButtonTapped(_:)), for: .touchUpInside)
      controlLayerView.addSubview(button)
      controlLayerView.sendSubviewToBack(button)
      textEditButtons[key] = button
    }
    button.frame = frame
    button.isHidden = activeTextEditTarget == target
    button.isEnabled = mode == .edit
    textEditTargets[key] = target
  }

  private func textEditButtonKey(for target: PaperTextEditTarget) -> String {
    "\(target.rowId):\(target.cellKey.rawValue):\(target.layer.rawValue)"
  }

  private func rowTypeControl(for row: DigitalPaperRow) -> PaperRowTypeSegmentedControl {
    if let control = rowTypeControls[row.id] {
      control.isEnabled = mode == .edit
      configureRowTypeControl(control, for: row)
      return control
    }
    let control = PaperRowTypeSegmentedControl()
    control.onChange = { [weak self] rowType in
      self?.changeRowType(rowId: row.id, to: rowType)
    }
    control.accessibilityLabel = "Row type"
    control.isEnabled = mode == .edit
    configureRowTypeControl(control, for: row)
    controlLayerView.addSubview(control)
    rowTypeControls[row.id] = control
    return control
  }

  private func configureRowTypeControl(_ control: PaperRowTypeSegmentedControl, for row: DigitalPaperRow) {
    control.rowType = row.type
    control.isEnabled = mode == .edit
    control.accessibilityValue = row.type == .task ? "Task" : "Note"
  }

  private func createButtonControl(for row: DigitalPaperRow) -> UIButton {
    if let button = createButtons[row.id] { return button }
    let button = UIButton(type: .system)
    button.addTarget(self, action: #selector(createRowTapped(_:)), for: .touchUpInside)
    controlLayerView.addSubview(button)
    createButtons[row.id] = button
    configureCreateButton(button, for: row)
    return button
  }

  private func rowCanSave(_ row: DigitalPaperRow) -> Bool {
    guard mode == .edit, !row.id.hasPrefix("new_") else { return false }
    guard !pendingCreateRowIds.contains(row.id), !queuedCreateRowIds.contains(row.id) else { return false }
    guard rowPayloadValidationError(for: row) == nil else { return false }
    if row.objectId != nil {
      let hasSavedChanges = hasObjectFieldChanges(
        currentFields: createFields(for: row),
        savedFields: row.savedObjectFields,
        rowType: row.type
      ) || savedCreateOptions(for: row) != createOptions(for: row)
      return hasSavedChanges
    }
    return true
  }

  private func configureCreateButton(_ button: UIButton, for row: DigitalPaperRow, titleOverride: String? = nil) {
    let isPending = pendingCreateRowIds.contains(row.id)
    let validationError = rowPayloadValidationError(for: row)
    let canSave = rowCanSave(row)
    let title = titleOverride ?? (isPending ? (row.objectId == nil ? "Adding" : "Updating") : (row.objectId == nil ? "Add" : "Update"))
    let visibleTitle = isPending ? title : "+ \(title)"
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 12, weight: .semibold, scale: .small)
    var configuration = canSave ? UIButton.Configuration.filled() : UIButton.Configuration.bordered()
    configuration.title = visibleTitle
    configuration.image = nil
    configuration.preferredSymbolConfigurationForImage = iconConfig
    configuration.imagePlacement = .leading
    configuration.imagePadding = 3
    configuration.cornerStyle = .fixed
    configuration.background.cornerRadius = 5
    configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 6, bottom: 0, trailing: 6)
    configuration.baseBackgroundColor = canSave ? PaperPalette.urgentAccent : PaperPalette.primaryDisabledBackground
    configuration.baseForegroundColor = canSave ? .white : PaperPalette.primaryDisabledText
    configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
      var outgoing = incoming
      outgoing.font = .systemFont(ofSize: 14, weight: .semibold)
      return outgoing
    }
    button.configuration = configuration
    button.isEnabled = canSave
    button.accessibilityLabel = visibleTitle
    button.accessibilityHint = validationError
  }

  private func rowPayloadValidationError(for row: DigitalPaperRow) -> String? {
    if row.objectId == nil {
      return page.createPayloadValidationError(
        for: row,
        titleBodySource: titleBodySource(for: row.id),
        forceSingleLineTitleBody: row.type == .note && oneLineNoteRowIds.contains(row.id)
      )
    }
    var updateRow = row
    updateRow.objectId = nil
    return page.createPayloadValidationError(
      for: updateRow,
      titleBodySource: titleBodySource(for: row.id),
      forceSingleLineTitleBody: row.type == .note && oneLineNoteRowIds.contains(row.id)
    )
  }

  private func clearButtonControl(for row: DigitalPaperRow) -> UIButton {
    if let button = clearButtons[row.id] { return button }
    let button = UIButton(type: .system)
    button.addTarget(self, action: #selector(clearRowTapped(_:)), for: .touchUpInside)
    controlLayerView.addSubview(button)
    clearButtons[row.id] = button
    configureClearButton(button, for: row)
    return button
  }

  private func configureClearButton(_ button: UIButton, for row: DigitalPaperRow) {
    let canClear = mode == .edit && !row.id.hasPrefix("new_") && rowHasInk(row.id)
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 12, weight: .regular, scale: .small)
    var configuration = UIButton.Configuration.bordered()
    configuration.title = "Clear"
    configuration.image = UIImage(systemName: "trash", withConfiguration: iconConfig)
    configuration.preferredSymbolConfigurationForImage = iconConfig
    configuration.imagePlacement = .leading
    configuration.imagePadding = 3
    configuration.cornerStyle = .fixed
    configuration.background.cornerRadius = 5
    configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 6, bottom: 0, trailing: 6)
    configuration.background.strokeColor = canClear ? PaperPalette.secondaryButtonBorder : PaperPalette.primaryGrid
    configuration.background.strokeWidth = 1
    configuration.baseBackgroundColor = canClear ? PaperPalette.mainPaper : UIColor.clear
    configuration.baseForegroundColor = canClear ? PaperPalette.destructiveText : PaperPalette.disabledText
    configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
      var outgoing = incoming
      outgoing.font = .systemFont(ofSize: 14, weight: .semibold)
      return outgoing
    }
    button.configuration = configuration
    button.isEnabled = canClear
    button.accessibilityLabel = "Clear row"
  }

  private func clearCellButton(rowId: String, cellKey: DigitalPaperCellKey) -> UIButton {
    let key = clearCellButtonKey(rowId: rowId, cellKey: cellKey)
    if let button = clearCellButtons[key] { return button }
    let button = UIButton(type: .system)
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 18, weight: .regular, scale: .small)
    button.setImage(UIImage(systemName: "trash", withConfiguration: iconConfig), for: .normal)
    button.tintColor = PaperPalette.destructiveText.withAlphaComponent(0.85)
    button.backgroundColor = .clear
    button.contentHorizontalAlignment = .center
    button.contentVerticalAlignment = .center
    button.contentEdgeInsets = .zero
    button.imageEdgeInsets = .zero
    button.accessibilityLabel = "Clear \(cellKey.rawValue) cell"
    button.addTarget(self, action: #selector(clearCellTapped(_:)), for: .touchUpInside)
    controlLayerView.addSubview(button)
    clearCellButtons[key] = button
    return button
  }

  private func rerunCellButton(rowId: String, cellKey: DigitalPaperCellKey) -> UIButton {
    let key = clearCellButtonKey(rowId: rowId, cellKey: cellKey)
    if let button = rerunCellButtons[key] { return button }
    let button = UIButton(type: .system)
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 18, weight: .regular, scale: .small)
    button.setImage(UIImage(systemName: "arrow.uturn.forward", withConfiguration: iconConfig), for: .normal)
    button.backgroundColor = .clear
    button.contentHorizontalAlignment = .center
    button.contentVerticalAlignment = .center
    button.contentEdgeInsets = .zero
    button.imageEdgeInsets = .zero
    button.accessibilityLabel = "Rerun \(cellKey.rawValue) recognition"
    button.addTarget(self, action: #selector(rerunCellRecognitionTapped(_:)), for: .touchUpInside)
    controlLayerView.addSubview(button)
    rerunCellButtons[key] = button
    return button
  }

  private func createAssigneeButton(rowId: String, cellKey: DigitalPaperCellKey) -> UIButton {
    let key = clearCellButtonKey(rowId: rowId, cellKey: cellKey)
    if let button = createAssigneeButtons[key] { return button }
    let button = UIButton(type: .system)
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold, scale: .small)
    button.setImage(UIImage(systemName: "plus", withConfiguration: iconConfig), for: .normal)
    button.backgroundColor = .clear
    button.contentHorizontalAlignment = .center
    button.contentVerticalAlignment = .center
    button.contentEdgeInsets = .zero
    button.imageEdgeInsets = .zero
    button.accessibilityLabel = "Add assignee person"
    button.addTarget(self, action: #selector(createAssigneePersonTapped(_:)), for: .touchUpInside)
    controlLayerView.addSubview(button)
    createAssigneeButtons[key] = button
    return button
  }

  private func titleBodyTextView(for row: DigitalPaperRow) -> PaperTitleBodyTextView {
    if let textView = titleBodyTextViews[row.id] { return textView }
    let textView = PaperTitleBodyTextView()
    textView.rowId = row.id
    textView.delegate = self
    textView.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
    textView.textColor = PaperPalette.modelText
    textView.backgroundColor = PaperPalette.mainPaper.withAlphaComponent(0.92)
    textView.layer.borderColor = PaperPalette.secondaryButtonBorder.cgColor
    textView.layer.borderWidth = 1
    textView.layer.cornerRadius = 7
    textView.textContainerInset = UIEdgeInsets(top: 5, left: 6, bottom: 5, right: 6)
    textView.autocorrectionType = .yes
    textView.autocapitalizationType = .sentences
    textView.keyboardDismissMode = .interactive
    textView.inputAccessoryView = textEditToolbar()
    textView.accessibilityLabel = "Title and body"
    controlLayerView.addSubview(textView)
    titleBodyTextViews[row.id] = textView
    return textView
  }

  private func assigneeChooserButton(for row: DigitalPaperRow) -> UIButton {
    if let button = assigneeChooserButtons[row.id] { return button }
    let button = UIButton(type: .system)
    button.showsMenuAsPrimaryAction = true
    button.changesSelectionAsPrimaryAction = false
    button.isHidden = true
    controlLayerView.addSubview(button)
    assigneeChooserButtons[row.id] = button
    return button
  }

  private func assigneeChooserCloseButton(for rowId: String) -> PaperRowButton {
    if let button = assigneeChooserCloseButtons[rowId] { return button }
    let button = PaperRowButton(type: .system)
    button.rowId = rowId
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 12, weight: .semibold, scale: .small)
    var configuration = UIButton.Configuration.filled()
    configuration.image = UIImage(systemName: "xmark", withConfiguration: iconConfig)
    configuration.preferredSymbolConfigurationForImage = iconConfig
    configuration.baseBackgroundColor = PaperPalette.secondaryText.withAlphaComponent(0.18)
    configuration.baseForegroundColor = PaperPalette.inkText
    configuration.contentInsets = .zero
    configuration.cornerStyle = .capsule
    button.configuration = configuration
    button.accessibilityLabel = "Close assignee chooser"
    button.addTarget(self, action: #selector(assigneeChooserCloseTapped(_:)), for: .touchUpInside)
    button.isHidden = true
    controlLayerView.addSubview(button)
    assigneeChooserCloseButtons[rowId] = button
    return button
  }

  private func configureAssigneeChooser(_ button: UIButton, for row: DigitalPaperRow) {
    let currentId = row.assigneeId ?? row.generatedValue(for: .assignee)
    let title = assigneeChooserTitle(for: row)
    var configuration = UIButton.Configuration.bordered()
    configuration.title = title
    configuration.cornerStyle = .fixed
    configuration.background.cornerRadius = 6
    configuration.background.strokeColor = PaperPalette.secondaryButtonBorder
    configuration.background.strokeWidth = 1
    configuration.baseBackgroundColor = PaperPalette.mainPaper.withAlphaComponent(0.96)
    configuration.baseForegroundColor = currentId.isEmpty ? PaperPalette.mutedText : PaperPalette.modelText
    configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 6, bottom: 0, trailing: 6)
    configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
      var outgoing = incoming
      outgoing.font = .systemFont(ofSize: 13, weight: .semibold)
      return outgoing
    }
    button.configuration = configuration
    button.isEnabled = mode == .edit && row.type == .task
    button.accessibilityLabel = "Assignee"
    let target = PaperTextEditTarget(rowId: row.id, cellKey: .assignee, columnKey: .assignee, layer: .normalized, originalText: title)
    // A bounded page of people from the owner (READ-1); while it can't answer, nothing to pick.
    var actions: [UIAction]
    switch people.cachedPage() {
    case .people(let page)?:
      actions = page.map { person in
        UIAction(title: person.displayName, state: person.id == currentId ? .on : .off) { [weak self] _ in
          self?.selectAssignee(person, for: target)
        }
      }
      if actions.isEmpty {
        actions.append(UIAction(title: "No people", attributes: [.disabled]) { _ in })
      } else if page.count >= DigitalPaperPersonDirectory.pageLimit {
        actions.append(UIAction(title: "Write a name to find someone else", attributes: [.disabled]) { _ in })
      }
    case .unavailable?:
      actions = [UIAction(title: "People are unavailable right now", attributes: [.disabled]) { _ in }]
    case nil:
      actions = [UIAction(title: "Loading people…", attributes: [.disabled]) { _ in }]
    }
    actions.append(UIAction(title: "Clear Assignee", attributes: [.destructive]) { [weak self] _ in
      self?.selectAssignee(nil, for: target)
    })
    button.menu = UIMenu(title: "", options: .displayInline, children: actions)
  }

  private func assigneeChooserTitle(for row: DigitalPaperRow) -> String {
    let currentId = row.assigneeId ?? row.generatedValue(for: .assignee)
    return currentId.isEmpty ? "Assignee" : (personDisplayName(forId: currentId) ?? currentId)
  }

  private func dueDatePicker(for row: DigitalPaperRow) -> PaperDueDatePicker {
    if let picker = dueDatePickers[row.id] { return picker }
    let picker = PaperDueDatePicker()
    picker.rowId = row.id
    picker.datePickerMode = .date
    picker.preferredDatePickerStyle = .compact
    picker.tintColor = PaperPalette.taskAccent
    picker.addTarget(self, action: #selector(dueDatePickerChanged(_:)), for: .valueChanged)
    picker.accessibilityLabel = "Due date"
    controlLayerView.addSubview(picker)
    dueDatePickers[row.id] = picker
    return picker
  }

  private func dueDatePlaceholderButton(for row: DigitalPaperRow) -> PaperRowButton {
    if let button = dueDatePlaceholderButtons[row.id] { return button }
    let button = PaperRowButton(type: .system)
    button.rowId = row.id
    button.addTarget(self, action: #selector(dueDatePlaceholderTapped(_:)), for: .touchUpInside)
    button.accessibilityLabel = "Set due date"
    controlLayerView.addSubview(button)
    dueDatePlaceholderButtons[row.id] = button
    return button
  }

  private func configureDueDatePlaceholderButton(_ button: PaperRowButton) {
    var configuration = UIButton.Configuration.bordered()
    configuration.title = "Due Date"
    configuration.cornerStyle = .fixed
    configuration.background.cornerRadius = 6
    configuration.background.strokeColor = PaperPalette.secondaryButtonBorder
    configuration.background.strokeWidth = 1
    configuration.baseBackgroundColor = PaperPalette.mainPaper.withAlphaComponent(0.96)
    configuration.baseForegroundColor = PaperPalette.mutedText
    configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 6, bottom: 0, trailing: 6)
    configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
      var outgoing = incoming
      outgoing.font = .systemFont(ofSize: 13, weight: .semibold)
      return outgoing
    }
    button.configuration = configuration
  }

  private func urgentCheckboxButton(for row: DigitalPaperRow) -> PaperRowButton {
    if let button = urgentCheckboxButtons[row.id] { return button }
    let button = PaperRowButton(type: .system)
    button.rowId = row.id
    button.addTarget(self, action: #selector(urgentCheckboxTapped(_:)), for: .touchUpInside)
    button.accessibilityLabel = "Urgent"
    controlLayerView.addSubview(button)
    urgentCheckboxButtons[row.id] = button
    return button
  }

  private func configureUrgentCheckbox(_ button: PaperRowButton, for row: DigitalPaperRow) {
    button.rowId = row.id
    let checked = normalizedUrgentChecked(for: row)
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 22, weight: .semibold, scale: .medium)
    var configuration = UIButton.Configuration.plain()
    configuration.image = UIImage(systemName: checked ? "checkmark.square.fill" : "square", withConfiguration: iconConfig)
    configuration.preferredSymbolConfigurationForImage = iconConfig
    configuration.baseForegroundColor = checked ? PaperPalette.urgentAccent : PaperPalette.urgentAccent.withAlphaComponent(0.78)
    configuration.contentInsets = .zero
    button.configuration = configuration
    button.accessibilityValue = checked ? "Checked" : "Unchecked"
  }

  private func titleBodySource(for rowId: String) -> DigitalPaperTitleBodySource {
    titleBodySourceByRowId[rowId] ?? .model
  }

  private func createOptions(for row: DigitalPaperRow) -> PaperRowCreateOptions {
    PaperRowCreateOptions(
      titleBodySource: titleBodySource(for: row.id),
      forceSingleLineTitleBody: row.type == .note && oneLineNoteRowIds.contains(row.id)
    )
  }

  private func savedCreateOptions(for row: DigitalPaperRow) -> PaperRowCreateOptions {
    savedCreateOptionsByRowId[row.id] ?? PaperRowCreateOptions(
      titleBodySource: .model,
      forceSingleLineTitleBody: false
    )
  }

  private func sourceCheckboxButton(rowId: String, source: DigitalPaperTitleBodySource) -> UIButton {
    let existing = source == .ocr ? titleOcrSourceButtons[rowId] : titleModelSourceButtons[rowId]
    if let existing { return existing }
    let button = UIButton(type: .system)
    button.addTarget(self, action: #selector(titleBodySourceTapped(_:)), for: .touchUpInside)
    button.accessibilityLabel = source == .ocr ? "Use OCR title and body" : "Use model title and body"
    controlLayerView.addSubview(button)
    if source == .ocr {
      titleOcrSourceButtons[rowId] = button
    } else {
      titleModelSourceButtons[rowId] = button
    }
    return button
  }

  private func configureSourceCheckbox(_ button: UIButton, selected: Bool) {
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 15, weight: .regular, scale: .medium)
    var configuration = UIButton.Configuration.plain()
    configuration.image = UIImage(systemName: selected ? "checkmark.square.fill" : "square", withConfiguration: iconConfig)
    configuration.preferredSymbolConfigurationForImage = iconConfig
    configuration.baseForegroundColor = selected ? PaperPalette.taskAccent : PaperPalette.secondaryText
    configuration.contentInsets = .zero
    button.configuration = configuration
    button.isEnabled = mode == .edit
  }

  private func noteOneLineButton(for row: DigitalPaperRow) -> UIButton {
    if let button = noteOneLineButtons[row.id] { return button }
    let button = UIButton(type: .system)
    button.addTarget(self, action: #selector(noteOneLineTapped(_:)), for: .touchUpInside)
    button.accessibilityLabel = "Create note content as one line"
    controlLayerView.addSubview(button)
    noteOneLineButtons[row.id] = button
    return button
  }

  private func configureNoteOneLineButton(_ button: UIButton, selected: Bool) {
    let canToggle = mode == .edit
    var configuration = UIButton.Configuration.bordered()
    configuration.title = selected ? "1 line" : "As-is"
    configuration.image = nil
    configuration.cornerStyle = .fixed
    configuration.background.cornerRadius = 5
    configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 6, bottom: 0, trailing: 6)
    configuration.background.strokeColor = selected ? PaperPalette.noteAccent : PaperPalette.secondaryButtonBorder
    configuration.background.strokeWidth = 1
    configuration.baseBackgroundColor = selected ? PaperPalette.noteSoftFill : PaperPalette.mainPaper
    configuration.baseForegroundColor = canToggle ? PaperPalette.inkText : PaperPalette.primaryDisabledText
    configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
      var outgoing = incoming
      outgoing.font = .systemFont(ofSize: 14, weight: .semibold)
      return outgoing
    }
    button.configuration = configuration
    button.isSelected = selected
    button.isEnabled = canToggle
    button.accessibilityTraits = selected ? [.button, .selected] : [.button]
  }

  private func createErrorLabel(for row: DigitalPaperRow) -> UILabel {
    if let label = createErrorLabels[row.id] { return label }
    let label = UILabel()
    label.text = "Error"
    label.textColor = PaperPalette.errorLine
    label.font = .systemFont(ofSize: 13, weight: .semibold)
    label.textAlignment = .center
    label.adjustsFontSizeToFitWidth = true
    label.minimumScaleFactor = 0.7
    label.isHidden = true
    controlLayerView.addSubview(label)
    createErrorLabels[row.id] = label
    return label
  }

  private func insetRect(_ rect: CGRect, dx: CGFloat, dy: CGFloat) -> CGRect {
    rect.insetBy(dx: min(dx, rect.width / 3), dy: min(dy, rect.height / 3))
  }

  private func columnRect(_ key: PaperColumnKey, y: CGFloat, height: CGFloat) -> CGRect {
    var x: CGFloat = 0
    for column in page.tableLayout.columns {
      let width = CGFloat(column.width)
      if column.key == key {
        return CGRect(x: x, y: y, width: width, height: height)
      }
      x += width
    }
    return CGRect(x: 0, y: y, width: 0, height: height)
  }

  private func rowId(for control: UIControl) -> String? {
    rowTypeControls.first(where: { $0.value === control })?.key
      ?? createButtons.first(where: { $0.value === control })?.key
      ?? clearButtons.first(where: { $0.value === control })?.key
      ?? titleOcrSourceButtons.first(where: { $0.value === control })?.key
      ?? titleModelSourceButtons.first(where: { $0.value === control })?.key
      ?? noteOneLineButtons.first(where: { $0.value === control })?.key
  }

  private func clearCellButtonKey(rowId: String, cellKey: DigitalPaperCellKey) -> String {
    "\(rowId):\(cellKey.rawValue)"
  }

  private func clearCellTarget(for control: UIControl) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    cellButtonTarget(in: clearCellButtons, for: control)
  }

  private func rerunCellTarget(for control: UIControl) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    cellButtonTarget(in: rerunCellButtons, for: control)
  }

  private func createAssigneeTarget(for control: UIControl) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    cellButtonTarget(in: createAssigneeButtons, for: control)
  }

  private func cellButtonTarget(in buttons: [String: UIButton], for control: UIControl) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    guard let key = buttons.first(where: { $0.value === control })?.key else { return nil }
    let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
    guard parts.count == 2, let cellKey = DigitalPaperCellKey(rawValue: parts[1]) else { return nil }
    return (parts[0], cellKey)
  }

  // MARK: Drawing load/save

  private func loadExistingDrawing() {
    let pkdURL = pkdrawingURL(for: page.id)
    if FileManager.default.fileExists(atPath: pkdURL.path),
       let data = SurfacedMobileFailure.optional("plugin.paper_editor_view_controller.read_1646", absentIfMissing: true, { try Data(contentsOf: pkdURL) }),
       let loaded = SurfacedMobileFailure.optional("plugin.paper_editor_view_controller.call_1647", { try PKDrawing(data: data) }){
      drawing = loaded
      canvasView.drawing = drawing
    }
    let headerURL = headerPkdrawingURL(for: page.id)
    if FileManager.default.fileExists(atPath: headerURL.path),
       let data = SurfacedMobileFailure.optional("plugin.paper_editor_view_controller.read_1653", absentIfMissing: true, { try Data(contentsOf: headerURL) }),
       let loaded = SurfacedMobileFailure.optional("plugin.paper_editor_view_controller.call_1654", { try PKDrawing(data: data) }){
      headerDrawing = loaded
      headerCanvasView.drawing = headerDrawing
    }
    knownStrokeFingerprints = Set(drawing.strokes.map(strokeFingerprint))
    rebuildStrokeTargetIndexes()
    stampRecognitionBaselineFromCurrentInk()
    // What this editor holds of the page's files: a later save compares them with the disk.
    inkBase = fileStore.inkDiskState(paths: inkPaths).base
    baseDrawing = drawing
    baseHeaderDrawing = headerDrawing
    baseRows = page.rows
    baseHeaderCells = page.headerCells
    externalWrites = DigitalPaperExternalInkWrites(root: fileStore.repoPath, paths: inkPaths) { [weak self] in
      self?.followExternalInkWrite()
    }
  }

  private var inkPaths: [String] { DigitalPaperFileStore.editorPaths(paperId: page.id, header: true) }

  /// Another writer (a sync, another window) changed the page's files: merge them in now, so
  /// the canvas shows them and this editor's next save keeps them. Not while the pen is down.
  private func followExternalInkWrite() {
    guard !isInkInputActive, !isSaving else { return }
    let disk = fileStore.inkDiskState(paths: inkPaths)
    guard disk.base != inkBase else { return }
    adoptDiskInk(disk)
  }

  /// Merge the page's files on disk into the canvases: strokes by identity and rows by id,
  /// three-way against what this editor last loaded or saved. The disk becomes the new base.
  private func adoptDiskInk(_ disk: DigitalPaperInkDiskState) {
    let theirsDrawing = digitalPageDrawing(disk.files[DigitalPaperBinaryFile.drawingPath(paperId: page.id)])
    let theirsHeader = digitalPageDrawing(disk.files[DigitalPaperBinaryFile.drawingPath(paperId: page.id, header: true)])
    let theirsRows = disk.files[DigitalPaperInkDocument.sidecarPath(paperId: page.id)]
      .flatMap { data in SurfacedMobileFailure.optional("plugin.paper_editor_view_controller.call_1688", { try DigitalPaperInkDocument.decodeJSON(data) }) }?.page().rows ?? []
    let merged = digitalPageMergedDrawing(base: baseDrawing, ours: canvasView.drawing, theirs: theirsDrawing)
    let mergedHeader = digitalPageMergedDrawing(base: baseHeaderDrawing, ours: headerCanvasView.drawing, theirs: theirsHeader)
    page.rows = digitalPageThreeWayMerge(base: baseRows, ours: page.rows, theirs: theirsRows)
    isApplyingDiskInk = true
    canvasView.drawing = merged
    headerCanvasView.drawing = mergedHeader
    isApplyingDiskInk = false
    drawing = merged
    headerDrawing = mergedHeader
    knownStrokeFingerprints = Set(drawing.strokes.map(strokeFingerprint))
    rebuildStrokeTargetIndexes()
    inkBase = disk.base
    baseDrawing = theirsDrawing
    baseHeaderDrawing = theirsHeader
    baseRows = theirsRows
    baseHeaderCells = page.headerCells
    updateCanvasContentGeometry()
    statusLabel.text = "Updated with changes saved elsewhere"
  }

  /// Treat every cell that has ink as already-recognized as-of right now:
  ///   1. Stamp lastRecognizedTextStrokeFingerprint from the live stroke set,
  ///      so reconcileRecognitionTargets (autosave) sees a matching fingerprint
  ///      and skips re-HTR.
  ///   2. Normalize any persisted mid-recognition state
  ///      (.htrWait/.htr/.normWait/.norm) back to a terminal state, so a page
  ///      saved during HTR doesn't load with cells "stuck in HTR WAIT". Cells
  ///      with text become .recognized; cells with ink but no text become
  ///      .idle (they'll get HTR'd next time the user actually edits them, not
  ///      on the spuriously-triggered autosave pass).
  ///
  /// Net effect: page open is a no-op for the recognition pipeline. Only
  /// strokes drawn AFTER open trigger HTR via canvasViewDrawingDidChange.
  private func stampRecognitionBaselineFromCurrentInk() {
    for cellKey in page.headerCells.keys {
      let target = PaperRecognitionTarget(rowId: Self.headerTargetRowId, cellKey: cellKey)
      let fingerprints = strokeFingerprintsForTarget(target)
      guard !fingerprints.isEmpty,
            let computed = digitalPageTextStrokeFingerprint(fingerprints),
            var cell = page.headerCells[cellKey]
      else { continue }
      cell.lastRecognizedTextStrokeFingerprint = computed
      normalizeRecognitionStateAtLoad(&cell)
      page.headerCells[cellKey] = cell
    }
    for rowIndex in page.rows.indices where !page.rows[rowIndex].id.hasPrefix("new_") {
      var row = page.rows[rowIndex]
      var dirty = false
      for cellKey in clearableCellKeys {
        let target = PaperRecognitionTarget(rowId: row.id, cellKey: cellKey)
        let fingerprints = strokeFingerprintsForTarget(target)
        guard !fingerprints.isEmpty,
              let computed = digitalPageTextStrokeFingerprint(fingerprints),
              var cell = row.cells[cellKey]
        else { continue }
        cell.lastRecognizedTextStrokeFingerprint = computed
        normalizeRecognitionStateAtLoad(&cell)
        row.cells[cellKey] = cell
        dirty = true
      }
      if dirty { page.rows[rowIndex] = row }
    }
  }

  private func normalizeRecognitionStateAtLoad(_ cell: inout HandwritingCell) {
    switch cell.phase {
    case .htrWait, .htr, .normWait, .norm:
      // Mid-pipeline state was persisted (page closed during recognition).
      // Cell either already produced text (treat as recognized) or never
      // resolved (treat as idle — only re-recognize on a real edit).
      cell.phase = nil
      cell.status = cell.recognizedText.isEmpty ? .idle : .recognized
      cell.errorMessage = nil
    case nil:
      break
    }
  }

  private func pkdrawingURL(for paperId: String) -> URL {
    fileStore.repoPath.appendingPathComponent(VaultObjectDirectories.paper).appendingPathComponent("\(paperId).pkdrawing")
  }

  private func headerPkdrawingURL(for paperId: String) -> URL {
    fileStore.repoPath.appendingPathComponent(VaultObjectDirectories.paper).appendingPathComponent("\(paperId).header.pkdrawing")
  }

  private func performSave(final: Bool = false, scheduleHTR: Bool = true) async {
    // A read-only editor (the page is edited in another window) never writes the page.
    guard mode == .edit else {
      if final { paperDelegate?.paperEditorDidClose(paperId: page.id) }
      return
    }
    if isSaving {
      pendingSaveFinal = pendingSaveFinal || final
      pendingSaveScheduleHTR = pendingSaveScheduleHTR || scheduleHTR
      return
    }
    // Nothing changed since the last save (MB-3): no write, no new updatedAt, no sync churn.
    guard hasUnsavedInk else {
      if final { paperDelegate?.paperEditorDidClose(paperId: page.id) }
      return
    }
    isSaving = true
    var currentFinal = final
    var currentScheduleHTR = scheduleHTR
    var diskMerges = 0

    while true {
      pendingSaveFinal = false
      pendingSaveScheduleHTR = false

      let currentDrawing = canvasView.drawing
      let currentHeaderDrawing = headerCanvasView.drawing
      let paperId = page.id
      var mergedFromDisk = false

      do {
        // The binary PKDrawings (fast native reload) and the DigitalPaperInkDocument with
        // normalized stroke data, written as one job of the vault's write queue (STORE-9).
        let inkDoc = buildInkDocument(from: currentDrawing, headerDrawing: currentHeaderDrawing)
        // Only over the files this editor last loaded or saved (STORE-4): a sync or another
        // window that changed the page meanwhile is merged in first, then saved again.
        let outcome = try await fileStore.saveEditorInk(inkDoc, binaries: [
          DigitalPaperBinaryFile(relativePath: DigitalPaperBinaryFile.drawingPath(paperId: paperId), data: currentDrawing.dataRepresentation()),
          DigitalPaperBinaryFile(relativePath: DigitalPaperBinaryFile.drawingPath(paperId: paperId, header: true), data: currentHeaderDrawing.dataRepresentation()),
        ], base: inkBase)
        switch outcome {
        case .changedOnDisk(let disk):
          adoptDiskInk(disk)
          diskMerges += 1
          mergedFromDisk = true
        case .saved(_, let savedBase):
          inkBase = savedBase
          baseDrawing = currentDrawing
          baseHeaderDrawing = currentHeaderDrawing
          baseRows = page.rows
          baseHeaderCells = page.headerCells
          page.updatedAt = inkDoc.updatedAt

          let sizeWarning = inkDoc.sizeWarning
          statusLabel.text = currentFinal ? "Saved" : "Autosaved"
          paperDelegate?.paperEditorDidSave(
            paperId: paperId,
            updatedAt: inkDoc.updatedAt,
            inkDocument: inkDoc,
            sizeWarning: sizeWarning,
            relatedTaskIds: page.relatedTaskIds,
            relatedNoteIds: page.relatedNoteIds
          )
        }
      } catch {
        // Autosave failures are non-fatal; they'll retry on the next tick
        statusLabel.text = digitalPageSaveFailureStatus(error)
      }

      // Merged what a sync or another window wrote: save the merged page again at once.
      if mergedFromDisk, diskMerges < 3 {
        currentFinal = currentFinal || pendingSaveFinal
        currentScheduleHTR = false
        continue
      }

      if currentFinal {
        isSaving = false
        paperDelegate?.paperEditorDidClose(paperId: paperId)
        return
      } else if currentScheduleHTR {
        reconcileRecognitionTargets(drawing: currentDrawing)
        scheduleRecognitionForDirtyCells(drawing: currentDrawing)
      }

      guard pendingSaveFinal || pendingSaveScheduleHTR else {
        isSaving = false
        return
      }
      currentFinal = pendingSaveFinal
      currentScheduleHTR = pendingSaveScheduleHTR && !currentFinal
    }
  }

  // MARK: Recognition

  private func markDirtyCells(previous previousDrawing: PKDrawing, current currentDrawing: PKDrawing) {
    // Reuse the cached fingerprint set from the previous delegate event as
    // `previousFingerprints`, and compute `currentFingerprints` exactly once
    // (also storing it as the new `knownStrokeFingerprints` for next time).
    // Saves two full O(N) fingerprint scans per PencilKit drawing event.
    let cachedPreviousFingerprints = knownStrokeFingerprints
    let currentFingerprints = Set(currentDrawing.strokes.map(strokeFingerprint))
    knownStrokeFingerprints = currentFingerprints
    applyDirtyRecognitionTargets(
      collectDirtyRecognitionTargets(
        previous: previousDrawing,
        current: currentDrawing,
        previousFingerprints: cachedPreviousFingerprints,
        currentFingerprints: currentFingerprints,
        materializeCurrentStrokes: true,
        isHeader: false,
        targetForStroke: recognitionTarget(for:)
      ),
      drawing: currentDrawing
    )
  }

  private func markDirtyHeaderCells(previous previousDrawing: PKDrawing, current currentDrawing: PKDrawing) {
    // Header drawings are tiny (page name, project, participants) and the
    // header doesn't share `knownStrokeFingerprints` with the main canvas, so
    // it just computes locally — the cost is negligible compared to the main
    // canvas.
    applyDirtyRecognitionTargets(
      collectDirtyRecognitionTargets(
        previous: previousDrawing,
        current: currentDrawing,
        isHeader: true,
        targetForStroke: headerRecognitionTarget(for:)
      ),
      drawing: currentDrawing
    )
  }

  private struct DirtyRecognitionCollection {
    var changesByTarget: [PaperRecognitionTarget: DigitalPaperDirtyCellChange]
    var currentTextFingerprintsByTarget: [PaperRecognitionTarget: Set<String>]

    var affectedTargets: Set<PaperRecognitionTarget> {
      Set(changesByTarget.filter { $0.value.hasTextChange }.keys)
    }
  }

  private func collectDirtyRecognitionTargets(
    previous previousDrawing: PKDrawing,
    current currentDrawing: PKDrawing,
    previousFingerprints precomputedPreviousFingerprints: Set<String>? = nil,
    currentFingerprints precomputedCurrentFingerprints: Set<String>? = nil,
    materializeCurrentStrokes: Bool = false,
    isHeader: Bool,
    targetForStroke: (PKStroke) -> PaperRecognitionTarget?
  ) -> DirtyRecognitionCollection {
    let previousFingerprints = precomputedPreviousFingerprints
      ?? Set(previousDrawing.strokes.map(strokeFingerprint))
    let currentFingerprints = precomputedCurrentFingerprints
      ?? Set(currentDrawing.strokes.map(strokeFingerprint))
    let addedFingerprints = currentFingerprints.subtracting(previousFingerprints)
    let removedFingerprints = previousFingerprints.subtracting(currentFingerprints)
    guard !addedFingerprints.isEmpty || !removedFingerprints.isEmpty else {
      return DirtyRecognitionCollection(changesByTarget: [:], currentTextFingerprintsByTarget: [:])
    }

    var changesByTarget: [PaperRecognitionTarget: DigitalPaperDirtyCellChange] = [:]

    // Added strokes — compute target geometrically once and feed the
    // persistent index, so subsequent events skip the O(N · R · C) scan.
    for stroke in currentDrawing.strokes {
      let fingerprint = strokeFingerprint(stroke)
      guard addedFingerprints.contains(fingerprint) else { continue }
      if materializeCurrentStrokes {
        materializeBottomRowIfNeeded(for: stroke)
      }
      guard let target = targetForStroke(stroke) else { continue }
      if isTextStroke(stroke) {
        changesByTarget[target, default: DigitalPaperDirtyCellChange()].textFingerprints.insert(fingerprint)
        indexInsertStroke(stroke, target: target, header: isHeader)
      } else {
        changesByTarget[target, default: DigitalPaperDirtyCellChange()].annotationFingerprints.insert(fingerprint)
      }
    }

    // Removed strokes — for text strokes the persistent index gives O(1)
    // target lookup, eliminating the second full-drawing geometric scan that
    // the original code performed against `previousDrawing.strokes`.
    for stroke in previousDrawing.strokes {
      let fingerprint = strokeFingerprint(stroke)
      guard removedFingerprints.contains(fingerprint) else { continue }
      if isTextStroke(stroke) {
        if let target = indexRemoveFingerprint(fingerprint, header: isHeader)
          ?? targetForStroke(stroke) {
          changesByTarget[target, default: DigitalPaperDirtyCellChange()].removedFingerprints.insert(fingerprint)
        }
      } else if let target = targetForStroke(stroke) {
        changesByTarget[target, default: DigitalPaperDirtyCellChange()].annotationFingerprints.insert(fingerprint)
      }
    }

    let affectedTargets = Set(changesByTarget.filter { $0.value.hasTextChange }.keys)
    guard !affectedTargets.isEmpty else {
      return DirtyRecognitionCollection(changesByTarget: changesByTarget, currentTextFingerprintsByTarget: [:])
    }

    // Build currentFingerprintsByTarget directly from the persistent index —
    // O(K_affected) lookups instead of O(N_total · R · C) re-scan of the
    // master drawing. This is the single hot-path drawing-event win.
    var currentFingerprintsByTarget: [PaperRecognitionTarget: Set<String>] = [:]
    for target in affectedTargets {
      currentFingerprintsByTarget[target] = strokeFingerprintsForTarget(target)
    }
    return DirtyRecognitionCollection(changesByTarget: changesByTarget, currentTextFingerprintsByTarget: currentFingerprintsByTarget)
  }

  private func applyDirtyRecognitionTargets(_ collection: DirtyRecognitionCollection, drawing: PKDrawing) {
    let affectedTargets = collection.affectedTargets
    guard !affectedTargets.isEmpty else { return }
    // Snapshot geometry before applying recognition state changes. The body
    // of this loop only mutates recognition phase / cell text, NOT row heights
    // or column widths — but `materializeBottomRowIfNeeded` (called earlier
    // inside collectDirtyRecognitionTargets) may have appended a new row,
    // which DOES change geometry. We do the full layout pass only when that
    // actually happened; otherwise just invalidate the grid view to re-paint
    // cell text + status icons.
    let geometryBefore = paperGeometryFingerprint()
    let now = Date()
    for target in affectedTargets {
      let currentFingerprintsForTarget = collection.currentTextFingerprintsByTarget[target] ?? []
      let decision = digitalPageRecognitionDecision(
        change: collection.changesByTarget[target] ?? DigitalPaperDirtyCellChange(),
        currentTextFingerprints: currentFingerprintsForTarget,
        lastRecognizedTextStrokeFingerprint: handwritingCell(for: target)?.lastRecognizedTextStrokeFingerprint
      )
      cancelRecognition(for: target)
      if decision.shouldClearCell {
        clearRecognizedCell(target, at: now)
        continue
      }
      guard decision.shouldRunOCR else {
        continue
      }
      dirtyRecognitionTextStrokeFingerprints[target] = currentFingerprintsForTarget
      markCellRecognizing(target, from: drawing, fingerprints: currentFingerprintsForTarget, at: now)
      dirtyRecognitionTargets.insert(target)
      recognitionTargetVersions[target] = now
      scheduleRecognition(target: target, drawing: drawing, version: now)
    }
    if paperGeometryFingerprint() != geometryBefore {
      updateCanvasContentGeometry()
    } else {
      // No row/column dimensions changed — skip the expensive layout pass
      // (presentation rebuild, control reframing, etc.) and just repaint the
      // grid so the cell's status icon/text reflects the new recognition phase.
      tableGridView?.setNeedsDisplay()
    }
  }

  private func cancelRecognition(for target: PaperRecognitionTarget) {
    recognitionTasks[target]?.cancel()
    finishRecognitionTarget(target)
  }

  private func finishRecognitionTarget(_ target: PaperRecognitionTarget, version: Date? = nil) {
    if version == nil || recognitionTargetVersions[target] == version {
      dirtyRecognitionTargets.remove(target)
      dirtyRecognitionTextStrokeFingerprints[target] = nil
      recognitionTargetVersions[target] = nil
    }
    if version == nil || recognitionTaskVersions[target] == version {
      recognitionTasks[target] = nil
      recognitionTaskVersions[target] = nil
    }
  }

  private func emitRecognitionUpdate(
    target: PaperRecognitionTarget,
    status: HandwritingRecognitionStatus,
    phase: HandwritingRecognitionPhase? = nil,
    text: String = "",
    errorMessage: String? = nil
  ) {
    paperDelegate?.paperEditorDidUpdateRecognition(
      paperId: page.id,
      rowId: target.isHeader ? nil : target.rowId,
      cellKey: target.cellKey.rawValue,
      status: status,
      phase: phase,
      text: text,
      errorMessage: errorMessage
    )
  }

  private func clearRecognizedCell(_ target: PaperRecognitionTarget, at date: Date) {
    if target.isHeader {
      page.headerCells[target.cellKey] = HandwritingCell(updatedAt: date)
      emitRecognitionUpdate(target: target, status: .idle)
      return
    }
    guard let rowIndex = page.rows.firstIndex(where: { $0.id == target.rowId }) else { return }
    page.rows[rowIndex] = page.rows[rowIndex].clearingCell(target.cellKey)
    if target.cellKey == .title {
      page.rows[rowIndex] = page.rows[rowIndex].clearingCell(.name)
    }
    page.rows[rowIndex].cells[target.cellKey] = HandwritingCell(updatedAt: date)
    emitRecognitionUpdate(target: target, status: .idle)
  }

  private func materializeBottomRowIfNeeded(for stroke: PKStroke) {
    guard mode == .edit,
          let midpoint = strokeMidpointInPage(stroke),
          shouldMaterializeBottomRowForStrokeMidpoint(x: midpoint.x, y: midpoint.y) else { return }
    if page.rows.isEmpty {
      page.rows = [DigitalPaperRow(id: "row_1", type: .task, height: bottomPlaceholderRowHeight)]
      bottomPlaceholderRowHeight = defaultNewRowHeight
      return
    }
    page.rows.append(DigitalPaperRow(id: nextRowId(), type: .task, height: bottomPlaceholderRowHeight))
    bottomPlaceholderRowHeight = defaultNewRowHeight
  }

  private func shouldMaterializeBottomRowForStrokeMidpoint(x: Double, y: Double) -> Bool {
    guard let target = visibleRowAndCellForStrokeMidpoint(x: x, y: y) else { return false }
    return target.rowId.hasPrefix("new_") && ![DigitalPaperCellKey.rowType, .create].contains(target.cellKey)
  }

  private func visibleRowAndCellForStrokeMidpoint(x: Double, y: Double) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    guard let cellKey = page.tableLayout.cellKey(atX: x) else { return nil }
    var offset = 0.0
    let rows = renderedRowsForInfiniteScroll()
    for row in rows {
      offset += row.height
      if y <= offset {
        return (row.id, cellKey)
      }
    }
    guard let row = rows.last else { return nil }
    return (row.id, cellKey)
  }

  private func scheduleRecognitionForDirtyCells(drawing: PKDrawing) {
    guard !isInkInputActive else { return }
    for target in dirtyRecognitionTargets {
      let version = recognitionTargetVersions[target] ?? Date()
      if recognitionTaskVersions[target] != version {
        recognitionTasks[target]?.cancel()
        recognitionTasks[target] = nil
        recognitionTaskVersions[target] = nil
      }
      guard recognitionTasks[target] == nil else { continue }
      let targetDrawing = target.isHeader ? headerCanvasView.drawing : drawing
      scheduleRecognition(target: target, drawing: targetDrawing, version: version)
    }
  }

  private func reconcileRecognitionTargets(drawing: PKDrawing) {
    guard mode == .edit, !isInkInputActive else { return }
    let now = Date()
    for row in page.rows where !row.id.hasPrefix("new_") {
      for cellKey in clearableCellKeys {
        let target = PaperRecognitionTarget(rowId: row.id, cellKey: cellKey)
        guard recognitionTaskVersions[target] == nil,
              !dirtyRecognitionTargets.contains(target)
        else { continue }
        let fingerprints = currentTextStrokeFingerprints(for: target, drawing: drawing)
        guard !fingerprints.isEmpty else { continue }
        let currentFingerprint = digitalPageTextStrokeFingerprint(fingerprints)
        guard currentFingerprint != handwritingCell(for: target)?.lastRecognizedTextStrokeFingerprint else { continue }
        dirtyRecognitionTextStrokeFingerprints[target] = fingerprints
        markCellRecognizing(target, from: drawing, fingerprints: fingerprints, at: now)
        dirtyRecognitionTargets.insert(target)
        recognitionTargetVersions[target] = now
      }
    }
  }

  private func scheduleRecognition(target: PaperRecognitionTarget, drawing: PKDrawing, version: Date) {
    guard !isInkInputActive else {
      pauseScheduledRecognition(target: target, version: version)
      return
    }
    recognitionTasks[target]?.cancel()
    recognitionTaskVersions[target] = version
    recognitionTasks[target] = Task { [weak self, target, version] in
      try? await Task.sleep(nanoseconds: 500_000_000) // best-effort: a cancelled wait ends the pause
      guard let self else { return }
      guard !Task.isCancelled,
            self.recognitionTargetVersions[target] == version,
            self.isInkInputActive == false
      else {
        if self.isInkInputActive {
          self.pauseScheduledRecognition(target: target, version: version)
        } else if self.recognitionTaskVersions[target] == version {
          self.recognitionTasks[target] = nil
          self.recognitionTaskVersions[target] = nil
        }
        return
      }
      await self.runRecognition(target: target, drawing: drawing, version: version)
    }
  }

  private var isInkInputActive: Bool {
    !activeInkCanvasIds.isEmpty
      || isCanvasDrawingGestureActive(canvasView)
      || isCanvasDrawingGestureActive(headerCanvasView)
  }

  private func isCanvasDrawingGestureActive(_ canvas: PKCanvasView?) -> Bool {
    guard let recognizer = canvas?.drawingGestureRecognizer else { return false }
    switch recognizer.state {
    case .began, .changed:
      return true
    default:
      return false
    }
  }

  private func handleInkTouchActivityChanged(canvas: PaperInkCanvasView, isActive: Bool) {
    let id = ObjectIdentifier(canvas)
    if isActive {
      activeInkCanvasIds.insert(id)
      acquirePowerDimDrawingSuppressionIfNeeded()
      pauseScheduledRecognitionForActiveInk()
      return
    }
    activeInkCanvasIds.remove(id)
    guard activeInkCanvasIds.isEmpty else { return }
    Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: 250_000_000) // best-effort: a cancelled wait ends the pause
      guard let self, !self.isInkInputActive else { return }
      self.releasePowerDimDrawingSuppression()
      self.reconcileRecognitionTargets(drawing: self.canvasView.drawing)
      self.scheduleRecognitionForDirtyCells(drawing: self.canvasView.drawing)
    }
  }

  @objc private func powerDimTapped() {
    let current = PowerDimSettingsStore.shared.readSettings()
    PowerDimSettingsStore.shared.requestChange(enabled: !current.enabled, pauseWhileDrawingOrRecording: nil)
  }

  private func refreshPowerDimBarItem() {
    guard let powerDimBarItem else { return }
    let settings = PowerDimSettingsStore.shared.readSettings()
    let event = PowerDimController.shared.currentEvent()
    let availability = event["availability"] as? [String: Any]
    let available = availability?["available"] as? Bool ?? false
    let reason = availability?["reason"] as? String
    powerDimBarItem.isEnabled = available
    powerDimBarItem.tintColor = settings.enabled ? PaperPalette.taskAccent : .secondaryLabel
    powerDimBarItem.accessibilityLabel = settings.enabled ? "Disable Power Dim" : "Enable Power Dim"
    powerDimBarItem.accessibilityHint = available ? "Toggles iPad Power Dim for this device." : powerDimUnavailableLabel(reason)
  }

  private func acquirePowerDimDrawingSuppressionIfNeeded() {
    let settings = PowerDimSettingsStore.shared.readSettings()
    guard settings.enabled, settings.pauseWhileDrawingOrRecording, powerDimDrawingSuppressionToken == nil else { return }
    powerDimDrawingSuppressionToken = PowerDimController.shared.acquireSuppression(reason: "drawing", owner: "native-paper-editor")
  }

  private func releasePowerDimDrawingSuppression() {
    guard let token = powerDimDrawingSuppressionToken else { return }
    powerDimDrawingSuppressionToken = nil
    PowerDimController.shared.releaseSuppression(token: token)
  }

  private func powerDimUnavailableLabel(_ reason: String?) -> String {
    switch reason {
    case "external-display": return "Power Dim is disabled while an external display is connected."
    case "multi-scene": return "Power Dim is disabled while multiple iPad windows are active."
    case "stage-manager": return "Power Dim is disabled in this iPad window mode."
    default: return "Power Dim is unavailable in this iPad context."
    }
  }

  private func pauseScheduledRecognitionForActiveInk() {
    for target in dirtyRecognitionTargets {
      pauseScheduledRecognition(target: target, version: recognitionTargetVersions[target])
    }
  }

  private func pauseScheduledRecognition(target: PaperRecognitionTarget, version: Date?) {
    guard version == nil || recognitionTaskVersions[target] == version else { return }
    recognitionTasks[target]?.cancel()
    recognitionTasks[target] = nil
    recognitionTaskVersions[target] = nil
  }

  private func runRecognition(target: PaperRecognitionTarget, drawing: PKDrawing, version: Date) async {
    guard !isInkInputActive else {
      pauseScheduledRecognition(target: target, version: version)
      return
    }
    guard let targetFingerprints = dirtyRecognitionTextStrokeFingerprints[target], !targetFingerprints.isEmpty else {
      finishRecognitionTarget(target, version: version)
      return
    }
    guard setRecognitionPhase(.htr, for: target, version: version) else {
      finishRecognitionTarget(target, version: version)
      return
    }
    let rect = recognitionRect(for: target).insetBy(dx: -10, dy: -10)
    let image = recognitionImage(from: rect, drawing: drawing, fingerprints: targetFingerprints)
    guard let cgImage = image.cgImage else {
      finishRecognitionTarget(target, version: version)
      return
    }
    do {
      // Vision OCR runs off the main actor behind a bounded gate so
      // multi-cell edits recognize concurrently without blocking UI; the
      // version guard below re-validates after the suspension, exactly like
      // the debounce await earlier in this task.
      let text = try await Self.performVisionTextRecognition(cgImage: cgImage)
      guard !Task.isCancelled, recognitionTargetVersions[target] == version else {
        finishRecognitionTarget(target, version: version)
        return
      }
      let fallbackText = fallbackExtractedText(for: target.cellKey, hasInk: !targetFingerprints.isEmpty)
      let extractedText = digitalPageExtractedTextOrPlaceholder(text.isEmpty ? (fallbackText ?? "") : text)
      let currentTextStrokeFingerprint = digitalPageTextStrokeFingerprint(targetFingerprints)
      let existingCell = handwritingCell(for: target)
      let shouldNormalize = extractedText != digitalPageNoExtractedTextPlaceholder
        && !(existingCell?.recognizedText == extractedText && existingCell?.generatedText != nil)
      let generatedResult: GeneratedRecognitionResult
      if extractedText == digitalPageNoExtractedTextPlaceholder {
        generatedResult = GeneratedRecognitionResult(text: nil, errorMessage: nil)
      } else if existingCell?.recognizedText == extractedText, let existingGeneratedText = existingCell?.generatedText {
        generatedResult = GeneratedRecognitionResult(text: existingGeneratedText, errorMessage: existingCell?.errorMessage)
      } else {
        if shouldNormalize {
          guard setRecognitionPhase(.normWait, for: target, version: version) else {
            finishRecognitionTarget(target, version: version)
            return
          }
        }
        guard setRecognitionPhase(.norm, for: target, version: version) else {
          finishRecognitionTarget(target, version: version)
          return
        }
        generatedResult = await generatedRecognitionResult(for: target, rawText: extractedText)
      }
      guard recognitionTargetVersions[target] == version else {
        finishRecognitionTarget(target, version: version)
        return
      }
      let liveDrawing = target.isHeader ? headerCanvasView.drawing : canvasView.drawing
      let liveFingerprints = currentTextStrokeFingerprints(for: target, drawing: liveDrawing)
      if liveFingerprints != targetFingerprints {
        rescheduleRecognitionForChangedLiveStrokes(target: target, drawing: liveDrawing, fingerprints: liveFingerprints)
        return
      }
      let finalStatus: HandwritingRecognitionStatus = generatedResult.errorMessage == nil ? .recognized : .error
      applyRecognition(
        rowId: target.isHeader ? nil : target.rowId,
        cellKey: target.cellKey,
        status: finalStatus,
        text: extractedText,
        generatedText: generatedResult.text,
        errorMessage: generatedResult.errorMessage,
        textStrokeFingerprint: currentTextStrokeFingerprint
      )
      finishRecognitionTarget(target, version: version)
      emitRecognitionUpdate(
        target: target,
        status: finalStatus,
        text: generatedResult.text ?? extractedText,
        errorMessage: generatedResult.errorMessage
      )
    } catch {
      guard recognitionTargetVersions[target] == version else {
        finishRecognitionTarget(target, version: version)
        return
      }
      applyRecognition(rowId: target.isHeader ? nil : target.rowId, cellKey: target.cellKey, status: .error, text: "", errorMessage: error.localizedDescription)
      finishRecognitionTarget(target, version: version)
      emitRecognitionUpdate(target: target, status: .error, errorMessage: error.localizedDescription)
    }
    await performSave(final: false, scheduleHTR: false)
  }

  /// Run one Vision text-recognition request off the main actor. The static
  /// gate bounds how many requests are in flight when several cells were
  /// edited together (batch HTR); acquisition order is FIFO.
  private nonisolated static func performVisionTextRecognition(cgImage: CGImage) async throws -> String {
    try await DigitalPaperTextRecognizer.recognizeText(in: cgImage, gate: visionRecognitionGate)
  }

  private func currentTextStrokeFingerprints(for target: PaperRecognitionTarget, drawing: PKDrawing) -> Set<String> {
    // Callers always pass either the live canvas drawing or a fresh snapshot
    // of the same content, so the persistent index is the source of truth.
    // (The index is rebuilt at every layout-changing site and after the few
    // delegate paths that mutate the drawing outside markDirtyCells.)
    let cached = strokeFingerprintsForTarget(target)
    if !cached.isEmpty { return cached }
    // Slow fallback used by tests that synthesize a drawing without going
    // through the live canvas — iterate the supplied drawing.
    return drawing.strokes.reduce(into: Set<String>()) { result, stroke in
      guard isTextStroke(stroke) else { return }
      let strokeTarget = target.isHeader ? headerRecognitionTarget(for: stroke) : recognitionTarget(for: stroke)
      guard strokeTarget == target else { return }
      result.insert(strokeFingerprint(stroke))
    }
  }

  /// O(1) index lookup of the cell's text stroke fingerprints.
  private func strokeFingerprintsForTarget(_ target: PaperRecognitionTarget) -> Set<String> {
    (target.isHeader ? headerStrokeFingerprintsByTarget : strokeFingerprintsByTarget)[target] ?? []
  }

  /// Wipe the per-cell stroke indices and rebuild from the live canvases.
  /// Call after layout changes (row/column resize, row materialize, etc.)
  /// where stroke→cell membership may have shifted geometrically.
  private func rebuildStrokeTargetIndexes() {
    rebuildStrokeTargetIndex(header: false)
    rebuildStrokeTargetIndex(header: true)
  }

  /// Rebuild one stroke index from the live canvas. When both
  /// `remapAffectedXStart`/`remapAffectedYStart` are supplied (pure resize),
  /// strokes fully inside the unchanged region reuse their previous target
  /// from the old index instead of paying the O(rows · columns) geometric
  /// classification; only strokes reaching the changed region are remapped.
  private func rebuildStrokeTargetIndex(header: Bool, remapAffectedXStart: CGFloat? = nil, remapAffectedYStart: CGFloat? = nil) {
    let drawing = header ? headerCanvasView?.drawing : canvasView?.drawing
    let previousTargetByFingerprint = header ? headerStrokeTargetByFingerprint : strokeTargetByFingerprint
    var nextTargetByFingerprint: [String: PaperRecognitionTarget] = [:]
    var nextFingerprintsByTarget: [PaperRecognitionTarget: Set<String>] = [:]
    if let drawing {
      nextTargetByFingerprint.reserveCapacity(previousTargetByFingerprint.count)
      for stroke in drawing.strokes {
        guard isTextStroke(stroke) else { continue }
        let fingerprint = strokeFingerprint(stroke)
        var target: PaperRecognitionTarget?
        if let remapAffectedXStart, let remapAffectedYStart {
          // Match the -2pt inset recognitionTargetForStrokeBounds applies so
          // a stroke grazing the changed region is re-classified, not kept.
          let bounds = stroke.renderBounds.insetBy(dx: -2, dy: -2)
          if bounds.maxX < remapAffectedXStart, bounds.maxY < remapAffectedYStart {
            target = previousTargetByFingerprint[fingerprint]
          }
        }
        if target == nil {
          target = header ? headerRecognitionTarget(for: stroke) : recognitionTarget(for: stroke)
        }
        guard let target else { continue }
        nextTargetByFingerprint[fingerprint] = target
        nextFingerprintsByTarget[target, default: []].insert(fingerprint)
      }
    }
    if header {
      headerStrokeTargetByFingerprint = nextTargetByFingerprint
      headerStrokeFingerprintsByTarget = nextFingerprintsByTarget
    } else {
      strokeTargetByFingerprint = nextTargetByFingerprint
      strokeFingerprintsByTarget = nextFingerprintsByTarget
    }
  }

  /// Delta-update the main stroke→cell index after a pure row/column resize.
  /// Cell rects strictly above `affectedYStart` and left of `affectedXStart`
  /// are unchanged, so strokes fully inside that region keep their existing
  /// assignment; only strokes reaching into the changed region are
  /// re-classified geometrically (the O(rows · columns) walk). Structural
  /// changes never come through here — `digitalPageStrokeIndexUpdate`
  /// routes them to the full `rebuildStrokeTargetIndexes()` safety path.
  private func remapStrokeTargetIndexForResizedGeometry(affectedXStart: CGFloat, affectedYStart: CGFloat) {
    // Header cell membership only depends on the header canvas width, not on
    // table geometry, but the previous full-rebuild path refreshed it here
    // too. Keep that behavior: the header holds a handful of strokes across
    // two cells, so its rebuild is O(header strokes).
    rebuildStrokeTargetIndex(header: false, remapAffectedXStart: affectedXStart, remapAffectedYStart: affectedYStart)
    rebuildStrokeTargetIndex(header: true)
  }

  /// Add a single stroke's fingerprint to the indexes for `target`.
  private func indexInsertStroke(_ stroke: PKStroke, target: PaperRecognitionTarget, header: Bool) {
    let fingerprint = strokeFingerprint(stroke)
    if header {
      headerStrokeTargetByFingerprint[fingerprint] = target
      headerStrokeFingerprintsByTarget[target, default: []].insert(fingerprint)
    } else {
      strokeTargetByFingerprint[fingerprint] = target
      strokeFingerprintsByTarget[target, default: []].insert(fingerprint)
    }
  }

  /// Remove a fingerprint from the indexes. Returns the target it belonged
  /// to, so callers can mark it dirty in O(1).
  @discardableResult
  private func indexRemoveFingerprint(_ fingerprint: String, header: Bool) -> PaperRecognitionTarget? {
    if header {
      guard let target = headerStrokeTargetByFingerprint.removeValue(forKey: fingerprint) else { return nil }
      headerStrokeFingerprintsByTarget[target]?.remove(fingerprint)
      if headerStrokeFingerprintsByTarget[target]?.isEmpty == true {
        headerStrokeFingerprintsByTarget.removeValue(forKey: target)
      }
      return target
    } else {
      guard let target = strokeTargetByFingerprint.removeValue(forKey: fingerprint) else { return nil }
      strokeFingerprintsByTarget[target]?.remove(fingerprint)
      if strokeFingerprintsByTarget[target]?.isEmpty == true {
        strokeFingerprintsByTarget.removeValue(forKey: target)
      }
      return target
    }
  }

  private func cellHasTextInk(rowId: String, cellKey: DigitalPaperCellKey) -> Bool {
    let target = PaperRecognitionTarget(rowId: rowId, cellKey: cellKey)
    return !currentTextStrokeFingerprints(for: target, drawing: canvasView.drawing).isEmpty
  }

  private func forceRecognition(for target: PaperRecognitionTarget) {
    let drawing = target.isHeader ? headerCanvasView.drawing : canvasView.drawing
    let fingerprints = currentTextStrokeFingerprints(for: target, drawing: drawing)
    guard !fingerprints.isEmpty else { return }
    let now = Date()
    cancelRecognition(for: target)
    dirtyRecognitionTextStrokeFingerprints[target] = fingerprints
    markCellRecognizing(target, from: drawing, fingerprints: fingerprints, at: now)
    dirtyRecognitionTargets.insert(target)
    recognitionTargetVersions[target] = now
    scheduleRecognition(target: target, drawing: drawing, version: now)
    updateCanvasContentGeometry()
  }

  private func rescheduleRecognitionForChangedLiveStrokes(target: PaperRecognitionTarget, drawing: PKDrawing, fingerprints: Set<String>) {
    let now = Date()
    guard !fingerprints.isEmpty else {
      clearRecognizedCell(target, at: now)
      finishRecognitionTarget(target)
      return
    }
    dirtyRecognitionTextStrokeFingerprints[target] = fingerprints
    markCellRecognizing(target, from: drawing, fingerprints: fingerprints, at: now)
    dirtyRecognitionTargets.insert(target)
    recognitionTargetVersions[target] = now
    recognitionTasks[target] = nil
    recognitionTaskVersions[target] = nil
    scheduleRecognition(target: target, drawing: drawing, version: now)
  }

  private func recognitionImage(from rect: CGRect, drawing: PKDrawing, fingerprints: Set<String>? = nil) -> UIImage {
    let scale = UIScreen.main.scale
    let recognitionDrawing: PKDrawing
    if let fingerprints, !fingerprints.isEmpty {
      recognitionDrawing = PKDrawing(strokes: drawing.strokes.filter { fingerprints.contains(strokeFingerprint($0)) })
    } else {
      recognitionDrawing = drawing
    }
    let image = recognitionDrawing.image(from: rect, scale: scale)
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = scale
    format.opaque = true
    let size = CGSize(width: max(1, rect.width), height: max(1, rect.height))
    return UIGraphicsImageRenderer(size: size, format: format).image { context in
      UIColor.white.setFill()
      context.fill(CGRect(origin: .zero, size: size))
      image.draw(in: CGRect(origin: .zero, size: size))
    }
  }

  private func markCellRecognizing(_ target: PaperRecognitionTarget, from drawing: PKDrawing, fingerprints: Set<String>, at date: Date) {
    if target.isHeader {
      let rect = headerCellRect(target.cellKey).insetBy(dx: -10, dy: -10)
      let dirtyDrawing = PKDrawing(strokes: drawing.strokes.filter { fingerprints.contains(strokeFingerprint($0)) })
      let cellImageData = dirtyDrawing.image(from: rect, scale: UIScreen.main.scale).pngData() ?? Data()
      let existing = page.headerCells[target.cellKey] ?? HandwritingCell()
      page.headerCells[target.cellKey] = HandwritingCell(
        renderedImageData: cellImageData,
        recognizedText: existing.recognizedText,
        generatedText: existing.generatedText,
        status: .recognizing,
        phase: .htrWait,
        errorMessage: nil,
        updatedAt: date,
        correctedAt: existing.correctedAt,
        lastRecognizedStrokeUpdatedAt: existing.lastRecognizedStrokeUpdatedAt,
        lastRecognizedTextStrokeFingerprint: existing.lastRecognizedTextStrokeFingerprint
      )
      return
    }
    guard let index = page.rows.firstIndex(where: { $0.id == target.rowId }) else { return }
    let rect = tableCellRect(rowId: target.rowId, cellKey: target.cellKey).insetBy(dx: -10, dy: -10)
    let dirtyDrawing = PKDrawing(strokes: drawing.strokes.filter { fingerprints.contains(strokeFingerprint($0)) })
    let cellImageData = dirtyDrawing.image(from: rect, scale: UIScreen.main.scale).pngData() ?? Data()
    page.rows[index] = page.rows[index].updatingCell(target.cellKey, renderedImageData: cellImageData, at: date)
  }

  private struct GeneratedRecognitionResult {
    var text: String?
    var errorMessage: String?
  }

  private func generatedRecognitionResult(for target: PaperRecognitionTarget, rawText: String) async -> GeneratedRecognitionResult {
    let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
      return GeneratedRecognitionResult(text: nil, errorMessage: nil)
    }
    if target.isHeader {
      return GeneratedRecognitionResult(text: nil, errorMessage: nil)
    }
    guard let row = page.rows.first(where: { $0.id == target.rowId }) else {
      return GeneratedRecognitionResult(text: nil, errorMessage: nil)
    }
    switch target.cellKey {
    case .title, .body:
      guard let modelId = await PoutineMLXModels.paperNormalizationModelId(selectedModelId: selectedModelId) else {
        return GeneratedRecognitionResult(text: nil, errorMessage: MobileModelCatalog.paperNormalizationNeedsModelHint)
      }
      return GeneratedRecognitionResult(text: await generatedTitleBodyText(rawText: text, rowType: row.type, modelId: modelId), errorMessage: nil)
    case .assignee:
      // The choosing moment (KIND-3): the owner's resolver turns the handwriting into the one
      // person it names, or leaves it unresolved.
      switch await people.resolve(text) {
      case let .resolved(id, _, _):
        return GeneratedRecognitionResult(text: id, errorMessage: nil)
      case .ambiguous:
        return GeneratedRecognitionResult(text: digitalPageNoExtractedTextPlaceholder, errorMessage: "Several people match \"\(text)\" — choose the assignee.")
      case .none:
        return GeneratedRecognitionResult(text: digitalPageNoExtractedTextPlaceholder, errorMessage: "No matching person found for \"\(text)\".")
      case .unavailable:
        return GeneratedRecognitionResult(text: digitalPageNoExtractedTextPlaceholder, errorMessage: "People can't be looked up right now — choose the assignee.")
      }
    case .dueDate:
      guard let dueDate = digitalPageNormalizeDueDatePhrase(text, currentDate: Date(), calendar: .current).dueDate else {
        return GeneratedRecognitionResult(text: digitalPageNoExtractedTextPlaceholder, errorMessage: "Unable to normalize \"\(text)\" as a due date.")
      }
      return GeneratedRecognitionResult(text: dueDate, errorMessage: nil)
    case .urgent:
      guard digitalPageUrgentValue(text) || digitalPageUrgentNoValue(text) else {
        return GeneratedRecognitionResult(text: digitalPageNoExtractedTextPlaceholder, errorMessage: "Urgent must exactly match T, ✓, ✔, Y, X, yes, N, or no.")
      }
      return GeneratedRecognitionResult(text: digitalPageUrgentValue(text) ? "Yes" : "No", errorMessage: nil)
    default:
      return GeneratedRecognitionResult(text: nil, errorMessage: nil)
    }
  }

  private func fallbackExtractedText(for cellKey: DigitalPaperCellKey, hasInk: Bool) -> String? {
    switch cellKey {
    case .assignee:
      return digitalPageAssigneeFallbackExtractedText(hasInk: hasInk)
    case .urgent:
      return digitalPageUrgentFallbackExtractedText(hasInk: hasInk)
    default:
      return nil
    }
  }

  private func generatedTitleBodyText(rawText: String, rowType: DigitalPaperRowType, modelId: String) async -> String? {
    let prompt = digitalPageGeneratedTitleBodyPrompt(rawText: rawText, rowType: rowType)
    // Coalesce normalization across concurrently recognized cells: batch HTR
    // can finish several cells at once, so queue MLX prompts FIFO instead of
    // letting them contend for the model.
    await Self.normalizationGate.acquire()
    do {
      let response: String = try await modelRunner.respond(modelId: modelId, prompt: prompt)
      await Self.normalizationGate.release()
      let generated = response.trimmingCharacters(in: .whitespacesAndNewlines)
        .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
      return generated.isEmpty ? nil : generated
    } catch {
      await Self.normalizationGate.release()
      return nil
    }
  }

  private struct PersonNameParts {
    var firstName: String
    var lastName: String
  }

  /// Recognized assignee text that names no person, so the row offers "Add person". The row's
  /// assignee is its person id (KIND-3): an id is checked by id through the owner, never
  /// resolved as a name, and text is offered only once the owner's resolver answered it (nobody,
  /// or several people: same-name people are allowed). While the owner can't answer nothing is
  /// offered (READ-2): adding a person the index could not check could duplicate one.
  private func unresolvedAssigneeName(for row: DigitalPaperRow) -> String? {
    guard row.type == .task else { return nil }
    if let assigneeId = row.assigneeId?.trimmingCharacters(in: .whitespacesAndNewlines), !assigneeId.isEmpty {
      guard people.personExists(assigneeId) == false else { return nil }
    }
    for value in [row.generatedValue(for: .assignee), row.recognizedValue(for: .assignee)] {
      let candidate = value.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !candidate.isEmpty, candidate != digitalPageNoExtractedTextPlaceholder else { continue }
      if candidate.hasPrefix(VaultObjectDirectories.idStart("person")) { continue }
      switch people.cachedResolution(for: candidate) {
      case .none?, .ambiguous?: return candidate
      case .resolved?: continue
      case .unavailable?, nil: return nil
      }
    }
    return nil
  }

  /// A person created from handwriting gets an opaque random id — never a
  /// name-derived id (people-email-keyed.md §2.3); same-name people are
  /// allowed. The id is free when no file holds it (READ-3: create-if-absent is decided by
  /// that one path, never a listing of the person folder).
  /// An "Add person" waiting for the web layer's save (by row): the row holds no id until then.
  private struct PendingPersonCreate {
    var person: IndexedPerson
    var name: String
  }

  /// Random person ids come from the TypeScript rules in the app's JavaScript runtime (RULE-1, SYNC-5).
  private lazy var personIdentity = PersonIdentity(runtime: PoutineMobileJSRuntime.factory)
  private var pendingPersonCreates: [String: PendingPersonCreate] = [:]
  private static let personCreateTimeout: TimeInterval = 20

  private func newPerson(named name: String) -> IndexedPerson {
    let split = splitPersonName(name)
    var id = personIdentity.randomPersonId()
    while FileManager.default.fileExists(atPath: personFileURL(id).path) {
      id = personIdentity.randomPersonId()
    }
    return IndexedPerson(id: id, firstName: split.firstName, lastName: split.lastName)
  }

  private func personFileURL(_ id: String) -> URL {
    fileStore.repoPath.appendingPathComponent(VaultObjectDirectories.person).appendingPathComponent("\(id).toml")
  }

  private func splitPersonName(_ value: String) -> PersonNameParts {
    let parts = value.trimmingCharacters(in: .whitespacesAndNewlines).split(whereSeparator: { $0.isWhitespace }).map(String.init)
    return PersonNameParts(firstName: parts.first ?? "", lastName: parts.dropFirst().joined(separator: " "))
  }

  /// The current name of the person `id` names, from the owner (nil while unknown).
  private func personDisplayName(forId id: String) -> String? {
    people.displayName(forId: id)
  }

  private func projectDisplayName(forId id: String) -> String? {
    guard !id.isEmpty else { return nil }
    let url = fileStore.repoPath.appendingPathComponent(VaultObjectDirectories.project).appendingPathComponent("\(id).toml")
    guard let text = SurfacedMobileFailure.optional("plugin.paper_editor_view_controller.read_2720", absentIfMissing: true, { try String(contentsOf: url, encoding: .utf8) })else { return nil }
    let displayName = TomlFields.string(CaptureRecordSchemas.Project.Field.name, in: text)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return displayName.isEmpty ? nil : displayName
  }

  private func normalizeLookupText(_ value: String) -> String {
    value
      .folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
      .replacingOccurrences(of: #"[^\p{L}\p{N}_ ]+"#, with: " ", options: .regularExpression)
      .split(separator: " ")
      .joined(separator: " ")
  }

  private func normalizedUrgentValue(_ value: String) -> Bool {
    digitalPageUrgentValue(value)
  }

  private func recognitionTarget(for stroke: PKStroke) -> PaperRecognitionTarget? {
    let ignored: Set<DigitalPaperCellKey> = [.rowType, .create]
    guard let target = recognitionTargetForRealRows(for: stroke),
          !ignored.contains(target.cellKey) else { return nil }
    return PaperRecognitionTarget(rowId: target.rowId, cellKey: target.cellKey)
  }

  private func recognitionTargetForRealRows(for stroke: PKStroke) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    if let target = recognitionTargetForStrokeBounds(stroke) {
      return target
    }
    guard let midpoint = strokeMidpointInPage(stroke) else { return nil }
    return page.rowAndCellForStrokeMidpoint(x: midpoint.x, y: midpoint.y)
  }

  /// Prefix-sum geometry of `page.rows` × `page.tableLayout.columns`.
  private var tableGeometry: DigitalPaperTableGeometry {
    if let cached = tableGeometryCache { return cached }
    let geometry = DigitalPaperTableGeometry(rows: page.rows, tableLayout: page.tableLayout)
    tableGeometryCache = geometry
    return geometry
  }

  /// Largest-overlap cell for the stroke (first wins on ties): a binary
  /// search to the overlapped rows/columns instead of scanning every cell.
  private func recognitionTargetForStrokeBounds(_ stroke: PKStroke) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
    let geometry = tableGeometry
    guard let hit = geometry.bestCell(forStrokeBounds: stroke.renderBounds, excluding: [.rowType, .create]) else { return nil }
    return (geometry.rowIds[hit.rowIndex], hit.cellKey)
  }

  private func isDrawableTableStroke(_ stroke: PKStroke) -> Bool {
    let bounds = stroke.renderBounds
    var xOffset: Double = 0
    for column in page.tableLayout.columns {
      let nextOffset = xOffset + column.width
      defer { xOffset = nextOffset }
      guard page.tableLayout.cellKey(for: column.key) == .rowType else { continue }
      let intersectsTypeColumn = bounds.minX < CGFloat(nextOffset) && bounds.maxX > CGFloat(xOffset)
      guard intersectsTypeColumn else { return true }
      let midpointY = strokeMidpoint(stroke).y
      return page.rowAndCellForStrokeMidpoint(x: (xOffset + nextOffset) / 2, y: Double(midpointY)) == nil
    }
    return true
  }

  private func drawingByRemovingNonDrawableStrokes(_ drawing: PKDrawing) -> PKDrawing? {
    let drawableStrokes = drawing.strokes.filter(isDrawableTableStroke)
    guard drawableStrokes.count != drawing.strokes.count else { return nil }
    return PKDrawing(strokes: drawableStrokes)
  }

  private func headerRecognitionTarget(for stroke: PKStroke) -> PaperRecognitionTarget? {
    let midpoint = strokeMidpoint(stroke)
    guard let cellKey = page.headerCellKey(atX: Double(midpoint.x), totalWidth: Double(max(headerCanvasView.bounds.width, 1))) else {
      return nil
    }
    return PaperRecognitionTarget(rowId: Self.headerTargetRowId, cellKey: cellKey)
  }

  private func strokeRole(_ stroke: PKStroke) -> DigitalPaperStrokeRole {
    let inkType = stroke.ink.inkType.rawValue.lowercased()
    if inkType.contains("marker") || inkType.contains("highlighter") {
      return .highlight
    }
    if inkType.contains("pen") || inkType.contains("pencil") {
      return .text
    }

    let color = stroke.ink.color
    var alpha: CGFloat = 1
    var red: CGFloat = 0
    var green: CGFloat = 0
    var blue: CGFloat = 0
    color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
    if alpha < 0.85 {
      return .highlight
    }
    return .text
  }

  private func isTextStroke(_ stroke: PKStroke) -> Bool {
    strokeRole(stroke) == .text
  }

  private func handwritingCell(for target: PaperRecognitionTarget) -> HandwritingCell? {
    if target.isHeader {
      return page.headerCells[target.cellKey]
    }
    return page.rows.first(where: { $0.id == target.rowId })?.cells[target.cellKey]
  }

  private func strokeMidpointInPage(_ stroke: PKStroke) -> (x: Double, y: Double)? {
    guard let first = stroke.path.first, let last = stroke.path.last else { return nil }
    return (
      Double((first.location.x + last.location.x) / 2),
      Double((first.location.y + last.location.y) / 2)
    )
  }

  /// Memoized (`DigitalPaperStrokeCache`): the drawing-change path asks for
  /// the same strokes' fingerprints several times per event.
  private func strokeFingerprint(_ stroke: PKStroke) -> String {
    strokeCache.fingerprint(for: stroke)
  }

  private func tableCellRect(rowId: String, cellKey: DigitalPaperCellKey) -> CGRect {
    if let rect = tableGeometry.cellRect(rowId: rowId, cellKey: cellKey) {
      return CGRect(x: rect.minX, y: rect.minY, width: max(1, rect.width), height: max(1, rect.height))
    }
    // Unknown row or column: the pre-geometry fallback placement.
    var y: CGFloat = 0
    var height: CGFloat = 1
    for row in page.rows {
      if row.id == rowId {
        height = CGFloat(row.height)
        break
      }
      y += CGFloat(row.height)
    }
    var x: CGFloat = 0
    var width: CGFloat = max(1, canvasView.bounds.width)
    for column in page.tableLayout.columns {
      let columnWidth = CGFloat(column.width)
      if page.tableLayout.cellKey(for: column.key) == cellKey {
        width = columnWidth
        break
      }
      x += columnWidth
    }
    return CGRect(x: x, y: y, width: max(1, width), height: max(1, height))
  }

  private func headerCellRect(_ cellKey: DigitalPaperCellKey) -> CGRect {
    let width = max(headerCanvasView.bounds.width, 1)
    let projectWidth = width * CGFloat(DigitalPaperPage.headerProjectWidthRatio)
    switch cellKey {
    case .project:
      return CGRect(x: 0, y: 0, width: projectWidth, height: max(1, headerCanvasView.bounds.height))
    case .participants:
      return CGRect(x: projectWidth, y: 0, width: max(1, width - projectWidth), height: max(1, headerCanvasView.bounds.height))
    default:
      return CGRect(x: 0, y: 0, width: width, height: max(1, headerCanvasView.bounds.height))
    }
  }

  private func recognitionRect(for target: PaperRecognitionTarget) -> CGRect {
    target.isHeader ? headerCellRect(target.cellKey) : tableCellRect(rowId: target.rowId, cellKey: target.cellKey)
  }

  // MARK: Ink normalization

  private func digitalInkStrokes(from pkDrawing: PKDrawing) -> [DigitalInkStroke] {
    pkDrawing.strokes.map { pkStroke -> DigitalInkStroke in
      let tool: DigitalInkTool
      switch pkStroke.ink.inkType {
      case .pen: tool = .pen
      case .pencil: tool = .pencil
      case .marker: tool = .marker
      default: tool = .pen
      }
      let uiColor = pkStroke.ink.color
      var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
      uiColor.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
      let hex = String(format: "#%02X%02X%02X", Int(red * 255), Int(green * 255), Int(blue * 255))
      let path = pkStroke.path
      let startDate = path.creationDate
      let points = (0..<path.count).map { idx -> DigitalInkPoint in
        let pt = path[idx]
        let ts = startDate.addingTimeInterval(pt.timeOffset)
        return DigitalInkPoint(
          x: Double(pt.location.x),
          y: Double(pt.location.y),
          pressure: Double(pt.force),
          tiltX: Double(cos(pt.azimuth) * cos(pt.altitude)),
          tiltY: Double(sin(pt.azimuth) * cos(pt.altitude)),
          timestamp: ts
        )
      }
      return DigitalInkStroke(strokeId: strokeFingerprint(pkStroke), tool: tool, color: hex, points: points)
    }
  }

  private func buildInkDocument(from pkDrawing: PKDrawing, headerDrawing: PKDrawing) -> DigitalPaperInkDocument {
    let inkStrokes = digitalInkStrokes(from: pkDrawing)
    let headerStrokes = digitalInkStrokes(from: headerDrawing)
    let now = Date()
    let rows = rowsForDocument(strokes: inkStrokes, at: now)
    return DigitalPaperInkDocument(
      paperId: page.id,
      createdAt: page.createdAt,
      updatedAt: now,
      thumbnailPath: DigitalPaperInkDocument.thumbnailPath(paperId: page.id),
      tableLayout: page.tableLayout,
      headerCells: headerCellsForDocument(strokes: headerStrokes, at: now),
      rows: rows
    )
    .compacted()
  }

  private func headerCellsForDocument(strokes: [DigitalInkStroke], at now: Date) -> [DigitalInkCell] {
    let strokesByCell = Dictionary(grouping: strokes) { stroke -> DigitalPaperCellKey in
      guard let first = stroke.points.first, let last = stroke.points.last else { return .project }
      return page.headerCellKey(atX: (first.x + last.x) / 2, totalWidth: Double(max(headerCanvasView.bounds.width, 1))) ?? .project
    }
    return [DigitalPaperCellKey.project, .participants].map { key in
      let cellStrokes = strokesByCell[key] ?? []
      let existing = page.headerCells[key]
      let fallbackText = key == .project ? (page.projectId ?? "") : page.participants.joined(separator: ", ")
      let recognitionStatus = existing?.status ?? .idle
      return DigitalInkCell(
        key: key,
        extractedText: existing?.recognizedText ?? fallbackText,
        generatedText: existing?.generatedText,
        recognitionStatus: recognitionStatus,
        recognitionPhase: existing?.phase,
        recognitionError: existing?.errorMessage,
        strokes: cellStrokes,
        updatedAt: existing?.updatedAt ?? now
      )
    }
  }

  private func rowsForDocument(strokes: [DigitalInkStroke], at now: Date) -> [DigitalInkRow] {
    var offset = 0.0
    let sourceRows = page.rows
    return sourceRows.map { row in
      let start = offset
      offset += row.height
      let rowStrokes = strokes.filter { stroke in
        guard let first = stroke.points.first, let last = stroke.points.last else { return false }
        let midpoint = (first.y + last.y) / 2
        return midpoint >= start && midpoint < offset
      }
      let strokesByCell = Dictionary(grouping: rowStrokes) { stroke -> DigitalPaperCellKey in
        guard let first = stroke.points.first, let last = stroke.points.last else { return .body }
        return page.rowAndCellForStrokeMidpoint(x: (first.x + last.x) / 2, y: (first.y + last.y) / 2)?.cellKey ?? .body
      }
      let dataCells = page.tableLayout.columns.compactMap { column -> DigitalInkCell? in
        guard let key = page.tableLayout.cellKey(for: column.key), key != .create else { return nil }
        let cellStrokes = strokesByCell[key] ?? []
        let existing = row.cells[key]
        let recognitionStatus = existing?.status ?? .idle
        return DigitalInkCell(
          key: key,
          extractedText: key == .rowType ? (row.objectId ?? row.type.rawValue) : row.recognizedValue(for: key),
          generatedText: row.generatedValue(for: key),
          recognitionStatus: recognitionStatus,
          recognitionPhase: existing?.phase,
          recognitionError: existing?.errorMessage,
          strokes: cellStrokes,
          updatedAt: existing?.updatedAt ?? now
        )
      }
      return DigitalInkRow(
        id: row.id,
        type: row.type,
        objectId: row.objectId,
        savedObjectFields: row.savedObjectFields,
        startOffset: start,
        endOffset: offset,
        height: row.height,
        cells: dataCells
      )
    }
  }

  private func rowForOffset(_ y: Double) -> DigitalPaperRow? {
    var offset = 0.0
    let rows = renderedRowsForInfiniteScroll()
    for row in rows {
      offset += row.height
      if y <= offset { return row }
    }
    return rows.last
  }

  private func cellKeyForX(_ x: CGFloat) -> DigitalPaperCellKey? {
    page.tableLayout.cellKey(atX: Double(x))
  }

  @discardableResult
  private func setRecognitionPhase(_ phase: HandwritingRecognitionPhase, for target: PaperRecognitionTarget, version: Date) -> Bool {
    guard !Task.isCancelled, recognitionTargetVersions[target] == version else { return false }
    if target.isHeader {
      guard var cell = page.headerCells[target.cellKey], cell.status == .recognizing else { return false }
      cell.phase = phase
      page.headerCells[target.cellKey] = cell
      updateCanvasContentGeometry()
      return true
    }
    guard let index = page.rows.firstIndex(where: { $0.id == target.rowId }),
          var cell = page.rows[index].cells[target.cellKey],
          cell.status == .recognizing
    else { return false }
    cell.phase = phase
    page.rows[index].cells[target.cellKey] = cell
    updateCanvasContentGeometry()
    return true
  }

  private func applyRecognition(rowId: String?, cellKey: DigitalPaperCellKey, status: HandwritingRecognitionStatus, text: String, generatedText: String? = nil, errorMessage: String?, textStrokeFingerprint: String? = nil) {
    if rowId == nil, [.project, .participants].contains(cellKey) {
      applyHeaderRecognition(cellKey: cellKey, status: status, text: text, generatedText: generatedText, errorMessage: errorMessage, textStrokeFingerprint: textStrokeFingerprint)
      return
    }
    ensureEditableRows()
    let targetRowId = rowId ?? page.rows.first?.id
    guard let targetRowId, let index = page.rows.firstIndex(where: { $0.id == targetRowId }) else { return }
    let update = DigitalPaperRecognitionUpdate(
      rowId: targetRowId,
      cellKey: cellKey,
      status: status,
      text: text,
      generatedText: generatedText,
      errorMessage: errorMessage,
      textStrokeFingerprint: textStrokeFingerprint
    )
    page.rows[index] = page.rows[index].applyingRecognition(update)
    if status == .recognized || status == .error {
      applyGeneratedRecognitionValue(generatedText, rawText: text, cellKey: cellKey, rowIndex: index)
    }
    updateCanvasContentGeometry()
  }

  private func applyHeaderRecognition(cellKey: DigitalPaperCellKey, status: HandwritingRecognitionStatus, text: String, generatedText: String? = nil, errorMessage: String?, textStrokeFingerprint: String? = nil) {
    let existing = page.headerCells[cellKey] ?? HandwritingCell()
    switch status {
    case .recognized:
      page.headerCells[cellKey] = existing.applyingRecognition(text: text, generatedText: generatedText, strokeUpdatedAt: existing.updatedAt, textStrokeFingerprint: textStrokeFingerprint)
    case .error:
      page.headerCells[cellKey] = existing.markingRecognitionFailed(errorMessage ?? "Recognition failed")
    case .idle, .recognizing:
      var cell = existing
      cell.status = status
      cell.phase = status == .recognizing ? cell.phase : nil
      cell.errorMessage = errorMessage
      page.headerCells[cellKey] = cell
    }
    updateCanvasContentGeometry()
  }

  private func applyGeneratedRecognitionValue(_ generatedText: String?, rawText: String, cellKey: DigitalPaperCellKey, rowIndex: Int) {
    let value = (generatedText ?? rawText).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, value != digitalPageNoExtractedTextPlaceholder else {
      if cellKey == .urgent { page.rows[rowIndex].urgent = false }
      if cellKey == .assignee { page.rows[rowIndex].assigneeId = nil }
      if cellKey == .dueDate { page.rows[rowIndex].dueDate = nil }
      return
    }
    switch cellKey {
    case .assignee:
      page.rows[rowIndex].assigneeId = value.hasPrefix(VaultObjectDirectories.idStart("person")) ? value : nil
    case .dueDate:
      if value.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil {
        page.rows[rowIndex].dueDate = value
      } else {
        page.rows[rowIndex].dueDate = nil
      }
    case .urgent:
      page.rows[rowIndex].urgent = value == "Yes" || normalizedUrgentValue(rawText)
    default:
      break
    }
  }

  // MARK: Timer

  /// True when the ink or the rows differ from what the last save (or load) wrote (MB-3).
  private var hasUnsavedInk: Bool {
    digitalPageHasUnsavedInk(
      drawing: canvasView.drawing, baseDrawing: baseDrawing,
      headerDrawing: headerCanvasView.drawing, baseHeaderDrawing: baseHeaderDrawing,
      rows: page.rows, baseRows: baseRows,
      headerCells: page.headerCells, baseHeaderCells: baseHeaderCells
    )
  }

  /// Arms the one-shot autosave: it fires `autosaveInterval` after the last change, so an idle
  /// open page writes nothing (MB-3).
  private func scheduleAutosave() {
    autosaveTimer?.invalidate()
    autosaveTimer = Timer.scheduledTimer(withTimeInterval: Self.autosaveInterval, repeats: false) { [weak self] _ in
      guard let self else { return }
      Task { await self.performSave() }
    }
  }

  private func stopAutosaveTimer() {
    autosaveTimer?.invalidate()
    autosaveTimer = nil
  }

  // MARK: Actions

  @objc private func textEditButtonTapped(_ sender: UIButton) {
    guard mode == .edit else { return }
    guard let entry = textEditButtons.first(where: { $0.value === sender }),
          let target = textEditTargets[entry.key]
    else { return }
    if target.layer == .normalized {
      switch target.cellKey {
      case .assignee:
        showAssigneeChooser(for: target, frame: sender.frame)
        if let button = assigneeChooserButtons[target.rowId] {
          presentPersonChooser(for: target, sourceView: button)
        }
        return
      case .dueDate:
        return
      case .urgent:
        return
      default:
        break
      }
    }
    beginTextEdit(target)
  }

  @objc private func dueDatePickerChanged(_ sender: PaperDueDatePicker) {
    guard mode == .edit, !sender.rowId.isEmpty else { return }
    let target = PaperTextEditTarget(rowId: sender.rowId, cellKey: .dueDate, columnKey: .dueDate, layer: .normalized, originalText: "")
    selectDueDate(sender.date, for: target)
  }

  @objc private func dueDatePlaceholderTapped(_ sender: PaperRowButton) {
    guard mode == .edit, !sender.rowId.isEmpty else { return }
    let target = PaperTextEditTarget(rowId: sender.rowId, cellKey: .dueDate, columnKey: .dueDate, layer: .normalized, originalText: "")
    presentDueDatePicker(for: target)
  }

  @objc private func urgentCheckboxTapped(_ sender: PaperRowButton) {
    guard mode == .edit, !sender.rowId.isEmpty else { return }
    let target = PaperTextEditTarget(rowId: sender.rowId, cellKey: .urgent, columnKey: .urgent, layer: .normalized, originalText: "")
    toggleUrgent(for: target)
  }

  private func showAssigneeChooser(for target: PaperTextEditTarget, frame: CGRect) {
    guard let row = page.rows.first(where: { $0.id == target.rowId }) else { return }
    let button = assigneeChooserButton(for: row)
    button.frame = frame.insetBy(dx: -4, dy: -4)
    button.isHidden = false
    configureAssigneeChooser(button, for: row)
    let closeButton = assigneeChooserCloseButton(for: row.id)
    let closeSize = CGFloat(24)
    closeButton.frame = CGRect(x: button.frame.maxX - closeSize + 4, y: button.frame.minY - closeSize + 4, width: closeSize, height: closeSize)
    closeButton.isHidden = false
    controlLayerView.bringSubviewToFront(button)
    controlLayerView.bringSubviewToFront(closeButton)
  }

  private func hideAssigneeChooser(rowId: String) {
    assigneeChooserButtons[rowId]?.isHidden = true
    assigneeChooserCloseButtons[rowId]?.isHidden = true
  }

  @objc private func assigneeChooserCloseTapped(_ sender: PaperRowButton) {
    hideAssigneeChooser(rowId: sender.rowId)
  }

  private func commitTitleBodyTextView(_ textView: PaperTitleBodyTextView) {
    guard mode == .edit, !textView.rowId.isEmpty else { return }
    guard let row = page.rows.first(where: { $0.id == textView.rowId }) else { return }
    let target = PaperTextEditTarget(
      rowId: row.id,
      cellKey: .title,
      columnKey: .title,
      layer: .normalized,
      originalText: editableStoredText(for: PaperTextEditTarget(rowId: row.id, cellKey: .title, columnKey: .title, layer: .normalized, originalText: ""))
    )
    let text = textView.text ?? ""
    guard text != target.originalText else { return }
    saveEditedNormalizedText(text, for: target)
  }

  private func presentDueDatePicker(for target: PaperTextEditTarget) {
    guard let row = page.rows.first(where: { $0.id == target.rowId }) else { return }
    let picker = UIDatePicker()
    picker.datePickerMode = .date
    picker.preferredDatePickerStyle = .inline
    picker.translatesAutoresizingMaskIntoConstraints = false
    picker.date = dateFromLocalDateKey(normalizedDueDateKey(for: row)) ?? Date()

    let controller = UIViewController()
    controller.view.addSubview(picker)
    NSLayoutConstraint.activate([
      picker.leadingAnchor.constraint(equalTo: controller.view.leadingAnchor),
      picker.trailingAnchor.constraint(equalTo: controller.view.trailingAnchor),
      picker.topAnchor.constraint(equalTo: controller.view.topAnchor),
      picker.bottomAnchor.constraint(equalTo: controller.view.bottomAnchor),
    ])
    controller.preferredContentSize = CGSize(width: 340, height: 360)

    let alert = UIAlertController(title: "Due Date", message: nil, preferredStyle: .alert)
    alert.setValue(controller, forKey: "contentViewController")
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Set", style: .default) { [weak self] _ in
      self?.selectDueDate(picker.date, for: target)
    })
    present(alert, animated: true)
  }

  private func presentPersonChooser(for target: PaperTextEditTarget, sourceView: UIView) {
    Task { @MainActor [weak self, weak sourceView] in
      guard let self, let sourceView else { return }
      // A bounded page of people, read from the owner when the chooser opens (READ-1).
      let answer = await self.people.loadPage()
      self.presentPersonChooser(answer, for: target, sourceView: sourceView)
    }
  }

  private func presentPersonChooser(_ answer: IndexedPeopleAnswer, for target: PaperTextEditTarget, sourceView: UIView) {
    let choices: [IndexedPerson]
    switch answer {
    case .people(let page) where !page.isEmpty:
      choices = page
    case .people:
      let alert = UIAlertController(title: "No People", message: "Add people to the vault before assigning a page row.", preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "OK", style: .default))
      present(alert, animated: true)
      return
    case .unavailable:
      let alert = UIAlertController(title: "People Unavailable", message: "People can't be listed right now. Try again in a moment.", preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "OK", style: .default))
      present(alert, animated: true)
      return
    }
    let alert = UIAlertController(title: "Assignee", message: nil, preferredStyle: .actionSheet)
    for person in choices {
      alert.addAction(UIAlertAction(title: person.displayName, style: .default) { [weak self] _ in
        self?.selectAssignee(person, for: target)
      })
    }
    alert.addAction(UIAlertAction(title: "Clear Assignee", style: .destructive) { [weak self] _ in
      self?.selectAssignee(nil, for: target)
    })
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    if let popover = alert.popoverPresentationController {
      popover.sourceView = sourceView
      popover.sourceRect = sourceView.bounds
    }
    present(alert, animated: true)
  }

  private func selectDueDate(_ date: Date, for target: PaperTextEditTarget) {
    let dueDate = localDateKey(from: date)
    saveManualNormalizedValue(
      dueDate,
      recognizedFallback: dueDate,
      for: target,
      emittedText: digitalPageDueDateDisplayText(dueDate)
    )
  }

  private func selectAssignee(_ person: IndexedPerson?, for target: PaperTextEditTarget) {
    hideAssigneeChooser(rowId: target.rowId)
    saveManualNormalizedValue(
      person?.id ?? "",
      recognizedFallback: person?.displayName ?? "",
      for: target,
      emittedText: person?.displayName ?? ""
    )
  }

  private func toggleUrgent(for target: PaperTextEditTarget) {
    guard let row = page.rows.first(where: { $0.id == target.rowId }) else { return }
    let nextText = normalizedUrgentChecked(for: row) ? "No" : "Yes"
    saveManualNormalizedValue(nextText, recognizedFallback: nextText, for: target, emittedText: nextText)
  }

  private func saveManualNormalizedValue(_ generatedText: String, recognizedFallback: String, for target: PaperTextEditTarget, emittedText: String? = nil) {
    guard let rowIndex = page.rows.firstIndex(where: { $0.id == target.rowId }) else { return }
    let existingRecognized = page.rows[rowIndex].recognizedValue(for: target.cellKey).trimmingCharacters(in: .whitespacesAndNewlines)
    let recognizedText = existingRecognized.isEmpty ? recognizedFallback : existingRecognized
    let normalized = generatedText.trimmingCharacters(in: .whitespacesAndNewlines)
    setManualCell(
      rowIndex: rowIndex,
      cellKey: target.cellKey,
      recognizedText: recognizedText,
      generatedText: normalized.isEmpty ? nil : normalized,
      status: .recognized,
      phase: nil,
      errorMessage: nil
    )
    applyGeneratedRecognitionValue(normalized.isEmpty ? nil : normalized, rawText: normalized.isEmpty ? recognizedText : normalized, cellKey: target.cellKey, rowIndex: rowIndex)
    markRowPayloadEdited(rowId: target.rowId)
    updateCanvasContentGeometry()
    emitRecognitionUpdate(
      target: PaperRecognitionTarget(rowId: target.rowId, cellKey: target.cellKey),
      status: .recognized,
      text: emittedText ?? normalized
    )
    Task { await performSave(final: false, scheduleHTR: false) }
  }

  private func localDateKey(from date: Date) -> String {
    LocalDateKey.string(from: date)
  }

  private func dateFromLocalDateKey(_ value: String) -> Date? {
    LocalDateKey.date(from: value)
  }

  private func beginTextEdit(_ target: PaperTextEditTarget) {
    commitActiveTextEditIfNeeded()
    activeTextEditTarget = target
    let key = textEditButtonKey(for: target)
    let frame = textEditButtons[key]?.frame ?? .zero
    let textView = UITextView(frame: frame.insetBy(dx: -2, dy: -4))
    textView.delegate = self
    textView.text = editableStoredText(for: target)
    textView.font = UIFont.systemFont(ofSize: 16)
    textView.textColor = target.layer == .ocr ? PaperPalette.ocrText : PaperPalette.modelText
    textView.backgroundColor = PaperPalette.mainPaper.withAlphaComponent(0.96)
    textView.layer.borderColor = PaperPalette.activeLine.cgColor
    textView.layer.borderWidth = 1.5
    textView.layer.cornerRadius = 8
    textView.textContainerInset = UIEdgeInsets(top: 6, left: 6, bottom: 6, right: 6)
    textView.autocorrectionType = .yes
    textView.autocapitalizationType = .sentences
    textView.keyboardDismissMode = .interactive
    textView.inputAccessoryView = textEditToolbar()
    activeTextEditView = textView
    controlLayerView.addSubview(textView)
    let closeButton = textEditCloseButton()
    let closeSize = CGFloat(28)
    closeButton.frame = CGRect(x: textView.frame.maxX - closeSize + 5, y: textView.frame.minY - closeSize + 5, width: closeSize, height: closeSize)
    closeButton.isHidden = false
    activeTextEditCloseButton = closeButton
    textEditButtons[key]?.isHidden = true
    controlLayerView.bringSubviewToFront(textView)
    controlLayerView.bringSubviewToFront(closeButton)
    textView.becomeFirstResponder()
  }

  private func textEditCloseButton() -> UIButton {
    if let activeTextEditCloseButton { return activeTextEditCloseButton }
    let button = UIButton(type: .system)
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold, scale: .small)
    var configuration = UIButton.Configuration.filled()
    configuration.image = UIImage(systemName: "xmark", withConfiguration: iconConfig)
    configuration.preferredSymbolConfigurationForImage = iconConfig
    configuration.baseBackgroundColor = PaperPalette.secondaryText.withAlphaComponent(0.20)
    configuration.baseForegroundColor = PaperPalette.inkText
    configuration.contentInsets = .zero
    configuration.cornerStyle = .capsule
    button.configuration = configuration
    button.accessibilityLabel = "Close text editor"
    button.addTarget(self, action: #selector(closeTextEditTapped), for: .touchUpInside)
    controlLayerView.addSubview(button)
    return button
  }

  private func textEditToolbar() -> UIToolbar {
    let toolbar = UIToolbar()
    toolbar.sizeToFit()
    toolbar.items = [
      UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil),
      UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(doneTextEditTapped)),
    ]
    return toolbar
  }

  @objc private func doneTextEditTapped() {
    activeTextEditView?.resignFirstResponder()
  }

  @objc private func closeTextEditTapped() {
    activeTextEditView?.resignFirstResponder()
    commitActiveTextEditIfNeeded()
  }

  private func commitActiveTextEditIfNeeded() {
    guard let target = activeTextEditTarget, let textView = activeTextEditView else { return }
    let text = textView.text ?? ""
    activeTextEditTarget = nil
    activeTextEditView = nil
    activeTextEditCloseButton?.removeFromSuperview()
    activeTextEditCloseButton = nil
    textView.removeFromSuperview()
    guard text != editableStoredText(for: target) else {
      updateCanvasContentGeometry()
      return
    }
    switch target.layer {
    case .ocr:
      saveEditedRecognizedText(text, for: target)
    case .normalized:
      saveEditedNormalizedText(text, for: target)
    }
  }

  private func editableStoredText(for target: PaperTextEditTarget) -> String {
    guard let row = page.rows.first(where: { $0.id == target.rowId }) else {
      return target.originalText
    }
    switch target.layer {
    case .ocr:
      if target.cellKey == .title {
        let title = row.recognizedValue(for: .title).isEmpty ? row.recognizedValue(for: .name) : row.recognizedValue(for: .title)
        let body = row.recognizedValue(for: .body)
        return [title, body]
          .map { row.type == .task ? digitalPageTaskSingleLineText($0) : $0 }
          .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
          .filter { !$0.isEmpty }
          .joined(separator: row.type == .task ? " " : "\n")
      }
      return row.recognizedValue(for: target.cellKey)
    case .normalized:
      if target.cellKey == .title {
        let title = row.generatedValue(for: .title).trimmingCharacters(in: .whitespacesAndNewlines)
        let body = row.generatedValue(for: .body).trimmingCharacters(in: .whitespacesAndNewlines)
        return [title, body].filter { !$0.isEmpty }.joined(separator: "\n")
      }
      return rowPresentation(for: row).generatedText[target.columnKey] ?? row.generatedValue(for: target.cellKey)
    }
  }

  private func saveEditedRecognizedText(_ text: String, for target: PaperTextEditTarget) {
    guard let rowIndex = page.rows.firstIndex(where: { $0.id == target.rowId }) else { return }
    let row = page.rows[rowIndex]
    let recognizedText = normalizedManualText(text, rowType: row.type)
    setManualCell(
      rowIndex: rowIndex,
      cellKey: target.cellKey,
      recognizedText: recognizedText,
      generatedText: nil,
      status: .recognizing,
      phase: .norm,
      errorMessage: nil
    )
    clearCombinedBodyIfNeeded(rowIndex: rowIndex, target: target, layer: .ocr)
    markRowPayloadEdited(rowId: target.rowId)
    updateCanvasContentGeometry()
    let recognitionTarget = PaperRecognitionTarget(rowId: target.rowId, cellKey: target.cellKey)
    let editKey = manualEditVersionKey(for: target)
    let editVersion = UUID()
    manualRecognitionEditVersions[editKey] = editVersion
    Task { [weak self, target, recognitionTarget, recognizedText, editKey, editVersion] in
      guard let self else { return }
      let result = await self.generatedRecognitionResult(for: recognitionTarget, rawText: recognizedText)
      guard self.manualRecognitionEditVersions[editKey] == editVersion else { return }
      guard let rowIndex = self.page.rows.firstIndex(where: { $0.id == target.rowId }) else { return }
      guard self.page.rows[rowIndex].recognizedValue(for: target.cellKey) == recognizedText else { return }
      let finalStatus: HandwritingRecognitionStatus = result.errorMessage == nil ? .recognized : .error
      self.setManualCell(
        rowIndex: rowIndex,
        cellKey: target.cellKey,
        recognizedText: recognizedText,
        generatedText: result.text,
        status: finalStatus,
        phase: nil,
        errorMessage: result.errorMessage
      )
      self.clearCombinedBodyIfNeeded(rowIndex: rowIndex, target: target, layer: .normalized)
      self.applyGeneratedRecognitionValue(result.text, rawText: recognizedText, cellKey: target.cellKey, rowIndex: rowIndex)
      self.markRowPayloadEdited(rowId: target.rowId)
      self.updateCanvasContentGeometry()
      self.emitRecognitionUpdate(
        target: recognitionTarget,
        status: finalStatus,
        text: result.text ?? recognizedText,
        errorMessage: result.errorMessage
      )
      self.manualRecognitionEditVersions[editKey] = nil
      await self.performSave(final: false, scheduleHTR: false)
    }
  }

  private func manualEditVersionKey(for target: PaperTextEditTarget) -> String {
    "\(target.rowId):\(target.cellKey.rawValue):\(target.layer.rawValue)"
  }

  private func saveEditedNormalizedText(_ text: String, for target: PaperTextEditTarget) {
    guard target.cellKey == .assignee else {
      saveEditedNormalizedText(text, generatedText: normalizedGeneratedManualText(text, cellKey: target.cellKey), for: target)
      return
    }
    // Typed assignee text is a choosing moment (KIND-3): the owner's resolver turns it into the
    // person's id; ambiguous, unmatched or unanswered text stays as text, which saves no
    // assignee and shows as unresolved.
    let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    Task { @MainActor [weak self] in
      guard let self else { return }
      let resolvedId = typed.isEmpty ? nil : await self.people.resolve(typed).resolvedId
      self.saveEditedNormalizedText(text, generatedText: resolvedId ?? (typed.isEmpty ? nil : typed), for: target)
      if resolvedId == nil, let rowIndex = self.page.rows.firstIndex(where: { $0.id == target.rowId }) {
        self.page.rows[rowIndex].assigneeId = nil
      }
    }
  }

  private func saveEditedNormalizedText(_ text: String, generatedText: String?, for target: PaperTextEditTarget) {
    guard let rowIndex = page.rows.firstIndex(where: { $0.id == target.rowId }) else { return }
    let row = page.rows[rowIndex]
    let recognizedText = row.recognizedValue(for: target.cellKey)
    setManualCell(
      rowIndex: rowIndex,
      cellKey: target.cellKey,
      recognizedText: recognizedText,
      generatedText: generatedText,
      status: .recognized,
      phase: nil,
      errorMessage: nil
    )
    clearCombinedBodyIfNeeded(rowIndex: rowIndex, target: target, layer: .normalized)
    applyGeneratedRecognitionValue(generatedText, rawText: generatedText ?? recognizedText, cellKey: target.cellKey, rowIndex: rowIndex)
    markRowPayloadEdited(rowId: target.rowId)
    updateCanvasContentGeometry()
    emitRecognitionUpdate(
      target: PaperRecognitionTarget(rowId: target.rowId, cellKey: target.cellKey),
      status: .recognized,
      text: generatedText ?? recognizedText
    )
    Task { await performSave(final: false, scheduleHTR: false) }
  }

  private func setManualCell(
    rowIndex: Int,
    cellKey: DigitalPaperCellKey,
    recognizedText: String,
    generatedText: String?,
    status: HandwritingRecognitionStatus,
    phase: HandwritingRecognitionPhase?,
    errorMessage: String?
  ) {
    let existing = page.rows[rowIndex].cells[cellKey] ?? HandwritingCell()
    let generated = generatedText?.trimmingCharacters(in: .whitespacesAndNewlines)
    page.rows[rowIndex].cells[cellKey] = HandwritingCell(
      renderedImageData: existing.renderedImageData,
      recognizedText: recognizedText.trimmingCharacters(in: .whitespacesAndNewlines),
      generatedText: generated?.isEmpty == true ? nil : generated,
      status: status,
      phase: phase,
      errorMessage: errorMessage,
      updatedAt: existing.updatedAt,
      correctedAt: Date(),
      lastRecognizedStrokeUpdatedAt: existing.lastRecognizedStrokeUpdatedAt,
      lastRecognizedTextStrokeFingerprint: existing.lastRecognizedTextStrokeFingerprint
    )
  }

  private func clearCombinedBodyIfNeeded(rowIndex: Int, target: PaperTextEditTarget, layer: PaperTextLayer) {
    guard target.cellKey == .title else { return }
    guard var bodyCell = page.rows[rowIndex].cells[.body] else { return }
    switch layer {
    case .ocr:
      bodyCell.recognizedText = ""
      bodyCell.generatedText = nil
    case .normalized:
      bodyCell.generatedText = nil
    }
    bodyCell.status = .idle
    bodyCell.phase = nil
    bodyCell.errorMessage = nil
    page.rows[rowIndex].cells[.body] = bodyCell
  }

  private func normalizedManualText(_ text: String, rowType: DigitalPaperRowType) -> String {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return rowType == .task ? digitalPageTaskSingleLineText(trimmed) : trimmed
  }

  private func normalizedGeneratedManualText(_ text: String, cellKey: DigitalPaperCellKey) -> String? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    switch cellKey {
    case .dueDate:
      return digitalPageNormalizeDueDatePhrase(trimmed, currentDate: Date(), calendar: .current).dueDate ?? trimmed
    case .urgent:
      if digitalPageUrgentValue(trimmed) || normalizeLookupText(trimmed) == "yes" { return "Yes" }
      if digitalPageUrgentNoValue(trimmed) || normalizeLookupText(trimmed) == "no" { return "No" }
      return trimmed
    default:
      return trimmed
    }
  }

  @objc private func closeTapped() {
    commitActiveTextEditIfNeeded()
    dismiss(animated: true)
  }

  @objc private func undoTapped() {
    canvasView.undoManager?.undo()
  }

  @objc private func redoTapped() {
    canvasView.undoManager?.redo()
  }

  private func changeRowType(rowId: String, to rowType: DigitalPaperRowType) {
    guard mode == .edit else { return }
    ensureEditableRows()
    guard let editableRow = editableRowIndex(for: rowId, defaultType: rowType) else { return }
    guard editableRow.wasCreated || page.rows[editableRow.index].type != rowType else { return }
    let index = editableRow.index
    page.rows[index].type = rowType
    page.rows[index].objectId = nil
    page.rows[index].savedObjectFields = nil
    pendingCreateRowIds.remove(rowId)
    failedCreateRowIds.remove(rowId)
    rowCreateErrors[rowId] = nil
    if rowType == .task {
      oneLineNoteRowIds.remove(rowId)
    }
    createErrorLabels[rowId]?.isHidden = true
    updateCanvasContentGeometry()
    Task { await performSave(final: false, scheduleHTR: false) }
  }

  private func editableRowIndex(for rowId: String, defaultType: DigitalPaperRowType) -> (index: Int, wasCreated: Bool)? {
    if let index = page.rows.firstIndex(where: { $0.id == rowId }) {
      return (index, false)
    }
    guard rowId.hasPrefix("new_") else { return nil }
    page.rows.append(DigitalPaperRow(id: nextRowId(), type: defaultType, height: defaultNewRowHeight))
    guard let index = page.rows.indices.last else { return nil }
    return (index, true)
  }

  @objc private func createRowTapped(_ sender: UIButton) {
    guard mode == .edit, let rowId = rowId(for: sender) else { return }
    ensureEditableRows()
    guard let row = page.rows.first(where: { $0.id == rowId }) else { return }
    guard rowPayloadValidationError(for: row) == nil else {
      configureCreateButton(sender, for: row)
      return
    }
    // If a create/update is already in flight, queue this request.
    if !pendingCreateRowIds.isEmpty {
      if !pendingCreateRowIds.contains(rowId) && !queuedCreateRowIds.contains(rowId) {
        createQueue.append(rowId)
        queuedCreateRowIds.insert(rowId)
      }
      configureCreateButton(sender, for: row)
      return
    }
    fireCreateRequest(for: row)
  }

  private func fireCreateRequest(for row: DigitalPaperRow) {
    paperDelegate?.paperEditorDidRequestCreate(
      paperId: page.id,
      rowId: row.id,
      rowType: row.type,
      objectId: row.objectId,
      fields: createFields(for: row)
    )
    pendingCreateRowIds.insert(row.id)
    failedCreateRowIds.remove(row.id)
    rowCreateErrors[row.id] = nil
    createErrorLabels[row.id]?.isHidden = true
    refreshCreateButton(rowId: row.id)
  }

  private func processNextQueuedCreate() {
    guard pendingCreateRowIds.isEmpty, !createQueue.isEmpty else { return }
    let nextRowId = createQueue.removeFirst()
    queuedCreateRowIds.remove(nextRowId)
    guard let row = page.rows.first(where: { $0.id == nextRowId }) else {
      processNextQueuedCreate()
      return
    }
    guard rowPayloadValidationError(for: row) == nil else {
      refreshCreateButton(rowId: nextRowId)
      processNextQueuedCreate()
      return
    }
    fireCreateRequest(for: row)
  }

  @objc private func clearRowTapped(_ sender: UIButton) {
    guard mode == .edit, let rowId = rowId(for: sender) else { return }
    clearCells(
      inRow: rowId,
      cellKeys: [.title, .name, .body, .assignee, .dueDate, .urgent],
      removingStrokesWhere: { [weak self] stroke in
        guard let self else { return false }
        return self.rowId(for: stroke, in: self.page.rows) == rowId
      }
    )
  }

  @objc private func clearCellTapped(_ sender: UIButton) {
    guard mode == .edit, let target = clearCellTarget(for: sender) else { return }
    clearCells(
      inRow: target.rowId,
      cellKeys: clearCellKeys(for: target.cellKey),
      removingStrokesWhere: { [weak self] stroke in
        self?.strokeBelongsToCell(stroke, rowId: target.rowId, cellKey: target.cellKey) ?? false
      }
    )
  }

  @objc private func rerunCellRecognitionTapped(_ sender: UIButton) {
    guard mode == .edit, let target = rerunCellTarget(for: sender) else { return }
    forceRecognition(for: PaperRecognitionTarget(rowId: target.rowId, cellKey: target.cellKey))
  }

  @objc private func createAssigneePersonTapped(_ sender: UIButton) {
    guard mode == .edit,
          let target = createAssigneeTarget(for: sender),
          target.cellKey == .assignee,
          let rowIndex = page.rows.firstIndex(where: { $0.id == target.rowId }),
          let name = unresolvedAssigneeName(for: page.rows[rowIndex])
    else { return }
    // One request per row at a time: the row gets the id only when the web layer saved it.
    guard pendingPersonCreates[target.rowId] == nil else { return }
    let person = newPerson(named: name)
    pendingPersonCreates[target.rowId] = PendingPersonCreate(person: person, name: name)
    let split = splitPersonName(name)
    paperDelegate?.paperEditorDidCreatePerson(
      paperId: page.id,
      rowId: target.rowId,
      personId: person.id,
      firstName: split.firstName,
      lastName: split.lastName
    )
    statusLabel.text = "Adding \(person.displayName)…"
    // An answer that never comes (no web layer) must not leave the row waiting.
    let rowId = target.rowId
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.personCreateTimeout) { [weak self] in
      self?.markPersonCreateFailed(rowId: rowId, personId: person.id, errorMessage: "The person could not be saved in time.")
    }
  }

  /// The web layer saved the person this row asked for: only now does the row hold its id
  /// (KIND-3, STORE-4: a row never names a person that was never written).
  func markPersonCreated(rowId: String, personId: String) {
    guard let pending = pendingPersonCreates[rowId], pending.person.id == personId else { return }
    pendingPersonCreates[rowId] = nil
    people.noteCreated(pending.person)
    saveManualNormalizedValue(
      pending.person.id,
      recognizedFallback: pending.name,
      for: PaperTextEditTarget(rowId: rowId, cellKey: .assignee, columnKey: .assignee, layer: .normalized, originalText: pending.name),
      emittedText: pending.person.displayName
    )
    statusLabel.text = "Added \(pending.person.displayName)"
  }

  /// The person this row asked for could not be saved: the row keeps its text (it still offers
  /// "Add person") and the failure is shown.
  func markPersonCreateFailed(rowId: String, personId: String, errorMessage: String?) {
    guard let pending = pendingPersonCreates[rowId], pending.person.id == personId else { return }
    pendingPersonCreates[rowId] = nil
    let message = (errorMessage ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    statusLabel.text = "Couldn't add \(pending.person.displayName)" + (message.isEmpty ? "" : ": \(message)")
    updateCanvasContentGeometry()
  }

  @objc private func titleBodySourceTapped(_ sender: UIButton) {
    guard mode == .edit, let rowId = rowId(for: sender) else { return }
    titleBodySourceByRowId[rowId] = titleOcrSourceButtons[rowId] === sender ? .ocr : .model
    markRowPayloadEdited(rowId: rowId)
    updateCanvasContentGeometry()
  }

  @objc private func noteOneLineTapped(_ sender: UIButton) {
    guard mode == .edit, let rowId = rowId(for: sender) else { return }
    if oneLineNoteRowIds.contains(rowId) {
      oneLineNoteRowIds.remove(rowId)
    } else {
      oneLineNoteRowIds.insert(rowId)
    }
    markRowPayloadEdited(rowId: rowId)
    updateCanvasContentGeometry()
  }

  private func createFields(for row: DigitalPaperRow) -> [String: String] {
    page.createPayloadFields(
      for: row,
      titleBodySource: titleBodySource(for: row.id),
      forceSingleLineTitleBody: row.type == .note && oneLineNoteRowIds.contains(row.id)
    )
  }

  private func comparableObjectFields(_ fields: [String: String], rowType: DigitalPaperRowType) -> [String: String] {
    func clean(_ key: String) -> String {
      (fields[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }
    var comparable: [String: String] = [
      "title": clean("title"),
      "body": clean("body"),
    ]
    if rowType == .task {
      comparable["assignee"] = clean("assignee")
      comparable["dueDate"] = clean("dueDate")
      comparable["urgent"] = clean("urgent") == "true" ? "true" : ""
    }
    return comparable.filter { !$0.value.isEmpty }
  }

  private func hasObjectFieldChanges(currentFields: [String: String], savedFields: [String: String]?, rowType: DigitalPaperRowType) -> Bool {
    guard let savedFields else { return true }
    return comparableObjectFields(currentFields, rowType: rowType) != comparableObjectFields(savedFields, rowType: rowType)
  }

  private func initializeSavedObjectFieldBaselines() {
    for index in page.rows.indices where page.rows[index].objectId != nil {
      let row = page.rows[index]
      if row.savedObjectFields == nil {
        page.rows[index].savedObjectFields = createFields(for: row)
      }
      savedCreateOptionsByRowId[row.id] = createOptions(for: row)
    }
  }

  private func markRowPayloadEdited(rowId: String) {
    pendingCreateRowIds.remove(rowId)
    failedCreateRowIds.remove(rowId)
    rowCreateErrors[rowId] = nil
    createErrorLabels[rowId]?.isHidden = true
    processNextQueuedCreate()
    refreshCreateButton(rowId: rowId)
  }

  private func refreshCreateButton(rowId: String) {
    guard let button = createButtons[rowId],
          let row = page.rows.first(where: { $0.id == rowId })
    else { return }
    configureCreateButton(button, for: row)
    updateSaveAllBarItem()
  }

  private func updateSaveAllBarItem() {
    saveAllBarItem?.isEnabled = page.rows.contains { rowCanSave($0) }
  }

  @objc private func saveAllTapped() {
    for row in page.rows {
      guard rowCanSave(row) else { continue }
      if pendingCreateRowIds.isEmpty && createQueue.isEmpty {
        fireCreateRequest(for: row)
      } else if !pendingCreateRowIds.contains(row.id) && !queuedCreateRowIds.contains(row.id) {
        createQueue.append(row.id)
        queuedCreateRowIds.insert(row.id)
        refreshCreateButton(rowId: row.id)
      }
    }
    updateSaveAllBarItem()
  }

  @objc private func rowResizePanned(_ gesture: UIPanGestureRecognizer) {
    guard mode == .edit else { return }
    let point = gesture.location(in: canvasView)
    if gesture.state == .began {
      setActiveResizeTarget(resizeTarget(at: point, tolerance: resizeHitTolerance))
    }
    guard let resizeTarget = activeResizeTarget else { return }
    let translation = gesture.translation(in: canvasView)
    if gesture.state == .changed || gesture.state == .ended {
      switch resizeTarget {
      case .row(let index):
        ensureEditableRows()
        ensureEditableRows(throughVisibleRowIndex: index)
        guard index < page.rows.count else { return }
        let rowsBeforeResize = page.rows
        let current = page.rows[index]
        let delta = max(minimumRowHeight, current.height + Double(translation.y)) - current.height
        page.rows[index] = current.resizing(to: current.height + delta)
        adjustDrawingStrokesForRowResize(resizedRowId: current.id, rowIndex: index, rowsBeforeResize: rowsBeforeResize, delta: CGFloat(delta))
      case .bottomPlaceholder:
        bottomPlaceholderRowHeight = max(minimumRowHeight, bottomPlaceholderRowHeight + Double(translation.y))
      }
      gesture.setTranslation(.zero, in: canvasView)
      updateCanvasContentGeometry()
      if gesture.state == .ended {
        setActiveResizeTarget(nil)
        if case .row = resizeTarget {
          Task { await performSave(final: false, scheduleHTR: false) }
        }
      }
    } else if gesture.state == .cancelled || gesture.state == .failed {
      setActiveResizeTarget(nil)
    }
  }

  private func setActiveResizeTarget(_ target: ResizeTarget?) {
    activeResizeTarget = target
    tableGridView.highlightedRowBorderIndex = target?.rowBorderIndex
    tableGridView.highlightedColumnBorderIndex = nil
    columnHeaderView.highlightedColumnBorderIndex = nil
    tableGridView.setNeedsDisplay()
    columnHeaderView.setNeedsDisplay()
  }

  private func resizeTarget(at point: CGPoint, tolerance: CGFloat) -> ResizeTarget? {
    if let row = tableGridView.nearestRowBorder(toY: point.y, tolerance: tolerance) {
      guard let target = rowResizePolicy.target(forRenderedRowBorderIndex: row.index, realRowCount: page.rows.count) else {
        return nil
      }
      switch target {
      case .realRow(let index):
        return .row(index: index)
      case .bottomPlaceholder:
        return .bottomPlaceholder(renderedBorderIndex: row.index)
      }
    }
    return nil
  }

  private func adjustDrawingStrokesForRowResize(resizedRowId: String, rowIndex: Int, rowsBeforeResize: [DigitalPaperRow], delta: CGFloat) {
    guard abs(delta) > 0.001 else { return }
    guard rowIndex < page.rows.count else { return }
    let rowIdsBelowResizedBorder = Set(rowsBeforeResize.dropFirst(rowIndex + 1).map(\.id))
    let rowTop = page.rows.prefix(rowIndex).reduce(CGFloat(0)) { $0 + CGFloat($1.height) }
    let rowBottom = rowTop + CGFloat(page.rows[rowIndex].height)
    let bottomInset = CGFloat(4)
    let shrinkTransforms = rowShrinkCompanionTransforms(
      resizedRowId: resizedRowId,
      rowsBeforeResize: rowsBeforeResize,
      rowBottom: rowBottom,
      bottomInset: bottomInset,
      delta: delta
    )
    translateDrawingStrokes { stroke in
      guard let originalRowId = rowId(for: stroke, in: rowsBeforeResize) else { return nil }
      if rowIdsBelowResizedBorder.contains(originalRowId) {
        return CGAffineTransform(translationX: 0, y: delta)
      }
      guard originalRowId == resizedRowId else { return nil }
      return shrinkTransforms[strokeFingerprint(stroke)]
    }
  }

  private func rowShrinkCompanionTransforms(
    resizedRowId: String,
    rowsBeforeResize: [DigitalPaperRow],
    rowBottom: CGFloat,
    bottomInset: CGFloat,
    delta: CGFloat
  ) -> [String: CGAffineTransform] {
    guard delta < 0 else { return [:] }
    let candidates = canvasView.drawing.strokes.compactMap { stroke -> RowResizeStrokeInfo? in
      guard rowId(for: stroke, in: rowsBeforeResize) == resizedRowId,
            let cellKey = cellKey(for: stroke, rowId: resizedRowId, in: rowsBeforeResize)
      else { return nil }
      return RowResizeStrokeInfo(
        fingerprint: strokeFingerprint(stroke),
        cellKey: cellKey,
        bounds: stroke.renderBounds,
        overflow: stroke.renderBounds.maxY - (rowBottom - bottomInset)
      )
    }
    let seeds = candidates.filter { $0.overflow > 0.001 }
    guard !seeds.isEmpty else { return [:] }

    let companionDistance = CGFloat(18)
    var transforms: [String: CGAffineTransform] = [:]
    for candidate in candidates {
      let matchingSeedOverflows = seeds.compactMap { seed -> CGFloat? in
        guard seed.cellKey == candidate.cellKey else { return nil }
        if seed.fingerprint == candidate.fingerprint || strokeBounds(seed.bounds, areCloseTo: candidate.bounds, distance: companionDistance) {
          return seed.overflow
        }
        return nil
      }
      guard let overflow = matchingSeedOverflows.max(), overflow > 0.001 else { continue }
      transforms[candidate.fingerprint] = CGAffineTransform(translationX: 0, y: -overflow)
    }
    return transforms
  }

  private func strokeBounds(_ lhs: CGRect, areCloseTo rhs: CGRect, distance: CGFloat) -> Bool {
    lhs.insetBy(dx: -distance, dy: -distance).intersects(rhs)
  }

  private func rowHasInk(_ rowId: String) -> Bool {
    canvasView.drawing.strokes.contains { stroke in
      self.rowId(for: stroke, in: page.rows) == rowId
    }
  }

  private func strokeBelongsToCell(_ stroke: PKStroke, rowId: String, cellKey: DigitalPaperCellKey) -> Bool {
    let midpoint = strokeMidpoint(stroke)
    guard let target = page.rowAndCellForStrokeMidpoint(x: Double(midpoint.x), y: Double(midpoint.y)) else { return false }
    return target.rowId == rowId && target.cellKey == cellKey
  }

  private func clearCellKeys(for cellKey: DigitalPaperCellKey) -> [DigitalPaperCellKey] {
    cellKey == .title ? [.title, .name] : [cellKey]
  }

  private func clearRecognitionState(for target: PaperRecognitionTarget) {
    recognitionTasks[target]?.cancel()
    finishRecognitionTarget(target)
  }

  private func clearCells(
    inRow rowId: String,
    cellKeys: [DigitalPaperCellKey],
    removingStrokesWhere shouldRemoveStroke: (PKStroke) -> Bool
  ) {
    ensureEditableRows()
    guard let rowIndex = page.rows.firstIndex(where: { $0.id == rowId }) else { return }
    let remainingStrokes = canvasView.drawing.strokes.filter { stroke in
      !shouldRemoveStroke(stroke)
    }
    let nextDrawing = PKDrawing(strokes: remainingStrokes)
    canvasView.drawing = nextDrawing
    drawing = nextDrawing
    knownStrokeFingerprints = Set(nextDrawing.strokes.map(strokeFingerprint))

    var clearedCellKeys: [DigitalPaperCellKey] = []
    for key in cellKeys where !clearedCellKeys.contains(key) {
      clearedCellKeys.append(key)
      page.rows[rowIndex] = page.rows[rowIndex].clearingCell(key)
      let target = PaperRecognitionTarget(rowId: rowId, cellKey: key)
      clearRecognitionState(for: target)
      emitRecognitionUpdate(target: target, status: .idle)
    }

    markRowPayloadEdited(rowId: rowId)
    updateCanvasContentGeometry()
    Task { await performSave(final: false, scheduleHTR: false) }
  }

  private func rowId(for stroke: PKStroke, in rows: [DigitalPaperRow]) -> String? {
    let midpoint = strokeMidpoint(stroke)
    var offset: CGFloat = 0
    for row in rows {
      offset += CGFloat(row.height)
      if midpoint.y <= offset { return row.id }
    }
    return rows.last?.id
  }

  private func cellKey(for stroke: PKStroke, rowId: String, in rows: [DigitalPaperRow]) -> DigitalPaperCellKey? {
    let strokeBounds = stroke.renderBounds.insetBy(dx: -2, dy: -2)
    var rowY: CGFloat = 0
    var targetRowFrame: CGRect?
    for row in rows {
      let rowHeight = CGFloat(row.height)
      defer { rowY += rowHeight }
      guard row.id == rowId else { continue }
      targetRowFrame = CGRect(x: 0, y: rowY, width: CGFloat(page.tableLayout.totalWidth), height: rowHeight)
      break
    }
    guard let targetRowFrame else { return nil }

    var bestCellKey: DigitalPaperCellKey?
    var bestArea: CGFloat = 0
    var columnX: CGFloat = 0
    for column in page.tableLayout.columns {
      let columnWidth = CGFloat(column.width)
      defer { columnX += columnWidth }
      guard let cellKey = page.tableLayout.cellKey(for: column.key) else { continue }
      let cellRect = CGRect(x: columnX, y: targetRowFrame.minY, width: columnWidth, height: targetRowFrame.height)
      let intersection = strokeBounds.intersection(cellRect)
      guard !intersection.isNull, !intersection.isEmpty else { continue }
      let area = intersection.width * intersection.height
      if area > bestArea {
        bestArea = area
        bestCellKey = cellKey
      }
    }
    if let bestCellKey {
      return bestCellKey
    }

    let midpoint = strokeMidpoint(stroke)
    guard targetRowFrame.contains(midpoint) else { return nil }
    var xOffset: CGFloat = 0
    for column in page.tableLayout.columns {
      let nextOffset = xOffset + CGFloat(column.width)
      defer { xOffset = nextOffset }
      guard midpoint.x >= xOffset, midpoint.x <= nextOffset else { continue }
      return page.tableLayout.cellKey(for: column.key)
    }
    return nil
  }

  private func translateDrawingStrokes(_ transformFor: (PKStroke) -> CGAffineTransform?) {
    let transformedStrokes = canvasView.drawing.strokes.map { stroke in
      guard let transform = transformFor(stroke) else { return stroke }
      var next = stroke
      next.transform = stroke.transform.concatenating(transform)
      return next
    }
    let nextDrawing = PKDrawing(strokes: transformedStrokes)
    let nextFingerprints = Set(nextDrawing.strokes.map(strokeFingerprint))
    rowResizeDrawingFingerprints = nextFingerprints
    canvasView.drawing = nextDrawing
    drawing = nextDrawing
    knownStrokeFingerprints = nextFingerprints
  }

  private func strokeMidpoint(_ stroke: PKStroke) -> CGPoint {
    guard let first = stroke.path.first, let last = stroke.path.last else {
      return CGPoint(x: stroke.renderBounds.midX, y: stroke.renderBounds.midY)
    }
    let midpoint = CGPoint(x: (first.location.x + last.location.x) / 2, y: (first.location.y + last.location.y) / 2)
    return midpoint.applying(stroke.transform)
  }

  private func highlightResizeTargetIfAvailable(at point: CGPoint) {
    setActiveResizeTarget(resizeTarget(at: point, tolerance: resizeHitTolerance))
  }

  @discardableResult
  private func ensureEditableRows(coveringY targetY: Double? = nil) -> Bool {
    var changed = false
    if page.rows.isEmpty {
      page.rows = [DigitalPaperRow(id: "row_1", type: .task, height: defaultNewRowHeight)]
      changed = true
    }
    if let targetY {
      var coveredHeight = page.rows.reduce(0.0) { $0 + $1.height }
      var guardCount = 0
      while targetY >= coveredHeight, guardCount < 100 {
        page.rows.append(DigitalPaperRow(id: nextRowId(), type: .task, height: defaultNewRowHeight))
        coveredHeight += defaultNewRowHeight
        guardCount += 1
        changed = true
      }
    }
    return changed
  }

  @discardableResult
  private func ensureEditableRows(throughVisibleRowIndex targetIndex: Int) -> Bool {
    var changed = ensureEditableRows()
    var guardCount = 0
    while page.rows.count <= targetIndex, guardCount < 100 {
      page.rows.append(DigitalPaperRow(id: nextRowId(), type: .task, height: defaultNewRowHeight))
      guardCount += 1
      changed = true
    }
    return changed
  }

  private func nextRowId() -> String {
    var index = page.rows.count + 1
    let existingIds = Set(page.rows.map(\.id))
    while existingIds.contains("row_\(index)") {
      index += 1
    }
    return "row_\(index)"
  }

  @objc private func checkpointForLifecycle() {
    Task { await performSave(final: false, scheduleHTR: false) }
  }

  func markRowCreated(rowId: String, objectId: String, savedObjectFields: [String: String]? = nil) {
    ensureEditableRows()
    guard let index = page.rows.firstIndex(where: { $0.id == rowId }) else { return }
    pendingCreateRowIds.remove(rowId)
    failedCreateRowIds.remove(rowId)
    rowCreateErrors[rowId] = nil
    createErrorLabels[rowId]?.isHidden = true
    page.rows[index].objectId = objectId
    page.rows[index].savedObjectFields = savedObjectFields ?? createFields(for: page.rows[index])
    savedCreateOptionsByRowId[rowId] = createOptions(for: page.rows[index])
    processNextQueuedCreate()
    updateCanvasContentGeometry()
    Task { await performSave(final: false, scheduleHTR: false) }
  }

  func markRowCreateFailed(rowId: String, errorMessage: String? = nil) {
    pendingCreateRowIds.remove(rowId)
    failedCreateRowIds.insert(rowId)
    processNextQueuedCreate()
    let trimmedMessage = (errorMessage ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    rowCreateErrors[rowId] = trimmedMessage.isEmpty ? "Unable to add or update row." : trimmedMessage
    guard let row = page.rows.first(where: { $0.id == rowId }) else {
      updateCanvasContentGeometry()
      return
    }
    if let button = createButtons[rowId] {
      configureCreateButton(button, for: row)
    }
    updateCanvasContentGeometry()
  }
}

// MARK: - PKCanvasViewDelegate

extension PaperEditorViewController: PKCanvasViewDelegate {
  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard scrollView === canvasView else { return }
    columnHeaderView.contentOffsetX = scrollView.contentOffset.x
    updateHeaderScrollAffordance()
    columnHeaderView.setNeedsDisplay()
  }

  func canvasViewDrawingDidChange(_ canvas: PKCanvasView) {
    // A merge from disk sets both canvases itself (`adoptDiskInk`).
    guard !isApplyingDiskInk else { return }
    if canvas === headerCanvasView {
      headerCanvasViewDrawingDidChange(canvas)
      return
    }
    let previousDrawing = drawing
    // Only compute the full fingerprint set when one of the early-return
    // paths actually needs it. The common drawing path skips this — markDirtyCells
    // below computes it exactly once and reuses across collectDirty + cache.
    if let rowResizeFingerprints = rowResizeDrawingFingerprints {
      let currentFingerprints = Set(canvas.drawing.strokes.map(strokeFingerprint))
      if rowResizeFingerprints == currentFingerprints {
        drawing = canvas.drawing
        knownStrokeFingerprints = currentFingerprints
        rowResizeDrawingFingerprints = nil
        // Strokes were translated by the row resize handler — fingerprints
        // changed even though the diff matches the expected post-resize set.
        // The caller (the gesture handler) will also fire
        // updateCanvasContentGeometry which detects the height delta and
        // rebuilds; rebuild here too to keep the index correct in the
        // (unlikely) case those orderings diverge.
        rebuildStrokeTargetIndex(header: false)
        return
      }
      rowResizeDrawingFingerprints = nil
    }
    if isApplyingVectorEraseNormalization {
      drawing = canvas.drawing
      // Keep knownStrokeFingerprints in sync so the next event's
      // markDirtyCells can reuse it as previousFingerprints.
      knownStrokeFingerprints = Set(canvas.drawing.strokes.map(strokeFingerprint))
      isApplyingVectorEraseNormalization = false
      // Partial-erase normalization removed strokes outside the markDirtyCells
      // path; resync the index with the live drawing.
      rebuildStrokeTargetIndex(header: false)
      return
    }
    if isFilteringNonDrawableStrokes {
      drawing = canvas.drawing
      knownStrokeFingerprints = Set(canvas.drawing.strokes.map(strokeFingerprint))
      isFilteringNonDrawableStrokes = false
      // Non-drawable strokes were dropped outside the markDirtyCells path;
      // resync the index.
      rebuildStrokeTargetIndex(header: false)
      return
    }
    normalizeEraserTool()
    var nextDrawing = canvas.drawing
    if mode == .edit,
       let filteredDrawing = drawingByRemovingNonDrawableStrokes(nextDrawing) {
      nextDrawing = filteredDrawing
      isFilteringNonDrawableStrokes = true
      canvas.drawing = filteredDrawing
    }
    if mode == .edit,
       isUsingEraserTool(),
       let normalizedDrawing = drawingByRemovingPartiallyErasedStrokes(previous: drawing, proposed: nextDrawing) {
      nextDrawing = normalizedDrawing
      isApplyingVectorEraseNormalization = true
      canvas.drawing = normalizedDrawing
    }
    drawing = nextDrawing
    if mode == .edit {
      markDirtyCells(previous: previousDrawing, current: nextDrawing)
    } else {
      knownStrokeFingerprints = Set(nextDrawing.strokes.map(strokeFingerprint))
    }
    strokeCache.trim(liveStrokeCount: nextDrawing.strokes.count + (headerCanvasView?.drawing.strokes.count ?? 0))
    scheduleAutosave()
    if canvasView.contentOffset.y + canvasView.bounds.height > canvasView.contentSize.height - 600 {
      contentHeight += 1200
      canvasView.contentSize.height = contentHeight
      tableGridView.frame.size.height = contentHeight
      tableGridView.setNeedsDisplay()
    }
  }

  private func headerCanvasViewDrawingDidChange(_ canvas: PKCanvasView) {
    let previousDrawing = headerDrawing
    if isApplyingVectorEraseNormalization {
      headerDrawing = canvas.drawing
      isApplyingVectorEraseNormalization = false
      return
    }
    normalizeEraserTool()
    var nextDrawing = canvas.drawing
    if mode == .edit,
       isUsingEraserTool(),
       let normalizedDrawing = drawingByRemovingPartiallyErasedStrokes(previous: headerDrawing, proposed: nextDrawing) {
      nextDrawing = normalizedDrawing
      isApplyingVectorEraseNormalization = true
      canvas.drawing = normalizedDrawing
    }
    headerDrawing = nextDrawing
    if mode == .edit {
      markDirtyHeaderCells(previous: previousDrawing, current: nextDrawing)
    }
    scheduleAutosave()
  }

  private func isUsingEraserTool() -> Bool {
    activeCanvasTool is PKEraserTool
  }

  private func drawingByRemovingPartiallyErasedStrokes(previous: PKDrawing, proposed: PKDrawing) -> PKDrawing? {
    let proposedFingerprints = Set(proposed.strokes.map(strokeFingerprint))
    let previousFingerprints = Set(previous.strokes.map(strokeFingerprint))
    let changedPreviousStrokes = previous.strokes.filter { !proposedFingerprints.contains(strokeFingerprint($0)) }
    guard !changedPreviousStrokes.isEmpty else { return nil }

    let erasedBounds = changedPreviousStrokes
      .map { $0.renderBounds.insetBy(dx: -8, dy: -8) }
      .filter { !$0.isEmpty && !$0.isNull }
    guard !erasedBounds.isEmpty else { return nil }

    let keptStrokes = proposed.strokes.filter { stroke in
      let fingerprint = strokeFingerprint(stroke)
      if previousFingerprints.contains(fingerprint) { return true }
      return !erasedBounds.contains { $0.intersects(stroke.renderBounds) }
    }
    guard keptStrokes.count != proposed.strokes.count else { return nil }
    return PKDrawing(strokes: keptStrokes)
  }
}

extension PaperEditorViewController: PKToolPickerObserver {
  func toolPickerSelectedToolItemDidChange(_ toolPicker: PKToolPicker) {
    syncSelectedToolBetweenCanvases()
  }

  func toolPickerSelectedToolDidChange(_ toolPicker: PKToolPicker) {
    syncSelectedToolBetweenCanvases()
  }

  private func syncSelectedToolBetweenCanvases() {
    if headerCanvasView?.isFirstResponder == true {
      canvasView.tool = headerCanvasView.tool
    } else {
      headerCanvasView.tool = canvasView.tool
    }
    normalizeEraserTool()
  }
}

extension PaperEditorViewController: UIGestureRecognizerDelegate {
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard touch.type != .pencil else { return false }
    highlightResizeTargetIfAvailable(at: touch.location(in: canvasView))
    return activeResizeTarget != nil
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    let point = gestureRecognizer.location(in: canvasView)
    highlightResizeTargetIfAvailable(at: point)
    return activeResizeTarget != nil
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
    false
  }
}

extension PaperEditorViewController: UITextViewDelegate {
  nonisolated func textViewDidChange(_ textView: UITextView) {
    Task { @MainActor [weak self] in
      guard self?.activeTextEditView !== textView,
            let titleBodyTextView = textView as? PaperTitleBodyTextView
      else { return }
      self?.commitTitleBodyTextView(titleBodyTextView)
    }
  }

  nonisolated func textViewDidEndEditing(_ textView: UITextView) {
    Task { @MainActor [weak self] in
      if self?.activeTextEditView === textView {
        self?.commitActiveTextEditIfNeeded()
        return
      }
      if let titleBodyTextView = textView as? PaperTitleBodyTextView {
        self?.commitTitleBodyTextView(titleBodyTextView)
      }
    }
  }
}

private final class PaperTitleBodyTextView: UITextView {
  var rowId: String = ""
}

private final class PaperDueDatePicker: UIDatePicker {
  var rowId: String = ""
}

private final class PaperRowButton: UIButton {
  var rowId: String = ""
}

private struct PaperTableRow {
  var id: String
  var type: DigitalPaperRowType
  var height: CGFloat
  var cellText: [PaperColumnKey: String]
  var cellGeneratedText: [PaperColumnKey: String]
  var cellStatuses: [DigitalPaperCellKey: HandwritingRecognitionStatus]
  var cellPhases: [DigitalPaperCellKey: HandwritingRecognitionPhase?]
  var cellErrors: [DigitalPaperCellKey: String]
  var createErrorMessage: String
  var showsTitleBodySourceControls: Bool
  var isCreated: Bool
}

private struct PaperCellTextLayout {
  static let extractedFont = UIFont.systemFont(ofSize: 14)
  static let normalizedFont = UIFont.systemFont(ofSize: 14, weight: .semibold)

  var extractedRect: CGRect?
  var normalizedRect: CGRect?

  static func layout(
    extractedText: String,
    normalizedText: String,
    rowHeight: CGFloat,
    cellRect: CGRect,
    columnKey: PaperColumnKey,
    showsTitleBodySourceControls: Bool,
    statusReservedHeight: CGFloat
  ) -> PaperCellTextLayout {
    let checkboxReservedWidth: CGFloat = columnKey == .title && showsTitleBodySourceControls ? 26 : 0
    let textX = cellRect.minX + 8 + checkboxReservedWidth
    let textWidth = max(1, cellRect.width - 16 - checkboxReservedWidth)
    let bottomMargin: CGFloat = 4
    let gap: CGFloat = normalizedText.isEmpty || extractedText.isEmpty ? 0 : extractedToNormalizedGap(for: columnKey)
    let normalizedHeight = measuredTextHeight(
      normalizedText,
      width: textWidth,
      font: normalizedFont,
      maximum: max(normalizedFont.lineHeight, rowHeight / 2)
    )
    let availableExtractedHeight = max(extractedFont.lineHeight, rowHeight - normalizedHeight - gap - 10)
    let extractedHeight = measuredTextHeight(
      extractedText,
      width: textWidth,
      font: extractedFont,
      maximum: availableExtractedHeight
    )
    var cursorY = cellRect.maxY - bottomMargin
    var normalizedRect: CGRect?
    var extractedRect: CGRect?
    if !normalizedText.isEmpty {
      cursorY -= normalizedHeight
      normalizedRect = CGRect(x: textX, y: cursorY, width: textWidth, height: normalizedHeight)
      cursorY -= gap
    }
    if !extractedText.isEmpty {
      cursorY -= extractedHeight
      extractedRect = CGRect(
        x: textX,
        y: max(cellRect.minY + statusReservedHeight, cursorY),
        width: textWidth,
        height: extractedHeight
      )
    }
    return PaperCellTextLayout(extractedRect: extractedRect, normalizedRect: normalizedRect)
  }

  private static func measuredTextHeight(_ text: String, width: CGFloat, font: UIFont, maximum: CGFloat) -> CGFloat {
    guard !text.isEmpty else { return 0 }
    let measuredHeight = ceil((text as NSString).boundingRect(
      with: CGSize(width: width, height: maximum),
      options: [.usesLineFragmentOrigin, .usesFontLeading],
      attributes: [.font: font],
      context: nil
    ).height)
    return min(max(font.lineHeight, measuredHeight), maximum)
  }

  private static func extractedToNormalizedGap(for columnKey: PaperColumnKey) -> CGFloat {
    switch columnKey {
    case .assignee, .dueDate, .urgent:
      return 24
    default:
      return 3
    }
  }
}

private func recognitionPhaseLabel(_ phase: HandwritingRecognitionPhase?) -> String {
  switch phase {
  case .normWait:
    return "Norm wait"
  case .norm:
    return "Norm"
  case .htrWait:
    return "HTR wait"
  case .htr, nil:
    return "HTR"
  }
}

private func recognitionErrorLabel(for cellKey: DigitalPaperCellKey) -> String {
  switch cellKey {
  case .assignee, .dueDate, .urgent:
    return "Norm error"
  default:
    return "HTR error"
  }
}

private final class PaperInkCanvasView: PKCanvasView {
  var onInkTouchActivityChanged: ((PaperInkCanvasView, Bool) -> Void)?
  private var activeTouchCount = 0

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    activeTouchCount += touches.count
    onInkTouchActivityChanged?(self, true)
    super.touchesBegan(touches, with: event)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    activeTouchCount = max(0, activeTouchCount - touches.count)
    super.touchesEnded(touches, with: event)
    if activeTouchCount == 0 {
      onInkTouchActivityChanged?(self, false)
    }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    activeTouchCount = max(0, activeTouchCount - touches.count)
    super.touchesCancelled(touches, with: event)
    if activeTouchCount == 0 {
      onInkTouchActivityChanged?(self, false)
    }
  }
}

private final class PaperEditorControlLayerView: UIView {
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hitView = super.hitTest(point, with: event)
    return hitView === self ? nil : hitView
  }
}

private final class PaperRowTypeSegmentedControl: UIControl {
  var rowType: DigitalPaperRowType = .task {
    didSet {
      guard oldValue != rowType else { return }
      setNeedsDisplay()
    }
  }

  var onChange: ((DigitalPaperRowType) -> Void)?

  override var isEnabled: Bool {
    didSet { setNeedsDisplay() }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = PaperPalette.mainPaper
    isOpaque = true
    isAccessibilityElement = true
    accessibilityTraits = [.button]
  }

  @available(*, unavailable, message: "Use init(frame:)")
  required init?(coder: NSCoder) {
    fatalError("not supported")
  }

  override func draw(_ rect: CGRect) {
    guard rect.width > 0, rect.height > 0 else { return }
    let bounds = rect.insetBy(dx: 0.5, dy: 0.5)
    let path = UIBezierPath(roundedRect: bounds, cornerRadius: 10)
    PaperPalette.segmentedBackground.setFill()
    path.fill()
    PaperPalette.segmentedBorder.setStroke()
    path.lineWidth = 1
    path.stroke()

    let taskRect = CGRect(x: bounds.minX + 2, y: bounds.minY + 2, width: bounds.width - 4, height: (bounds.height - 5) / 2)
    let noteRect = CGRect(x: bounds.minX + 2, y: taskRect.maxY + 1, width: bounds.width - 4, height: (bounds.height - 5) / 2)
    drawSegment(title: "Task", systemImageName: "checkmark.square", type: .task, in: taskRect)
    drawSegment(title: "Note", systemImageName: "doc.text", type: .note, in: noteRect)

    PaperPalette.segmentedBorder.setFill()
    let separatorY = taskRect.maxY + 0.5
    UIBezierPath(rect: CGRect(x: bounds.minX + 7, y: separatorY, width: bounds.width - 14, height: 1)).fill()
  }

  private func drawSegment(title: String, systemImageName: String, type: DigitalPaperRowType, in rect: CGRect) {
    let selected = rowType == type
    if selected {
      let fill = type == .task ? PaperPalette.taskAccent : PaperPalette.noteAccent
      fill.setFill()
      UIBezierPath(roundedRect: rect, cornerRadius: 8).fill()
    }
    let color = !isEnabled
      ? PaperPalette.disabledText
      : (selected ? UIColor.white : PaperPalette.secondaryText)
    let attributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 13, weight: selected ? .semibold : .medium),
      .foregroundColor: color,
    ]
    let size = (title as NSString).size(withAttributes: attributes)
    let iconSize = CGSize(width: 14, height: 14)
    let icon = UIImage(
      systemName: systemImageName,
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: selected ? .semibold : .medium)
    )?.withTintColor(color, renderingMode: .alwaysOriginal)
    let gap: CGFloat = icon == nil ? 0 : 4
    let contentWidth = (icon == nil ? 0 : iconSize.width) + gap + size.width
    let contentX = rect.minX + max(0, (rect.width - contentWidth) / 2)
    if let icon {
      let iconRect = CGRect(
        x: contentX,
        y: rect.minY + max(0, (rect.height - iconSize.height) / 2),
        width: iconSize.width,
        height: iconSize.height
      )
      icon.draw(in: iconRect)
    }
    let textRect = CGRect(
      x: contentX + (icon == nil ? 0 : iconSize.width + gap),
      y: rect.minY + max(0, (rect.height - size.height) / 2),
      width: min(rect.width, size.width),
      height: min(rect.height, size.height)
    )
    (title as NSString).draw(in: textRect, withAttributes: attributes)
  }

  override func beginTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
    guard isEnabled else { return false }
    selectType(at: touch.location(in: self))
    return false
  }

  private func selectType(at point: CGPoint) {
    let nextType: DigitalPaperRowType = point.y < bounds.midY ? .task : .note
    guard nextType != rowType else { return }
    rowType = nextType
    onChange?(nextType)
    sendActions(for: .valueChanged)
  }
}

private final class PaperEditorHeaderView: UIView {
  private var values: [(String, String)] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = PaperPalette.mainPaper
    isOpaque = true
  }

  @available(*, unavailable, message: "Use init(frame:)")
  required init?(coder: NSCoder) {
    fatalError("not supported")
  }

  func configure(project: String, participants: String) {
    values = [("Project", project), ("Participants", participants)]
    setNeedsDisplay()
  }

  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext() else { return }
    PaperPalette.mainPaper.setFill()
    context.fill(bounds)
    context.setStrokeColor(PaperPalette.primaryGrid.cgColor)
    context.setLineWidth(1)
    let projectWidth = bounds.width * CGFloat(DigitalPaperPage.headerProjectWidthRatio)
    let widths = [projectWidth, bounds.width - projectWidth]
    let attributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 13, weight: .semibold),
      .foregroundColor: PaperPalette.inkText,
    ]
    var x: CGFloat = 0
    for (index, item) in values.enumerated() {
      let width = widths[index]
      let value = item.1.isEmpty ? item.0 : "\(item.0): \(item.1)"
      value.draw(in: CGRect(x: x + 8, y: 9, width: width - 16, height: bounds.height - 12), withAttributes: attributes)
      x += width
    }
    let dividerX = projectWidth.rounded()
    context.move(to: CGPoint(x: 0.5, y: 0.5))
    context.addLine(to: CGPoint(x: bounds.width - 0.5, y: 0.5))
    context.addLine(to: CGPoint(x: bounds.width - 0.5, y: bounds.height - 0.5))
    context.addLine(to: CGPoint(x: 0.5, y: bounds.height - 0.5))
    context.closePath()
    context.move(to: CGPoint(x: dividerX + 0.5, y: 0.5))
    context.addLine(to: CGPoint(x: dividerX + 0.5, y: bounds.height - 0.5))
    context.strokePath()
  }
}

private final class PaperColumnHeaderView: UIView {
  var columns: [PaperColumn] = []
  var contentOffsetX: CGFloat = 0
  var highlightedColumnBorderIndex: Int?
  private var isScrolled = false
  private var showsLeadingShadow = false
  private var showsTrailingShadow = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = PaperPalette.mainPaper
    isOpaque = true
    clipsToBounds = false
    layer.masksToBounds = false
  }

  @available(*, unavailable, message: "Use init(frame:)")
  required init?(coder: NSCoder) {
    fatalError("not supported")
  }

  func configureScrollAffordance(isScrolled: Bool, showsLeadingShadow: Bool, showsTrailingShadow: Bool) {
    let changed = self.isScrolled != isScrolled
      || self.showsLeadingShadow != showsLeadingShadow
      || self.showsTrailingShadow != showsTrailingShadow
    self.isScrolled = isScrolled
    self.showsLeadingShadow = showsLeadingShadow
    self.showsTrailingShadow = showsTrailingShadow
    layer.shadowColor = UIColor.black.cgColor
    layer.shadowOpacity = isScrolled ? 0.12 : 0
    layer.shadowRadius = isScrolled ? 8 : 0
    layer.shadowOffset = CGSize(width: 0, height: 3)
    if changed {
      setNeedsDisplay()
    }
  }

  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext() else { return }
    PaperPalette.mainPaper.setFill()
    context.fill(bounds)
    context.saveGState()
    context.translateBy(x: -contentOffsetX, y: 0)
    PaperTableDrawing.drawColumnHeaders(
      columns: columns,
      in: bounds,
      context: context,
      highlightedColumnBorderIndex: highlightedColumnBorderIndex
    )
    context.restoreGState()
    drawStickyHeaderAffordance(in: context)
  }

  private func drawStickyHeaderAffordance(in context: CGContext) {
    context.setStrokeColor(PaperTableDrawing.headerBorderColor)
    context.setLineWidth(1)
    context.move(to: CGPoint(x: 0, y: bounds.height - 0.5))
    context.addLine(to: CGPoint(x: bounds.width, y: bounds.height - 0.5))
    context.strokePath()

    if isScrolled {
      let gradientRect = CGRect(x: 0, y: bounds.height - 1, width: bounds.width, height: 8)
      drawGradient(
        in: context,
        rect: gradientRect,
        start: UIColor.black.withAlphaComponent(0.08),
        end: UIColor.black.withAlphaComponent(0),
        startPoint: CGPoint(x: gradientRect.midX, y: gradientRect.minY),
        endPoint: CGPoint(x: gradientRect.midX, y: gradientRect.maxY)
      )
    }

    if showsLeadingShadow {
      let shadowRect = CGRect(x: 0, y: 0, width: 14, height: bounds.height)
      drawGradient(
        in: context,
        rect: shadowRect,
        start: UIColor.black.withAlphaComponent(0.10),
        end: UIColor.black.withAlphaComponent(0),
        startPoint: CGPoint(x: shadowRect.minX, y: shadowRect.midY),
        endPoint: CGPoint(x: shadowRect.maxX, y: shadowRect.midY)
      )
    }

    if showsTrailingShadow {
      let shadowRect = CGRect(x: bounds.width - 14, y: 0, width: 14, height: bounds.height)
      drawGradient(
        in: context,
        rect: shadowRect,
        start: UIColor.black.withAlphaComponent(0),
        end: UIColor.black.withAlphaComponent(0.10),
        startPoint: CGPoint(x: shadowRect.minX, y: shadowRect.midY),
        endPoint: CGPoint(x: shadowRect.maxX, y: shadowRect.midY)
      )
    }
  }

  private func drawGradient(in context: CGContext, rect: CGRect, start: UIColor, end: UIColor, startPoint: CGPoint, endPoint: CGPoint) {
    guard rect.width > 0, rect.height > 0,
          let gradient = CGGradient(
            colorsSpace: CGColorSpaceCreateDeviceRGB(),
            colors: [start.cgColor, end.cgColor] as CFArray,
            locations: [0, 1]
          )
    else { return }
    context.saveGState()
    context.clip(to: rect)
    context.drawLinearGradient(gradient, start: startPoint, end: endPoint, options: [])
    context.restoreGState()
  }
}

private final class PaperTableGridView: UIView {
  var columns: [PaperColumn] = []
  var rows: [PaperTableRow] = []
  var highlightedRowBorderIndex: Int?
  var highlightedColumnBorderIndex: Int?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = PaperPalette.mainPaper
    isOpaque = true
  }

  @available(*, unavailable, message: "Use init(frame:)")
  required init?(coder: NSCoder) {
    fatalError("not supported")
  }

  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext() else { return }
    context.setLineWidth(PaperTableDrawing.borderWidth)
    let extractedFont = UIFont.systemFont(ofSize: 14)
    let extractedAttributes: [NSAttributedString.Key: Any] = [
      .font: extractedFont,
      .foregroundColor: PaperPalette.ocrText,
    ]
    let generatedFont = UIFont.systemFont(ofSize: 14, weight: .semibold)
    let generatedAttributes: [NSAttributedString.Key: Any] = [
      .font: generatedFont,
      .foregroundColor: PaperPalette.modelText,
    ]
    let disabledAttributes: [NSAttributedString.Key: Any] = [
      .font: extractedFont,
      .foregroundColor: PaperPalette.disabledText,
    ]
    let recognizingAttributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 10, weight: .semibold),
      .foregroundColor: PaperPalette.htrBadgeText,
    ]
    let errorAttributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 10, weight: .semibold),
      .foregroundColor: PaperPalette.errorBadgeText,
    ]
    let errorDetailAttributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 9),
      .foregroundColor: PaperPalette.errorLine,
    ]
    let createErrorAttributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 11, weight: .semibold),
      .foregroundColor: PaperPalette.errorLine,
    ]

    var offset: CGFloat = 0
    for row in rows {
      let rowTop = offset
      offset += row.height
      let rowRect = CGRect(x: 0, y: rowTop, width: bounds.width, height: row.height)
      let rowFill = row.type == .task ? PaperPalette.taskSoftFill : PaperPalette.noteSoftFill
      rowFill.withAlphaComponent(row.type == .task ? 0.20 : 0.24).setFill()
      context.fill(rowRect)
      if row.type == .note {
        PaperPalette.alternatePaper.withAlphaComponent(0.72).setFill()
        for column in columns where column.key.isTaskOnly {
          let disabledRect = columnRect(column.key, y: rowTop, height: row.height)
          context.fill(disabledRect)
        }
      }

      for column in columns where column.key != .type && column.key != .create {
        var statusReservedHeight: CGFloat = 16
        var createErrorReservedHeight: CGFloat = 0
        if column.key == .title {
          let createError = row.createErrorMessage.trimmingCharacters(in: .whitespacesAndNewlines)
          if !createError.isEmpty {
            let cellRect = columnRect(column.key, y: rowTop, height: row.height)
            let errorRect = CGRect(x: cellRect.minX + 8, y: cellRect.minY + 6, width: max(1, cellRect.width - 16), height: 14)
            ("Error: \(createError)" as NSString).draw(
              with: errorRect,
              options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
              attributes: createErrorAttributes,
              context: nil
            )
            statusReservedHeight = 24
            createErrorReservedHeight = 24
          }
        }
        if let cellKey = cellKey(for: column.key),
           let status = row.cellStatuses[cellKey],
           status == .recognizing || status == .error {
          let cellRect = columnRect(column.key, y: rowTop, height: row.height)
          let phase = row.cellPhases[cellKey] ?? nil
          let statusY = cellRect.minY + (createErrorReservedHeight > 0 ? 22 : 6)
          let detail = status == .error ? (row.cellErrors[cellKey] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) : ""
          if status == .error, cellKey.isTaskOnly, !detail.isEmpty {
            let detailRect = CGRect(x: cellRect.minX + 8, y: statusY, width: max(1, cellRect.width - 16), height: min(28, max(10, row.height - 14)))
            detail.draw(
              with: detailRect,
              options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
              attributes: errorDetailAttributes,
              context: nil
            )
            statusReservedHeight = max(statusReservedHeight, createErrorReservedHeight + 28)
          } else {
            let label = status == .recognizing ? recognitionPhaseLabel(phase) : recognitionErrorLabel(for: cellKey)
            let attributes = status == .recognizing ? recognizingAttributes : errorAttributes
            let badgeColor = status == .error ? PaperPalette.errorBadgeBackground : badgeBackgroundColor(for: phase)
            drawStatusBadge(label, at: CGPoint(x: cellRect.minX + 8, y: statusY), attributes: attributes, backgroundColor: badgeColor)
            statusReservedHeight = max(statusReservedHeight, createErrorReservedHeight + 18)
          }
          if status == .error, !cellKey.isTaskOnly, !detail.isEmpty {
            let detailRect = CGRect(x: cellRect.minX + 8, y: statusY + 12, width: max(1, cellRect.width - 16), height: min(28, max(10, row.height - 22)))
            detail.draw(
              with: detailRect,
              options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
              attributes: errorDetailAttributes,
              context: nil
            )
            statusReservedHeight = max(statusReservedHeight, createErrorReservedHeight + 44)
          }
        }
        let columnCellKey = cellKey(for: column.key)
        var text = row.cellText[column.key] ?? ""
        let generatedText = row.cellGeneratedText[column.key] ?? ""
        let cellRect = columnRect(column.key, y: rowTop, height: row.height)
        let attributes = row.type == .note && column.key.isTaskOnly ? disabledAttributes : extractedAttributes
        let generatedDrawAttributes = row.type == .note && column.key.isTaskOnly ? disabledAttributes : generatedAttributes
        if column.key.isTaskOnly,
           text == digitalPageNoExtractedTextPlaceholder,
           columnCellKey.map({ row.cellStatuses[$0] == nil }) == true {
          text = ""
        }
        if column.key.isTaskOnly && text.isEmpty && generatedText.isEmpty && columnCellKey.map({ row.cellStatuses[$0] != nil }) == true {
          (digitalPageNoExtractedTextPlaceholder as NSString).draw(
            in: CGRect(x: cellRect.minX + 8, y: cellRect.maxY - 22, width: max(1, cellRect.width - 16), height: 18),
            withAttributes: disabledAttributes
          )
          continue
        }
        guard !text.isEmpty || !generatedText.isEmpty else { continue }
        let usesPersistentNormalizedControl = column.key == .dueDate || column.key == .urgent
        let layoutGeneratedText = usesPersistentNormalizedControl && !text.isEmpty && generatedText.isEmpty ? " " : generatedText
        let textLayout = PaperCellTextLayout.layout(
          extractedText: text,
          normalizedText: layoutGeneratedText,
          rowHeight: row.height,
          cellRect: cellRect,
          columnKey: column.key,
          showsTitleBodySourceControls: row.showsTitleBodySourceControls,
          statusReservedHeight: statusReservedHeight
        )
        if let generatedRect = textLayout.normalizedRect {
          if usesPersistentNormalizedControl {
            // The live UIKit controls replace the normalized due/urgent text.
          } else if column.key == .urgent {
            drawUrgentCheckbox(checked: generatedText.trimmingCharacters(in: .whitespacesAndNewlines) == "Yes", in: generatedRect)
          } else {
            generatedText.draw(
              with: generatedRect,
              options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
              attributes: generatedDrawAttributes,
              context: nil
            )
          }
        }
        if let extractedRect = textLayout.extractedRect {
          text.draw(
            with: extractedRect,
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
            attributes: attributes,
            context: nil
          )
        }
      }
    }
    PaperTableDrawing.drawGridBorders(
      columns: columns,
      rows: rows,
      in: bounds,
      context: context,
      highlightedRowBorderIndex: highlightedRowBorderIndex,
      highlightedColumnBorderIndex: highlightedColumnBorderIndex
    )
  }

  private func badgeBackgroundColor(for phase: HandwritingRecognitionPhase?) -> UIColor {
    switch phase {
    case .norm, .normWait:
      return PaperPalette.normBadgeBackground
    case .htr, .htrWait, nil:
      return PaperPalette.htrBadgeBackground
    }
  }

  private func drawStatusBadge(_ label: String, at point: CGPoint, attributes: [NSAttributedString.Key: Any], backgroundColor: UIColor) {
    let size = (label as NSString).size(withAttributes: attributes)
    let rect = CGRect(x: point.x, y: point.y, width: size.width + 10, height: size.height + 4)
    backgroundColor.setFill()
    UIBezierPath(roundedRect: rect, cornerRadius: 5).fill()
    (label as NSString).draw(at: CGPoint(x: rect.minX + 5, y: rect.minY + 2), withAttributes: attributes)
  }

  private func drawUrgentCheckbox(checked: Bool, in rect: CGRect) {
    let size: CGFloat = 18
    let origin = CGPoint(x: rect.minX, y: rect.midY - size / 2)
    let box = CGRect(origin: origin, size: CGSize(width: size, height: size))
    let path = UIBezierPath(roundedRect: box, cornerRadius: 3)
    (checked ? PaperPalette.taskAccent : PaperPalette.mainPaper).setFill()
    path.fill()
    PaperPalette.taskAccent.setStroke()
    path.lineWidth = 1.5
    path.stroke()
    guard checked else { return }
    let check = UIBezierPath()
    check.move(to: CGPoint(x: box.minX + 4, y: box.midY))
    check.addLine(to: CGPoint(x: box.minX + 8, y: box.maxY - 5))
    check.addLine(to: CGPoint(x: box.maxX - 4, y: box.minY + 5))
    UIColor.white.setStroke()
    check.lineWidth = 2
    check.lineCapStyle = .round
    check.lineJoinStyle = .round
    check.stroke()
  }

  private func cellKey(for key: PaperColumnKey) -> DigitalPaperCellKey? {
    switch key {
    case .type:
      return .rowType
    case .title:
      return .title
    case .body:
      return .body
    case .assignee:
      return .assignee
    case .dueDate:
      return .dueDate
    case .urgent:
      return .urgent
    case .extracted:
      return .extracted
    case .create:
      return .create
    }
  }

  private func columnRect(_ key: PaperColumnKey, y: CGFloat, height: CGFloat) -> CGRect {
    var x: CGFloat = 0
    for column in columns {
      let width = CGFloat(column.width)
      if column.key == key { return CGRect(x: x, y: y, width: width, height: height) }
      x += width
    }
    return .zero
  }

  func nearestRowBorder(toY y: CGFloat, tolerance: CGFloat) -> (index: Int, y: CGFloat)? {
    var offset: CGFloat = 0
    for (index, row) in rows.enumerated() {
      offset += row.height
      if abs(offset - y) <= tolerance {
        return (index, offset)
      }
    }
    return nil
  }

}

private enum PaperTableDrawing {
  static let borderWidth: CGFloat = 1
  static let headerBorderColor = PaperPalette.headerGrid.cgColor
  private static let borderColor = PaperPalette.primaryGrid.cgColor
  private static let activeBorderColor = PaperPalette.activeLine.cgColor

  static func drawColumnHeaders(
    columns: [PaperColumn],
    in bounds: CGRect,
    context: CGContext,
    highlightedColumnBorderIndex: Int? = nil
  ) {
    let attributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 13, weight: .semibold),
      .foregroundColor: PaperPalette.secondaryText,
    ]
    context.setStrokeColor(headerBorderColor)
    context.setLineWidth(borderWidth)
    var x: CGFloat = 0
    context.move(to: CGPoint(x: 0, y: 0))
    context.addLine(to: CGPoint(x: 0, y: bounds.height))
    for column in columns {
      let width = CGFloat(column.width)
      let rect = CGRect(x: x, y: 0, width: width, height: bounds.height)
      column.label.draw(in: rect.insetBy(dx: 8, dy: 9), withAttributes: attributes)
      x += width
      context.move(to: CGPoint(x: x, y: 0))
      context.addLine(to: CGPoint(x: x, y: bounds.height))
    }
    context.move(to: CGPoint(x: 0, y: 0))
    context.addLine(to: CGPoint(x: x, y: 0))
    context.move(to: CGPoint(x: 0, y: bounds.height))
    context.addLine(to: CGPoint(x: x, y: bounds.height))
    context.strokePath()
    drawHighlightedColumnBorder(
      columns: columns,
      index: highlightedColumnBorderIndex,
      height: bounds.height,
      context: context
    )
  }

  static func drawGridBorders(
    columns: [PaperColumn],
    rows: [PaperTableRow],
    in bounds: CGRect,
    context: CGContext,
    highlightedRowBorderIndex: Int?,
    highlightedColumnBorderIndex: Int?
  ) {
    let totalWidth = columns.reduce(CGFloat(0)) { $0 + CGFloat($1.width) }
    let borderLength = max(bounds.width, totalWidth)
    context.setStrokeColor(borderColor)
    context.setLineWidth(borderWidth)
    var x: CGFloat = 0
    context.move(to: CGPoint(x: 0, y: 0))
    context.addLine(to: CGPoint(x: 0, y: bounds.height))
    for column in columns {
      x += CGFloat(column.width)
      context.move(to: CGPoint(x: x, y: 0))
      context.addLine(to: CGPoint(x: x, y: bounds.height))
    }
    var y: CGFloat = 0
    context.move(to: CGPoint(x: 0, y: 0))
    context.addLine(to: CGPoint(x: borderLength, y: 0))
    for row in rows {
      y += row.height
      context.move(to: CGPoint(x: 0, y: y))
      context.addLine(to: CGPoint(x: borderLength, y: y))
    }
    context.strokePath()
    drawHighlightedColumnBorder(columns: columns, index: highlightedColumnBorderIndex, height: bounds.height, context: context)
    drawHighlightedRowBorder(rows: rows, index: highlightedRowBorderIndex, width: borderLength, context: context)
  }

  private static func drawHighlightedColumnBorder(columns: [PaperColumn], index: Int?, height: CGFloat, context: CGContext) {
    guard let index, index >= 0, index < columns.count else { return }
    let x = columns.prefix(index + 1).reduce(CGFloat(0)) { $0 + CGFloat($1.width) }
    context.setStrokeColor(activeBorderColor)
    context.setLineWidth(borderWidth)
    context.move(to: CGPoint(x: x, y: 0))
    context.addLine(to: CGPoint(x: x, y: height))
    context.strokePath()
  }

  private static func drawHighlightedRowBorder(rows: [PaperTableRow], index: Int?, width: CGFloat, context: CGContext) {
    guard let index, index >= 0, index < rows.count - 1 else { return }
    let y = rows.prefix(index + 1).reduce(CGFloat(0)) { $0 + $1.height }
    context.setStrokeColor(activeBorderColor)
    context.setLineWidth(borderWidth)
    context.move(to: CGPoint(x: 0, y: y))
    context.addLine(to: CGPoint(x: width, y: y))
    context.strokePath()
  }
}
