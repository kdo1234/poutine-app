import PencilKit
import Foundation
import UIKit
@preconcurrency import PoutineMobileCore
import PoutineSyncCore
import PoutineCapture

// Freeform paper editor (Phase 9c, docs/freeform-paper-design.md).
//
// A sibling of `PaperEditorViewController` rather than a mode inside it: the
// grid path stays byte-identical while freeform gets one unconstrained
// PKCanvasView, explicit region capture, per-region HTR through the same
// Vision + MLX gates, and region-group → PaperRow projection on save so the
// existing row→task/note materialization pipeline runs unchanged.
//
// Region capture (v1): PencilKit exposes no public API to read the lasso
// selection, so "Make region" arms a capture mode in which the next pencil
// stroke is consumed as the region outline (never inked). Membership is
// computed once by point-in-polygon (`digitalPageStrokeIdsInsideBoundingPath`)
// and is authoritative from then on. This keeps D3's explicit-selection
// contract — no automatic enclosure detection ever consumes a drawing stroke.

private enum FreeformPalette {
  static let paper = UIColor(red: 1, green: 0.99, blue: 0.97, alpha: 1)
  static let surround = UIColor(red: 0.93, green: 0.91, blue: 0.87, alpha: 1)
  static let ink = UIColor(red: 0.14, green: 0.13, blue: 0.11, alpha: 1)
  static let taskAccent = UIColor(red: 0.09, green: 0.55, blue: 0.53, alpha: 1)
  static let noteAccent = UIColor(red: 0.60, green: 0.42, blue: 0.12, alpha: 1)
  static let sketchAccent = UIColor(red: 0.55, green: 0.52, blue: 0.47, alpha: 1)
  static let errorAccent = UIColor(red: 0.72, green: 0.27, blue: 0.23, alpha: 1)
  static let captureAccent = UIColor(red: 0.18, green: 0.36, blue: 0.53, alpha: 1)
}

// MARK: - Region overlay

/// Passive overlay above the canvas content: one outline `CAShapeLayer` plus
/// a chip (shape + text layer) per region. Vector layers only — no view
/// bitmap, so a content-sized overlay costs nothing to keep — and `apply`
/// re-lays out only the regions whose outline, accent or label changed.
final class FreeformRegionOverlayView: UIView {
  private final class RegionLayers {
    let outline = CAShapeLayer()
    let chip = CAShapeLayer()
    let text = CATextLayer()

    init(in host: CALayer, scale: CGFloat) {
      outline.lineWidth = 1.5
      outline.lineDashPattern = [6, 4]
      text.contentsScale = scale
      text.fontSize = 11
      text.font = UIFont.systemFont(ofSize: 11, weight: .semibold)
      text.foregroundColor = UIColor.white.cgColor
      host.addSublayer(outline)
      host.addSublayer(chip)
      host.addSublayer(text)
    }

    func removeFromSuperlayer() {
      outline.removeFromSuperlayer()
      chip.removeFromSuperlayer()
      text.removeFromSuperlayer()
    }
  }

  private var layersById: [String: RegionLayers] = [:]
  private var itemsById: [String: DigitalPaperRegionOverlayItem] = [:]

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    isOpaque = false
    isUserInteractionEnabled = false
  }

  @available(*, unavailable, message: "Use init(frame:)")
  required init?(coder: NSCoder) { fatalError("not supported") }

  func apply(_ items: [DigitalPaperRegionOverlayItem]) {
    let diff = digitalPageRegionOverlayDiff(previous: itemsById, next: items)
    guard !diff.upserted.isEmpty || !diff.removedIds.isEmpty else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for id in diff.removedIds {
      layersById.removeValue(forKey: id)?.removeFromSuperlayer()
    }
    for item in diff.upserted {
      let layers = layersById[item.id] ?? RegionLayers(in: layer, scale: UIScreen.main.scale)
      layersById[item.id] = layers
      configure(layers, with: item)
    }
    CATransaction.commit()
    itemsById = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
  }

  private func configure(_ layers: RegionLayers, with item: DigitalPaperRegionOverlayItem) {
    guard item.outline.count >= 3 else {
      layers.outline.path = nil
      layers.chip.path = nil
      layers.text.string = nil
      return
    }
    let accent = Self.color(for: item.accent)
    let path = UIBezierPath()
    path.move(to: item.outline[0])
    for point in item.outline.dropFirst() {
      path.addLine(to: point)
    }
    path.close()
    layers.outline.path = path.cgPath
    layers.outline.fillColor = accent.withAlphaComponent(0.10).cgColor
    layers.outline.strokeColor = accent.withAlphaComponent(0.85).cgColor

    let minX = item.outline.map(\.x).min() ?? 0
    let minY = item.outline.map(\.y).min() ?? 0
    let font = UIFont.systemFont(ofSize: 11, weight: .semibold)
    let textSize = NSAttributedString(string: item.label, attributes: [.font: font]).size()
    let chipRect = CGRect(x: minX, y: max(0, minY - textSize.height - 10), width: ceil(textSize.width) + 12, height: ceil(textSize.height) + 6)
    layers.chip.path = UIBezierPath(roundedRect: chipRect, cornerRadius: 5).cgPath
    layers.chip.fillColor = accent.cgColor
    layers.text.string = item.label
    layers.text.frame = CGRect(x: chipRect.minX + 6, y: chipRect.minY + 3, width: ceil(textSize.width) + 1, height: ceil(textSize.height))
  }

  private static func color(for accent: DigitalPaperRegionOverlayAccent) -> UIColor {
    switch accent {
    case .task: return FreeformPalette.taskAccent
    case .note: return FreeformPalette.noteAccent
    case .sketch: return FreeformPalette.sketchAccent
    case .error: return FreeformPalette.errorAccent
    }
  }
}

// MARK: - Canvas

/// Same ink-touch tracking as the grid editor's canvas: HTR pauses while the
/// pencil is down and resumes on lift.
final class FreeformInkCanvasView: PKCanvasView {
  var onInkTouchActivityChanged: ((Bool) -> Void)?
  private var activeTouchCount = 0

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    activeTouchCount += touches.count
    onInkTouchActivityChanged?(true)
    super.touchesBegan(touches, with: event)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    activeTouchCount = max(0, activeTouchCount - touches.count)
    super.touchesEnded(touches, with: event)
    if activeTouchCount == 0 { onInkTouchActivityChanged?(false) }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    activeTouchCount = max(0, activeTouchCount - touches.count)
    super.touchesCancelled(touches, with: event)
    if activeTouchCount == 0 { onInkTouchActivityChanged?(false) }
  }
}

// MARK: - Controller

@MainActor
final class FreeformPaperEditorViewController: UIViewController {
  private var page: DigitalPaperPage
  private let displayTitle: String?
  private let fileStore: DigitalPaperFileStore
  private let mode: PaperEditorMode
  private let currentUserId: String
  /// The model the app has selected, for the title and body cleanup (AI8); nil when it is not an on-device one.
  private let selectedModelId: String?
  private weak var paperDelegate: (any PaperEditorDelegate)?

  var paperId: String { page.id }

  private var canvasView: FreeformInkCanvasView!
  private var overlayView: FreeformRegionOverlayView!
  private var toolPicker: PKToolPicker!
  private var statusLabel: UILabel!
  private var makeRegionBarItem: UIBarButtonItem?
  private var createObjectsBarItem: UIBarButtonItem?

  private var drawing = PKDrawing()
  private var isSaving = false
  private var pendingSaveFinal = false
  private var autosaveTimer: Timer?
  private var contentHeight: CGFloat = 4096
  private var contentWidth: CGFloat = 1400
  private var isInkInputActive = false
  private var isRegionCaptureArmed = false
  private var isRemovingCaptureStroke = false
  /// Stable stroke ids (DigitalPaperStrokeIdentityTable) plus per-stroke
  /// placement for the live drawing: regions keep their members across lasso
  /// moves and recolors, and each drawing change reports only what it touched.
  private var inkTracker = DigitalPaperFreeformInkTracker()
  /// Per-stroke identity keys / bounds / fingerprints / sidecar conversions,
  /// so each is computed once per distinct stroke rather than per event.
  private var strokeCache = DigitalPaperStrokeCache()
  /// Stroke id → regions, so a change only visits the regions it touches.
  private var regionIndex = DigitalPaperRegionStrokeIndex(regions: [])
  /// Regions whose membership changed since their last HTR staleness check.
  private var regionsNeedingRecognitionCheck = Set<String>()
  /// Stroke count as of the last acknowledged drawing change.
  private var acknowledgedStrokeCount = 0
  /// Union of every ink bound seen this session (content never shrinks
  /// under the user while they draw).
  private var inkExtent = CGRect.null
  /// A pencil/finger touch reached the canvas since the last drawing change;
  /// only then may an armed capture consume a new stroke.
  private var inkTouchSinceLastChange = false
  /// Per-region HTR tasks; closed (all cancelled) when the editor goes away.
  private let recognitionTasks = DigitalPaperRecognitionTaskRegistry<String>()
  private var recognitionVersions: [String: Date] = [:]
  private var pendingCreateRowIds = Set<String>()
  private var autosaveState = DigitalPaperAutosaveState(thumbnailExists: true)
  /// What this editor loaded or last saved of its page's files (STORE-4): a save over a file
  /// that changed since (a sync, another window) writes nothing and merges the disk first.
  private var inkBase = DigitalPaperInkFileBase(hashes: [:])
  private var baseDrawing = PKDrawing()
  private var baseRegions: [DigitalInkRegion] = []
  private var isApplyingDiskInk = false
  private var externalWrites: DigitalPaperExternalInkWrites?
  /// Holds the page for this window while it edits it (one window edits a page at a time).
  var editorSession: DigitalPaperEditorSessionClaim?

  private static let visionGate = DigitalPaperRecognitionGate(limit: 2)
  private static let normalizationGate = DigitalPaperRecognitionGate(limit: 1)
  private let modelRunner = MLXRuntimeAdapter()

  static let autosaveInterval: TimeInterval = DigitalPaperPage.autosaveIntervalSeconds

  init(page: DigitalPaperPage, displayTitle: String? = nil, fileStore: DigitalPaperFileStore, mode: PaperEditorMode, currentUserId: String = "", selectedModelId: String? = nil, delegate: (any PaperEditorDelegate)?) {
    var freeformPage = page
    freeformPage.layout = .freeform
    self.page = freeformPage
    self.displayTitle = displayTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
    self.fileStore = fileStore
    self.mode = mode
    self.currentUserId = currentUserId.trimmingCharacters(in: .whitespacesAndNewlines)
    self.selectedModelId = selectedModelId
    self.paperDelegate = delegate
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .fullScreen
  }

  @available(*, unavailable, message: "Use init(page:displayTitle:fileStore:mode:currentUserId:delegate:)")
  required init?(coder: NSCoder) { fatalError("not supported") }

  override func viewDidLoad() {
    super.viewDidLoad()
    overrideUserInterfaceStyle = .light
    navigationController?.overrideUserInterfaceStyle = .light
    view.backgroundColor = FreeformPalette.surround
    setupStatusLabel()
    setupNavigationBar()
    setupCanvasView()
    loadExistingDrawing()
    NotificationCenter.default.addObserver(self, selector: #selector(checkpointForLifecycle), name: UIApplication.willResignActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(checkpointForLifecycle), name: UIApplication.didEnterBackgroundNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(checkpointForLifecycle), name: UIApplication.willTerminateNotification, object: nil)
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    setupToolPicker()
    startAutosaveTimer()
    scheduleRecognitionForStaleRegions(all: true)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    updateCanvasContentGeometry()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    toolPicker?.setVisible(false, forFirstResponder: canvasView)
    stopAutosaveTimer()
    // A Vision/MLX result arriving after close must not rewrite the sidecar.
    recognitionTasks.close()
    Task { await performSave(final: true) }
  }

  // MARK: Setup

  private func setupNavigationBar() {
    if let displayTitle, !displayTitle.isEmpty {
      title = displayTitle
    } else {
      title = page.name.isEmpty ? "Freeform Page" : page.name
    }
    let sectionLabel = UILabel()
    sectionLabel.text = "Poutine · Freeform"
    sectionLabel.font = UIFont.preferredFont(forTextStyle: .headline)
    sectionLabel.textColor = .label
    sectionLabel.adjustsFontForContentSizeCategory = true
    navigationItem.leftBarButtonItem = UIBarButtonItem(customView: sectionLabel)

    let closeItem = UIBarButtonItem(barButtonSystemItem: .close, target: self, action: #selector(closeTapped))
    let undoItem = UIBarButtonItem(image: UIImage(systemName: "arrow.uturn.backward"), style: .plain, target: self, action: #selector(undoTapped))
    let redoItem = UIBarButtonItem(image: UIImage(systemName: "arrow.uturn.forward"), style: .plain, target: self, action: #selector(redoTapped))
    let statusItem = UIBarButtonItem(customView: statusLabel)
    if mode == .edit {
      let makeRegionItem = UIBarButtonItem(image: UIImage(systemName: "lasso.badge.sparkles"), style: .plain, target: self, action: #selector(makeRegionTapped))
      makeRegionItem.accessibilityLabel = "Make region"
      makeRegionBarItem = makeRegionItem
      let regionsItem = UIBarButtonItem(image: UIImage(systemName: "square.dashed"), style: .plain, target: self, action: #selector(regionsListTapped))
      regionsItem.accessibilityLabel = "Regions"
      let createItem = UIBarButtonItem(image: UIImage(systemName: "plus.square.on.square"), style: .plain, target: self, action: #selector(createObjectsTapped))
      createItem.accessibilityLabel = "Create objects"
      createObjectsBarItem = createItem
      navigationItem.rightBarButtonItems = [closeItem, createItem, regionsItem, makeRegionItem, redoItem, undoItem, statusItem]
    } else {
      navigationItem.rightBarButtonItems = [closeItem, statusItem]
    }
  }

  private func setupStatusLabel() {
    statusLabel = UILabel()
    statusLabel.translatesAutoresizingMaskIntoConstraints = false
    statusLabel.text = mode == .edit ? "Autosaved" : "View only"
    statusLabel.font = .preferredFont(forTextStyle: .footnote)
    statusLabel.textColor = .secondaryLabel
    statusLabel.adjustsFontForContentSizeCategory = true
    statusLabel.textAlignment = .right
    NSLayoutConstraint.activate([
      statusLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 72),
    ])
  }

  private func setupCanvasView() {
    canvasView = FreeformInkCanvasView()
    canvasView.translatesAutoresizingMaskIntoConstraints = false
    canvasView.overrideUserInterfaceStyle = .light
    canvasView.backgroundColor = FreeformPalette.paper
    canvasView.isOpaque = true
    canvasView.tool = PKInkingTool(.pen, color: FreeformPalette.ink, width: 2)
    canvasView.allowsFingerDrawing = false
    canvasView.drawingPolicy = .pencilOnly
    canvasView.delegate = self
    canvasView.alwaysBounceVertical = true
    canvasView.isScrollEnabled = true
    canvasView.isUserInteractionEnabled = mode == .edit
    canvasView.onInkTouchActivityChanged = { [weak self] isActive in
      self?.handleInkTouchActivityChanged(isActive: isActive)
    }
    view.addSubview(canvasView)
    NSLayoutConstraint.activate([
      canvasView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      canvasView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      canvasView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      canvasView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])

    overlayView = FreeformRegionOverlayView()
    canvasView.addSubview(overlayView)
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
    canvasView.becomeFirstResponder()
  }

  private func updateCanvasContentGeometry() {
    // Freeform grows both axes: keep at least one screen of margin beyond the
    // lowest/rightmost ink so the page never feels bounded. `inkExtent` is
    // maintained from each change's grown bounds (no per-event full scan).
    let inkBounds = inkExtent.isNull ? CGRect.zero : inkExtent
    contentHeight = max(4096, inkBounds.maxY + 1200, canvasView.bounds.height + 1200)
    contentWidth = max(1400, inkBounds.maxX + 800, canvasView.bounds.width + 400)
    let size = CGSize(width: contentWidth, height: contentHeight)
    guard canvasView.contentSize != size else { return }
    canvasView.contentSize = size
    // Layer-backed overlay: resizing it allocates nothing and needs no redraw.
    overlayView.frame = CGRect(origin: .zero, size: size)
  }

  private func growContent(toInclude bounds: CGRect) {
    guard !bounds.isNull else { return }
    let grown = inkExtent.union(bounds)
    guard grown != inkExtent else { return }
    inkExtent = grown
    updateCanvasContentGeometry()
  }

  // MARK: Loading / persistence paths

  private func pkdrawingURL() -> URL {
    fileStore.repoPath.appendingPathComponent(VaultObjectDirectories.paper).appendingPathComponent("\(page.id).pkdrawing")
  }

  private func loadExistingDrawing() {
    let url = pkdrawingURL()
    if FileManager.default.fileExists(atPath: url.path),
       let data = SurfacedMobileFailure.optional("plugin.freeform_paper_editor_view_controller.read_407", absentIfMissing: true, { try Data(contentsOf: url) }),
       let loaded = SurfacedMobileFailure.optional("plugin.freeform_paper_editor_view_controller.call_408", { try PKDrawing(data: data) }){
      drawing = loaded
      canvasView.drawing = drawing
    }
    if let sidecar = SurfacedMobileFailure.optional("plugin.freeform_paper_editor_view_controller.call_412", { try fileStore.loadInkDocument(paperId: page.id) }){
      inkTracker = DigitalPaperFreeformInkTracker(identityTable: DigitalPaperStrokeIdentityTable(persisted: sidecar.strokes))
    }
    updateInkTracker(drawing, acknowledgingNewStrokes: true)
    acknowledgedStrokeCount = inkTracker.liveIds.count
    regionIndex = DigitalPaperRegionStrokeIndex(regions: page.regions)
    inkExtent = inkTracker.inkBounds
    autosaveState = DigitalPaperAutosaveState(thumbnailExists: FileManager.default.fileExists(atPath: thumbnailURL().path))
    updateCanvasContentGeometry()
    // What this editor holds of the page's files: a later save compares them with the disk.
    inkBase = fileStore.inkDiskState(paths: inkPaths).base
    baseDrawing = drawing
    baseRegions = page.regions
    externalWrites = DigitalPaperExternalInkWrites(root: fileStore.repoPath, paths: inkPaths) { [weak self] in
      self?.followExternalInkWrite()
    }
  }

  private var inkPaths: [String] { DigitalPaperFileStore.editorPaths(paperId: page.id, header: false) }

  /// Another writer (a sync, another window) changed the page's files: merge them in now, so
  /// the canvas shows them and this editor's next save keeps them. Not while the pen is down.
  private func followExternalInkWrite() {
    guard !isInkInputActive, !isSaving else { return }
    let disk = fileStore.inkDiskState(paths: inkPaths)
    guard disk.base != inkBase else { return }
    adoptDiskInk(disk)
  }

  /// Merge the page's files on disk into the canvas: strokes by identity and regions by id,
  /// three-way against what this editor last loaded or saved. The disk becomes the new base.
  private func adoptDiskInk(_ disk: DigitalPaperInkDiskState) {
    let theirsDrawing = digitalPageDrawing(disk.files[DigitalPaperBinaryFile.drawingPath(paperId: page.id)])
    let theirsSidecar = disk.files[DigitalPaperInkDocument.sidecarPath(paperId: page.id)].flatMap { data in
      SurfacedMobileFailure.optional("plugin.freeform_paper_editor_view_controller.call_445", { try DigitalPaperInkDocument.decodeJSON(data) })
    }
    let liveIds = syncInkTracker()
    let ours = sidecarStrokes(for: canvasView.drawing.strokes, ids: liveIds)
    let merged = digitalPageMergedDrawing(base: baseDrawing, ours: canvasView.drawing, theirs: theirsDrawing)
    // Their strokes keep their ids, so their regions keep their members.
    let ourKeys = Set(ours.compactMap(\.identityKey))
    let theirsOnly = (theirsSidecar?.strokes ?? []).filter { $0.identityKey.map { !ourKeys.contains($0) } ?? true }
    inkTracker = DigitalPaperFreeformInkTracker(identityTable: DigitalPaperStrokeIdentityTable(persisted: ours + theirsOnly))
    page.regions = digitalPageThreeWayMerge(base: baseRegions, ours: page.regions, theirs: theirsSidecar?.regions ?? [])
    isApplyingDiskInk = true
    canvasView.drawing = merged
    isApplyingDiskInk = false
    drawing = merged
    updateInkTracker(merged, acknowledgingNewStrokes: true)
    acknowledgedStrokeCount = inkTracker.liveIds.count
    regionIndex = DigitalPaperRegionStrokeIndex(regions: page.regions)
    inkExtent = inkExtent.union(inkTracker.inkBounds)
    updateCanvasContentGeometry()
    refreshRegionOverlay()
    inkBase = disk.base
    baseDrawing = theirsDrawing
    baseRegions = theirsSidecar?.regions ?? []
    // The merged page differs from the disk unless nothing was ours: save it.
    if merged.strokes.count != theirsDrawing.strokes.count || page.regions != baseRegions { autosaveState.markDirty(ink: true) }
    statusLabel.text = "Updated with changes saved elsewhere"
  }

  // MARK: Autosave

  private func startAutosaveTimer() {
    guard mode == .edit else { return }
    stopAutosaveTimer()
    let timer = Timer(timeInterval: Self.autosaveInterval, repeats: true) { [weak self] _ in
      Task { @MainActor [weak self] in
        await self?.performSave(final: false)
      }
    }
    RunLoop.main.add(timer, forMode: .common)
    autosaveTimer = timer
  }

  private func stopAutosaveTimer() {
    autosaveTimer?.invalidate()
    autosaveTimer = nil
  }

  @objc private func checkpointForLifecycle() {
    Task { await performSave(final: true) }
  }

  /// Autosave ordering matches the grid editor: ink checkpoint (pkdrawing)
  /// first, then the recognition/regions sidecar, then the delegate event
  /// that drives linked-object writes on the JS side. Dirty-flag driven: the
  /// timer only writes after an edit; encoding and file writes run off the
  /// main actor; sidecar strokes are the cached compacted conversions; the
  /// thumbnail is re-rendered on a final save after the ink changed.
  private func performSave(final: Bool) async {
    guard mode == .edit else { return }
    if isSaving {
      pendingSaveFinal = pendingSaveFinal || final
      return
    }
    isSaving = true
    defer { isSaving = false }
    var runFinal = final
    var merges = 0
    repeat {
      pendingSaveFinal = false
      let strokeIds = syncInkTracker()
      if let save = autosaveState.pendingSave(final: runFinal) {
        do {
          let liveDrawing = canvasView.drawing
          drawing = liveDrawing
          if save.writeSidecar {
            // Safety net: the incremental upkeep already pruned erased strokes.
            pruneErasedStrokesFromRegions(liveStrokeIds: Set(strokeIds))
            projectRows()
            page.updatedAt = Date()
            var inkDocument = page.inkDocument(freeformStrokes: sidecarStrokes(for: liveDrawing.strokes, ids: strokeIds))
            inkDocument.thumbnailPath = DigitalPaperInkDocument.thumbnailPath(paperId: page.id)
            let document = inkDocument
            let drawingData = liveDrawing.dataRepresentation()
            let store = fileStore
            let paperId = page.id
            let base = inkBase
            // The ink checkpoint (pkdrawing) and the sidecar as one job of the vault's write
            // queue (STORE-9), encoded and written off the main actor, only over the files this
            // editor last loaded or saved (STORE-4).
            // isolation: encode and write ink off the main actor.
            let outcome = try await Task.detached(priority: .utility) {
              try await store.saveEditorInk(document, binaries: [
                DigitalPaperBinaryFile(relativePath: DigitalPaperBinaryFile.drawingPath(paperId: paperId), data: drawingData),
              ], base: base)
            }.value
            guard case .saved(let saved, let savedBase) = outcome else {
              // A sync or another window changed the page: merge it in and save again (a final
              // save at once; otherwise the next autosave tick).
              if case .changedOnDisk(let disk) = outcome { adoptDiskInk(disk) }
              merges += 1
              runFinal = (pendingSaveFinal || runFinal) && merges < 3
              continue
            }
            inkBase = savedBase
            baseDrawing = liveDrawing
            baseRegions = document.regions
            statusLabel.text = "Autosaved"
            paperDelegate?.paperEditorDidSave(
              paperId: page.id,
              updatedAt: page.updatedAt,
              inkDocument: document,
              sizeWarning: saved.sizeWarning,
              relatedTaskIds: page.relatedTaskIds,
              relatedNoteIds: page.relatedNoteIds
            )
          }
          if save.writeThumbnail {
            try await writeThumbnail(for: liveDrawing)
          }
          autosaveState.didSave(save)
        } catch {
          // Still dirty: the repeating autosave retries; a layout mismatch
          // clears once the panel's layout save lands in the TOML.
          statusLabel.text = digitalPageSaveFailureStatus(error)
        }
      }
      runFinal = pendingSaveFinal
    } while runFinal
  }

  /// Compacted sidecar strokes, index-aligned with `strokes`; unchanged
  /// strokes come from the cache (no per-save point conversion).
  private func sidecarStrokes(for strokes: [PKStroke], ids: [String]) -> [DigitalInkStroke] {
    let keys = inkTracker.liveIdentityKeys
    return strokes.indices.map { index in
      strokeCache.sidecarStroke(
        for: strokes[index],
        strokeId: index < ids.count ? ids[index] : "stroke_\(UUID().uuidString.lowercased())",
        identityKey: index < keys.count ? keys[index] : nil
      )
    }
  }

  /// Region groups → `page.rows` (the TOML projection JS materializes).
  private func projectRows() {
    page.rows = digitalPageFreeformProjectedRows(
      regions: page.regions,
      existingRows: page.rows,
      assigneeResolver: { [currentUserId] text in
        digitalPageCurrentUserAliasPersonId(text, currentUserId: currentUserId)
          ?? (text.hasPrefix(VaultObjectDirectories.idStart("person")) ? text : nil)
      }
    )
  }

  private func thumbnailURL() -> URL {
    fileStore.repoPath.appendingPathComponent(DigitalPaperInkDocument.thumbnailPath(paperId: page.id))
  }

  /// `paper/<id>.thumb.webp` (JPEG bytes, like `exportThumbnail`), long side
  /// capped at 512 px. No ink → nothing to render.
  private func writeThumbnail(for drawing: PKDrawing) async throws {
    guard let plan = digitalPageThumbnailRenderPlan(inkBounds: drawing.bounds),
          let data = drawing.image(from: plan.rect, scale: plan.scale).jpegData(compressionQuality: 0.85)
    else { return }
    let store = fileStore
    let paperId = page.id
    // isolation: thumbnail encode and write off the main actor.
    try await Task.detached(priority: .utility) {
      try await store.saveThumbnail(data, paperId: paperId)
    }.value
  }

  // MARK: Actions

  @objc private func closeTapped() {
    Task { @MainActor in
      await performSave(final: true)
      paperDelegate?.paperEditorDidClose(paperId: page.id)
      dismiss(animated: true)
    }
  }

  @objc private func undoTapped() {
    canvasView.undoManager?.undo()
  }

  @objc private func redoTapped() {
    canvasView.undoManager?.redo()
  }

  @objc private func makeRegionTapped() {
    isRegionCaptureArmed.toggle()
    makeRegionBarItem?.tintColor = isRegionCaptureArmed ? FreeformPalette.captureAccent : nil
    statusLabel.text = isRegionCaptureArmed ? "Circle ink to region" : "Autosaved"
  }

  @objc private func regionsListTapped() {
    let sheet = UIAlertController(title: "Regions", message: page.regions.isEmpty ? "No regions yet. Use Make Region, then circle some ink." : nil, preferredStyle: .alert)
    for region in page.regions {
      let label = "\(digitalPageRegionAccentLabel(region)) · \(region.strokeIds.count) strokes"
      sheet.addAction(UIAlertAction(title: "Remove \(label)", style: .destructive) { [weak self] _ in
        self?.removeRegion(regionId: region.id)
      })
    }
    sheet.addAction(UIAlertAction(title: "Done", style: .cancel))
    present(sheet, animated: true)
  }

  @objc private func createObjectsTapped() {
    Task { @MainActor in
      await performSave(final: false)
      projectRows()
      var requested = 0
      for row in page.rows where row.objectId == nil && !pendingCreateRowIds.contains(row.id) {
        if let error = page.createPayloadValidationError(for: row) {
          statusLabel.text = error
          continue
        }
        pendingCreateRowIds.insert(row.id)
        paperDelegate?.paperEditorDidRequestCreate(
          paperId: page.id,
          rowId: row.id,
          rowType: row.type,
          objectId: nil,
          fields: page.createPayloadFields(for: row)
        )
        requested += 1
      }
      if requested > 0 {
        statusLabel.text = "Creating \(requested)…"
      } else if page.rows.isEmpty {
        statusLabel.text = "No regions to create from"
      }
    }
  }

  func markRowCreated(rowId: String, objectId: String, savedObjectFields: [String: String]?) {
    pendingCreateRowIds.remove(rowId)
    if let index = page.rows.firstIndex(where: { $0.id == rowId }) {
      page.rows[index].objectId = objectId
      page.rows[index].savedObjectFields = savedObjectFields
      autosaveState.markDirty(ink: false)
    }
    statusLabel.text = "Created"
    refreshRegionOverlay()
    Task { await performSave(final: false) }
  }

  func markRowCreateFailed(rowId: String, errorMessage: String?) {
    pendingCreateRowIds.remove(rowId)
    statusLabel.text = errorMessage ?? "Create failed"
  }

  // MARK: Region capture

  private func handleCapturedRegionOutline(_ stroke: PKStroke) {
    let outlinePoints = (0..<stroke.path.count).map { index -> DigitalInkPoint in
      let location = stroke.path[index].location.applying(stroke.transform)
      return DigitalInkPoint(x: Double(location.x), y: Double(location.y))
    }
    let boundingPath = digitalPageSimplifiedBoundingPath(outlinePoints)
    let liveStrokes = canvasView.drawing.strokes
    let strokeIds = syncInkTracker()
    // Bounding-box prefilter: only strokes near the lasso are converted and
    // point-in-polygon tested (full-fidelity points, not the compacted ones).
    let memberIds = digitalPageStrokeIdsInsideBoundingPath(
      boundingPath: boundingPath,
      strokeIds: strokeIds,
      bounds: inkTracker.liveBounds
    ) { index in
      digitalPaperInkStroke(from: liveStrokes[index], strokeId: strokeIds[index]).points
    }
    isRegionCaptureArmed = false
    makeRegionBarItem?.tintColor = nil
    guard !memberIds.isEmpty else {
      statusLabel.text = "No ink inside region"
      return
    }
    presentAttributePicker(boundingPath: boundingPath, memberIds: memberIds)
  }

  private struct AttributeChoice {
    var title: String
    var attribute: DigitalRegionAttribute
  }

  private func presentAttributePicker(boundingPath: [DigitalInkPoint], memberIds: [String]) {
    let choices: [AttributeChoice] = [
      AttributeChoice(title: "Title", attribute: .title),
      AttributeChoice(title: "Body", attribute: .body),
      AttributeChoice(title: "Assignee", attribute: .assignee),
      AttributeChoice(title: "Due date", attribute: .dueDate),
      AttributeChoice(title: "Urgent", attribute: .urgent),
      AttributeChoice(title: "Sketch (keep as ink)", attribute: .sketch),
    ]
    let alert = UIAlertController(title: "Region attribute", message: "\(memberIds.count) strokes captured", preferredStyle: .alert)
    for choice in choices {
      alert.addAction(UIAlertAction(title: choice.title, style: .default) { [weak self] _ in
        self?.presentGroupPicker(boundingPath: boundingPath, memberIds: memberIds, attribute: choice.attribute)
      })
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    present(alert, animated: true)
  }

  private func presentGroupPicker(boundingPath: [DigitalInkPoint], memberIds: [String], attribute: DigitalRegionAttribute) {
    if attribute == .sketch {
      addRegion(boundingPath: boundingPath, memberIds: memberIds, attribute: .sketch, groupId: digitalPageFreeformRegionGroupId(), groupType: .task)
      return
    }
    let alert = UIAlertController(title: "Add to object", message: nil, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "New task", style: .default) { [weak self] _ in
      self?.addRegion(boundingPath: boundingPath, memberIds: memberIds, attribute: attribute, groupId: digitalPageFreeformRegionGroupId(), groupType: .task)
    })
    if attribute == .title || attribute == .body {
      alert.addAction(UIAlertAction(title: "New note", style: .default) { [weak self] _ in
        self?.addRegion(boundingPath: boundingPath, memberIds: memberIds, attribute: attribute, groupId: digitalPageFreeformRegionGroupId(), groupType: .note)
      })
    }
    var seenGroups = Set<String>()
    for region in page.regions where region.attribute != .sketch {
      guard !seenGroups.contains(region.groupId) else { continue }
      seenGroups.insert(region.groupId)
      guard region.groupType == .task || attribute == .title || attribute == .body else { continue }
      let title = groupDisplayTitle(groupId: region.groupId)
      alert.addAction(UIAlertAction(title: "Add to \(title)", style: .default) { [weak self] _ in
        self?.addRegion(boundingPath: boundingPath, memberIds: memberIds, attribute: attribute, groupId: region.groupId, groupType: region.groupType)
      })
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    present(alert, animated: true)
  }

  private func groupDisplayTitle(groupId: String) -> String {
    let members = page.regions.filter { $0.groupId == groupId }
    let kind = members.first?.groupType == .note ? "Note" : "Task"
    let title = members.first(where: { $0.attribute == .title })?.semanticText ?? ""
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? "\(kind) \(groupId.suffix(4))" : "\(kind): \(String(trimmed.prefix(24)))"
  }

  private func addRegion(boundingPath: [DigitalInkPoint], memberIds: [String], attribute: DigitalRegionAttribute, groupId: String, groupType: DigitalPaperRowType) {
    let region = DigitalInkRegion(
      id: digitalPageFreeformRegionId(),
      groupId: groupId,
      groupType: groupType,
      attribute: attribute,
      strokeIds: memberIds,
      boundingPath: boundingPath
    )
    page.regions.append(region)
    regionsDidChange(status: "Region added")
    registerRegionUndo(actionName: "Add Region") { editor in
      editor.removeRegion(regionId: region.id)
    }
    if attribute != .sketch {
      scheduleRegionRecognition(regionId: region.id)
    }
  }

  /// Remove a region (and its group's unlinked draft row when it was the
  /// group's last region; linked rows stay so the object link survives).
  /// Undoable: undo puts the region and row back where they were.
  private func removeRegion(regionId: String) {
    guard let removal = digitalPageRemovingRegion(id: regionId, regions: &page.regions, rows: &page.rows) else { return }
    recognitionTasks.cancel(regionId)
    regionsDidChange(status: "Region removed")
    registerRegionUndo(actionName: "Remove Region") { editor in
      editor.restoreRegion(removal)
    }
  }

  private func restoreRegion(_ removal: DigitalPaperRegionRemoval) {
    digitalPageRestoringRegion(removal, regions: &page.regions, rows: &page.rows)
    regionsDidChange(status: "Region restored")
    registerRegionUndo(actionName: "Remove Region") { editor in
      editor.removeRegion(regionId: removal.region.id)
    }
    // Its ink may have changed while it was gone.
    regionsNeedingRecognitionCheck.insert(removal.region.id)
    scheduleRecognitionForStaleRegions()
  }

  private func regionsDidChange(status: String) {
    regionIndex = DigitalPaperRegionStrokeIndex(regions: page.regions)
    autosaveState.markDirty(ink: false)
    refreshRegionOverlay()
    statusLabel.text = status
    Task { await performSave(final: false) }
  }

  /// Region edits share the canvas undo stack with PencilKit's ink edits, so
  /// the toolbar undo/redo (and ⌘Z) walk them in order. Registering from an
  /// undo lands on the redo stack.
  private func registerRegionUndo(actionName: String, _ handler: @escaping @MainActor (FreeformPaperEditorViewController) -> Void) {
    guard mode == .edit, let undoManager = canvasView.undoManager else { return }
    undoManager.registerUndo(withTarget: self) { editor in
      MainActor.assumeIsolated { handler(editor) }
    }
    undoManager.setActionName(actionName)
  }

  // MARK: Region overlay

  /// Only regions whose outline, accent or label changed are re-laid out.
  private func refreshRegionOverlay() {
    overlayView.apply(digitalPageRegionOverlayItems(regions: page.regions, rows: page.rows))
  }

  // MARK: Drawing changes

  private func handleInkTouchActivityChanged(isActive: Bool) {
    isInkInputActive = isActive
    if isActive { inkTouchSinceLastChange = true }
    if !isActive {
      scheduleRecognitionForStaleRegions()
    }
  }

  /// Feed the drawing's strokes (cached snapshots) to the tracker. Pass
  /// `acknowledgingNewStrokes: false` from passes that only read the drawing;
  /// the drawing-change handler acknowledges.
  @discardableResult
  private func updateInkTracker(_ drawing: PKDrawing, acknowledgingNewStrokes: Bool) -> DigitalPaperFreeformInkChange {
    let strokes = drawing.strokes
    let change = inkTracker.update(
      strokeCache.snapshots(of: strokes),
      acknowledgingNewStrokes: acknowledgingNewStrokes
    )
    strokeCache.trim(liveStrokeCount: strokes.count)
    return change
  }

  /// Bring the tracker in line with the canvas (hash lookups when nothing
  /// changed) and return the live ids, index-aligned with the drawing.
  @discardableResult
  private func syncInkTracker() -> [String] {
    applyInkChange(updateInkTracker(canvasView.drawing, acknowledgingNewStrokes: false))
    return inkTracker.liveIds
  }

  /// Region upkeep for one change, visiting only regions that own a touched
  /// stroke: erased strokes leave their regions, outlines follow ink moved
  /// as a whole, and only regions that lost ink are queued for HTR.
  private func applyInkChange(_ change: DigitalPaperFreeformInkChange) {
    guard !change.isEmpty else { return }
    autosaveState.markDirty(ink: true)
    let update = digitalPageFreeformRegionsApplying(change, to: page.regions, index: regionIndex)
    if update.hasChanges {
      page.regions = update.regions
      if !update.membershipChangedRegionIds.isEmpty || !update.droppedRegionIds.isEmpty {
        regionIndex = DigitalPaperRegionStrokeIndex(regions: page.regions)
      }
      regionsNeedingRecognitionCheck.formUnion(update.membershipChangedRegionIds)
      refreshRegionOverlay()
    }
    growContent(toInclude: change.grownBounds)
  }

  private func pruneErasedStrokesFromRegions(liveStrokeIds: Set<String>) {
    let pruned = digitalPageRegionsPruningMissingStrokes(page.regions, liveStrokeIds: liveStrokeIds)
    guard pruned != page.regions else { return }
    page.regions = pruned
    regionIndex = DigitalPaperRegionStrokeIndex(regions: page.regions)
  }

  // MARK: Per-region HTR

  /// HTR staleness check. Only regions whose membership changed are checked
  /// per drawing change; `all` (on appear) checks every region once.
  private func scheduleRecognitionForStaleRegions(all: Bool = false) {
    guard mode == .edit else { return }
    syncInkTracker()
    let candidates = all ? Set(page.regions.map(\.id)) : regionsNeedingRecognitionCheck
    regionsNeedingRecognitionCheck.removeAll()
    guard !candidates.isEmpty else { return }
    for region in page.regions where region.attribute != .sketch && candidates.contains(region.id) {
      let current = Set(region.strokeIds.filter(inkTracker.isLive))
      let decision = digitalPageRecognitionDecision(
        change: DigitalPaperDirtyCellChange(textFingerprints: current),
        currentTextFingerprints: current,
        lastRecognizedTextStrokeFingerprint: region.lastRecognizedTextStrokeFingerprint
      )
      if decision.shouldRunOCR {
        scheduleRegionRecognition(regionId: region.id)
      }
    }
  }

  private func scheduleRegionRecognition(regionId: String) {
    guard mode == .edit else { return }
    guard !recognitionTasks.isClosed else { return }
    let version = Date()
    recognitionVersions[regionId] = version
    setRegionPhase(regionId: regionId, phase: .htrWait)
    recognitionTasks.start(regionId) { [weak self] in
      // Same 0.5 s debounce as grid cells; pauses while the pencil is down.
      try? await Task.sleep(nanoseconds: 500_000_000) // best-effort: a cancelled wait ends the pause
      guard let self, !Task.isCancelled, self.recognitionVersions[regionId] == version else { return }
      guard !self.isInkInputActive else { return }
      await self.runRegionRecognition(regionId: regionId, version: version)
    }
  }

  private func setRegionPhase(regionId: String, phase: HandwritingRecognitionPhase?) {
    guard let index = page.regions.firstIndex(where: { $0.id == regionId }) else { return }
    page.regions[index] = page.regions[index].settingRecognitionPhase(phase)
    refreshRegionOverlay()
    emitRegionRecognitionUpdate(page.regions[index])
  }

  private func runRegionRecognition(regionId: String, version: Date) async {
    guard let region = page.regions.first(where: { $0.id == regionId }), region.attribute != .sketch else { return }
    let liveDrawing = canvasView.drawing
    let liveIds = syncInkTracker()
    let memberFingerprints = Set(region.strokeIds).intersection(liveIds)
    guard !memberFingerprints.isEmpty else {
      applyRegionRecognitionFailure(regionId: regionId, message: "Region has no remaining ink.")
      return
    }
    let textStrokeFingerprint = digitalPageTextStrokeFingerprint(memberFingerprints)

    let memberDrawing = PKDrawing(strokes: zip(liveDrawing.strokes, liveIds).filter { memberFingerprints.contains($0.1) }.map(\.0))
    // Crop around where the member ink is now (it may have been lasso-moved
    // away from the region outline); fall back to the outline.
    let cropBase: CGRect
    if !memberDrawing.bounds.isEmpty {
      cropBase = memberDrawing.bounds
    } else if let rect = digitalPageBoundingPathRect(region.boundingPath) {
      cropBase = CGRect(x: rect.x, y: rect.y, width: max(1, rect.width), height: max(1, rect.height))
    } else {
      return
    }
    let cropRect = cropBase.insetBy(dx: -10, dy: -10)
    let scale = UIScreen.main.scale
    let inkImage = memberDrawing.image(from: cropRect, scale: scale)
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = scale
    format.opaque = true
    let size = CGSize(width: max(1, cropRect.width), height: max(1, cropRect.height))
    let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
      UIColor.white.setFill()
      context.fill(CGRect(origin: .zero, size: size))
      inkImage.draw(in: CGRect(origin: .zero, size: size))
    }
    guard let cgImage = image.cgImage else { return }

    setRegionPhase(regionId: regionId, phase: .htr)
    do {
      let text = try await Self.performVisionTextRecognition(cgImage: cgImage)
      guard !Task.isCancelled, recognitionVersions[regionId] == version else { return }
      let extractedText = digitalPageExtractedTextOrPlaceholder(text)
      var generatedText: String?
      var errorMessage: String?
      if extractedText != digitalPageNoExtractedTextPlaceholder {
        setRegionPhase(regionId: regionId, phase: .normWait)
        setRegionPhase(regionId: regionId, phase: .norm)
        let normalization = await normalizedRegionText(attribute: region.attribute, groupType: region.groupType, rawText: extractedText)
        generatedText = normalization.text
        errorMessage = normalization.errorMessage
      }
      guard !Task.isCancelled, recognitionVersions[regionId] == version else { return }
      // Stale-result rejection: strokes changed while HTR ran → go again.
      syncInkTracker()
      let liveNow = Set((page.regions.first(where: { $0.id == regionId })?.strokeIds ?? []).filter(inkTracker.isLive))
      if liveNow != memberFingerprints {
        scheduleRegionRecognition(regionId: regionId)
        return
      }
      guard let index = page.regions.firstIndex(where: { $0.id == regionId }) else { return }
      if let errorMessage {
        page.regions[index] = page.regions[index].markingRecognitionFailed(errorMessage)
        page.regions[index].extractedText = extractedText
        page.regions[index].lastRecognizedTextStrokeFingerprint = textStrokeFingerprint
      } else {
        page.regions[index] = page.regions[index].applyingRecognition(
          text: extractedText,
          generatedText: generatedText,
          textStrokeFingerprint: textStrokeFingerprint
        )
      }
      autosaveState.markDirty(ink: false)
      refreshRegionOverlay()
      emitRegionRecognitionUpdate(page.regions[index])
      await performSave(final: false)
    } catch {
      applyRegionRecognitionFailure(regionId: regionId, message: error.localizedDescription)
    }
  }

  private func applyRegionRecognitionFailure(regionId: String, message: String) {
    guard let index = page.regions.firstIndex(where: { $0.id == regionId }) else { return }
    page.regions[index] = page.regions[index].markingRecognitionFailed(message)
    autosaveState.markDirty(ink: false)
    refreshRegionOverlay()
    emitRegionRecognitionUpdate(page.regions[index])
  }

  private struct RegionNormalization {
    var text: String?
    var errorMessage: String?
  }

  /// Attribute-specific normalization mirrors the grid cell dispatch: title
  /// and body go through the MLX cleanup prompt, due dates through the date
  /// phrase normalizer, urgent through the strict matcher, assignee through
  /// the "me"/"i" alias (full person fuzzy lookup lands with the grouping UI).
  private func normalizedRegionText(attribute: DigitalRegionAttribute, groupType: DigitalPaperRowType, rawText: String) async -> RegionNormalization {
    let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return RegionNormalization(text: nil, errorMessage: nil) }
    switch attribute {
    case .title, .body:
      guard let modelId = await PoutineMLXModels.paperNormalizationModelId(selectedModelId: selectedModelId) else {
        return RegionNormalization(text: nil, errorMessage: MobileModelCatalog.paperNormalizationNeedsModelHint)
      }
      let prompt = digitalPageGeneratedTitleBodyPrompt(rawText: text, rowType: groupType)
      await Self.normalizationGate.acquire()
      do {
        let response: String = try await modelRunner.respond(modelId: modelId, prompt: prompt)
        await Self.normalizationGate.release()
        let generated = response.trimmingCharacters(in: .whitespacesAndNewlines)
          .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
        return RegionNormalization(text: generated.isEmpty ? nil : generated, errorMessage: nil)
      } catch {
        await Self.normalizationGate.release()
        return RegionNormalization(text: nil, errorMessage: nil)
      }
    case .assignee:
      if let personId = digitalPageCurrentUserAliasPersonId(text, currentUserId: currentUserId) {
        return RegionNormalization(text: personId, errorMessage: nil)
      }
      if text.hasPrefix(VaultObjectDirectories.idStart("person")) {
        return RegionNormalization(text: text, errorMessage: nil)
      }
      return RegionNormalization(text: text, errorMessage: nil)
    case .dueDate:
      guard let dueDate = digitalPageNormalizeDueDatePhrase(text, currentDate: Date(), calendar: .current).dueDate else {
        return RegionNormalization(text: digitalPageNoExtractedTextPlaceholder, errorMessage: "Unable to normalize \"\(text)\" as a due date.")
      }
      return RegionNormalization(text: dueDate, errorMessage: nil)
    case .urgent:
      guard digitalPageUrgentValue(text) || digitalPageUrgentNoValue(text) else {
        return RegionNormalization(text: digitalPageNoExtractedTextPlaceholder, errorMessage: "Urgent must exactly match T, ✓, ✔, Y, X, yes, N, or no.")
      }
      return RegionNormalization(text: digitalPageUrgentValue(text) ? "Yes" : "No", errorMessage: nil)
    case .sketch:
      return RegionNormalization(text: nil, errorMessage: nil)
    }
  }

  private func emitRegionRecognitionUpdate(_ region: DigitalInkRegion) {
    guard let cellKey = region.attribute.projectedCellKey else { return }
    paperDelegate?.paperEditorDidUpdateRecognition(
      paperId: page.id,
      rowId: region.groupId,
      cellKey: cellKey.rawValue,
      status: region.recognitionStatus,
      phase: region.recognitionPhase,
      text: region.semanticText,
      errorMessage: region.recognitionError
    )
  }

  private nonisolated static func performVisionTextRecognition(cgImage: CGImage) async throws -> String {
    try await DigitalPaperTextRecognizer.recognizeText(in: cgImage, gate: visionGate)
  }
}

// MARK: - PKCanvasViewDelegate

extension FreeformPaperEditorViewController: PKCanvasViewDelegate {
  func canvasViewDrawingDidChange(_ canvas: PKCanvasView) {
    guard canvas === canvasView, !isRemovingCaptureStroke, !isApplyingDiskInk else { return }

    let change = updateInkTracker(canvas.drawing, acknowledgingNewStrokes: true)
    let touched = inkTouchSinceLastChange
    inkTouchSinceLastChange = isInkInputActive
    if isRegionCaptureArmed,
       let capturedIndex = digitalPageCaptureOutlineIndex(
         previousStrokeCount: acknowledgedStrokeCount,
         resolution: change.resolution,
         inkTouchSinceLastChange: touched
       ) {
      // Consume the outline stroke: remove it from the drawing before
      // anything else sees it as ink.
      let captured = canvas.drawing.strokes[capturedIndex]
      var remaining = canvas.drawing.strokes
      remaining.remove(at: capturedIndex)
      isRemovingCaptureStroke = true
      canvas.drawing = PKDrawing(strokes: remaining)
      isRemovingCaptureStroke = false
      drawing = canvas.drawing
      let removal = updateInkTracker(canvas.drawing, acknowledgingNewStrokes: true)
      acknowledgedStrokeCount = inkTracker.liveIds.count
      applyInkChange(change)
      applyInkChange(removal)
      handleCapturedRegionOutline(captured)
      return
    }

    drawing = canvas.drawing
    acknowledgedStrokeCount = inkTracker.liveIds.count
    applyInkChange(change)
    if !isInkInputActive {
      scheduleRecognitionForStaleRegions()
    }
    autosaveTimer?.fireDate = Date().addingTimeInterval(Self.autosaveInterval)
  }
}
