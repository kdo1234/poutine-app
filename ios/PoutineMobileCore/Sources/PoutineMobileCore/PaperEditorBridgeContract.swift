import Foundation
import PoutineSyncCore
import PoutineCapture

/// The JS <-> native contract for the PencilKit paper editor, defined once
/// in `shared/contracts/paper-editor/*.json` and asserted from both sides
/// (`PaperEditorBridgeContractTests` here, `poutinePaperEditorContract.test.ts`
/// in TS). The plugin in PoutinePlugins must build every inbound request and
/// outbound event through this type so the key names cannot drift again (the
/// `paperId` -> `paperId` rename broke the editor silently).
///
/// Every message and event names the paper with `paperId`, and only with it
/// (PROD-2: JS and native ship together). The on-disk sidecar uses `paperId`
/// and row `id` (`DigitalPaperInkDocument`, STORE-6). It does not read
/// `paperId` or `rowId`.
public enum PaperEditorBridgeContract {
  /// Plugin name, methods and events come from the generated contract
  /// (shared/contracts/native/plugins/PoutinePaperEditor.json).
  public static let jsName = NativePluginContracts.PoutinePaperEditor.jsName
  public static let webKitHandlerName = "poutinePaperEditor"
  public static let idKey = "paperId"
  public static let windowEventPrefix = "poutinePaperEditor:"
  public static let methodNames = NativePluginContracts.PoutinePaperEditor.methods
  public static let eventNames = NativePluginContracts.PoutinePaperEditor.events
  /// The `action`s the WebKit handler accepts (contract.json `webKitActions`).
  public static let webKitActions = ["markRowCreated", "markRowCreateFailed", "markPersonCreated", "markPersonCreateFailed"]

  public typealias Lookup = (String) -> Any?

  /// Paper id from a message body (`paperId`). The id names files (`paper/<id>.toml`,
  /// `.pkdrawing`, thumbnails), so one that isn't a safe single path component
  /// (`VaultPathContainment.isSafeIdentifier`) is treated as absent.
  public static func paperId(in lookup: Lookup) -> String? {
    guard let value = lookup(idKey) as? String, !value.isEmpty else { return nil }
    return VaultPathContainment.isSafeIdentifier(value) ? value : nil
  }

  /// True when the message names a paper id that `paperId(in:)` refused as unsafe, so a
  /// caller rejects it instead of treating it as "no id given".
  public static func hasUnsafePaperId(in lookup: Lookup) -> Bool {
    guard let value = lookup(idKey) as? String, !value.isEmpty else { return false }
    return !VaultPathContainment.isSafeIdentifier(value)
  }

  public static func paperId(in body: [String: Any]) -> String? {
    paperId(in: { body[$0] })
  }

  /// A non-empty `root` the message named, or nil when it named none.
  static func namedRoot(in lookup: Lookup) -> String? {
    guard let value = lookup("root") as? String, !value.isEmpty else { return nil }
    return value
  }

  // MARK: Inbound (JS -> native)

  public struct OpenRequest: Equatable, Sendable {
    public var paperId: String
    public var title: String?
    public var mode: String
    public var currentUserId: String
    /// The panel's current layout (unsaved draft included); nil from older JS.
    public var layout: DigitalPaperLayout?
    /// The mlx model id the app has selected (AI8); nil when the selected model is not an on-device one.
    public var modelId: String?
    /// The vault folder the call names. Nil when the message omitted it; the plugin then refuses
    /// the call instead of using whichever vault is primary.
    public var root: String?

    public init(paperId: String, title: String? = nil, mode: String = "edit", currentUserId: String = "", layout: DigitalPaperLayout? = nil, modelId: String? = nil, root: String? = nil) {
      self.paperId = paperId
      self.title = title
      self.mode = mode
      self.currentUserId = currentUserId
      self.layout = layout
      self.modelId = modelId
      self.root = root
    }

    public init?(lookup: Lookup) {
      guard let paperId = PaperEditorBridgeContract.paperId(in: lookup) else { return nil }
      self.init(
        paperId: paperId,
        title: lookup("title") as? String,
        mode: (lookup("mode") as? String) ?? "edit",
        currentUserId: (lookup("currentUserId") as? String) ?? "",
        layout: (lookup("layout") as? String).flatMap(DigitalPaperLayout.init(rawValue:)),
        modelId: (lookup("modelId") as? String).flatMap { $0.isEmpty ? nil : $0 },
        root: PaperEditorBridgeContract.namedRoot(in: lookup)
      )
    }

    public init?(body: [String: Any]) {
      self.init(lookup: { body[$0] })
    }
  }

  public struct RowCreatedAck: Equatable, Sendable {
    public var paperId: String
    public var rowId: String
    public var objectId: String
    public var fields: [String: String]?

    public init(paperId: String, rowId: String, objectId: String, fields: [String: String]? = nil) {
      self.paperId = paperId
      self.rowId = rowId
      self.objectId = objectId
      self.fields = fields
    }

    public init?(lookup: Lookup) {
      guard let paperId = PaperEditorBridgeContract.paperId(in: lookup),
            let rowId = lookup("rowId") as? String,
            let objectId = lookup("objectId") as? String else { return nil }
      self.init(paperId: paperId, rowId: rowId, objectId: objectId, fields: lookup("fields") as? [String: String])
    }

    public init?(body: [String: Any]) {
      self.init(lookup: { body[$0] })
    }
  }

  public struct RowCreateFailedAck: Equatable, Sendable {
    public var paperId: String
    public var rowId: String
    public var errorMessage: String?

    public init(paperId: String, rowId: String, errorMessage: String? = nil) {
      self.paperId = paperId
      self.rowId = rowId
      self.errorMessage = errorMessage
    }

    public init?(lookup: Lookup) {
      guard let paperId = PaperEditorBridgeContract.paperId(in: lookup),
            let rowId = lookup("rowId") as? String else { return nil }
      self.init(paperId: paperId, rowId: rowId, errorMessage: lookup("errorMessage") as? String)
    }

    public init?(body: [String: Any]) {
      self.init(lookup: { body[$0] })
    }
  }

  /// The person a row's "Add person" asked for (event `paperPersonCreated`) is saved: only now
  /// may the row hold its id (KIND-3: a row never names a person that was never written).
  public struct PersonCreatedAck: Equatable, Sendable {
    public var paperId: String
    public var rowId: String
    public var personId: String

    public init(paperId: String, rowId: String, personId: String) {
      self.paperId = paperId
      self.rowId = rowId
      self.personId = personId
    }

    public init?(lookup: Lookup) {
      guard let paperId = PaperEditorBridgeContract.paperId(in: lookup),
            let rowId = lookup("rowId") as? String,
            let personId = lookup("personId") as? String, !personId.isEmpty else { return nil }
      self.init(paperId: paperId, rowId: rowId, personId: personId)
    }

    public init?(body: [String: Any]) {
      self.init(lookup: { body[$0] })
    }
  }

  /// The person a row's "Add person" asked for could not be saved: the row keeps its text.
  public struct PersonCreateFailedAck: Equatable, Sendable {
    public var paperId: String
    public var rowId: String
    public var personId: String
    public var errorMessage: String?

    public init(paperId: String, rowId: String, personId: String, errorMessage: String? = nil) {
      self.paperId = paperId
      self.rowId = rowId
      self.personId = personId
      self.errorMessage = errorMessage
    }

    public init?(lookup: Lookup) {
      guard let paperId = PaperEditorBridgeContract.paperId(in: lookup),
            let rowId = lookup("rowId") as? String,
            let personId = lookup("personId") as? String, !personId.isEmpty else { return nil }
      self.init(paperId: paperId, rowId: rowId, personId: personId, errorMessage: lookup("errorMessage") as? String)
    }

    public init?(body: [String: Any]) {
      self.init(lookup: { body[$0] })
    }
  }

  public struct CreatePageRequest: Equatable, Sendable {
    public var paperId: String?
    public var date: String?
    public var name: String?
    public var layout: DigitalPaperLayout
    /// The vault folder the call names. Nil when the message omitted it.
    public var root: String?

    public init(paperId: String? = nil, date: String? = nil, name: String? = nil, layout: DigitalPaperLayout = .grid, root: String? = nil) {
      self.paperId = paperId
      self.date = date
      self.name = name
      self.layout = layout
      self.root = root
    }

    public init?(lookup: Lookup) {
      self.init(
        paperId: PaperEditorBridgeContract.paperId(in: lookup),
        date: lookup("date") as? String,
        name: lookup("name") as? String,
        layout: (lookup("layout") as? String) == DigitalPaperLayout.freeform.rawValue ? .freeform : .grid,
        root: PaperEditorBridgeContract.namedRoot(in: lookup)
      )
    }

    public init?(body: [String: Any]) {
      self.init(lookup: { body[$0] })
    }
  }

  /// A message posted to the `poutinePaperEditor` WebKit handler: an `action`
  /// selects a row or person acknowledgement; no action means "open".
  public enum WebKitMessage: Equatable, Sendable {
    case open(OpenRequest)
    case rowCreated(RowCreatedAck)
    case rowCreateFailed(RowCreateFailedAck)
    case personCreated(PersonCreatedAck)
    case personCreateFailed(PersonCreateFailedAck)

    public init?(body: Any) {
      guard let body = body as? [String: Any] else { return nil }
      switch body["action"] as? String {
      case "markRowCreated":
        guard let ack = RowCreatedAck(body: body) else { return nil }
        self = .rowCreated(ack)
      case "markRowCreateFailed":
        guard let ack = RowCreateFailedAck(body: body) else { return nil }
        self = .rowCreateFailed(ack)
      case "markPersonCreated":
        guard let ack = PersonCreatedAck(body: body) else { return nil }
        self = .personCreated(ack)
      case "markPersonCreateFailed":
        guard let ack = PersonCreateFailedAck(body: body) else { return nil }
        self = .personCreateFailed(ack)
      case nil:
        guard let request = OpenRequest(body: body) else { return nil }
        self = .open(request)
      default:
        return nil
      }
    }
  }

  // MARK: Results

  public static func openResult(paperId: String, canEdit: Bool) -> [String: Any] {
    ["ok": true, "canEdit": canEdit, idKey: paperId]
  }

  public static func createPageResult(paperId: String, updatedAt: Date) -> [String: Any] {
    ["ok": true, idKey: paperId, "updatedAt": iso8601(updatedAt)]
  }

  // MARK: Outbound events (native -> JS)

  public static func paperSavedEvent(
    paperId: String,
    updatedAt: Date,
    relatedTaskIds: [String],
    relatedNoteIds: [String],
    sizeWarning: DigitalPaperSizeWarning?,
    inkDocument: DigitalPaperInkDocument?
  ) -> [String: Any] {
    var data: [String: Any] = [
      idKey: paperId,
      "updatedAt": iso8601(updatedAt),
      "relatedTaskIds": relatedTaskIds,
      "relatedNoteIds": relatedNoteIds,
    ]
    if let sizeWarning {
      data["sizeWarning"] = ["severity": sizeWarning.severity.rawValue, "message": sizeWarning.message]
    }
    if let inkDocument,
       let json = SurfacedMobileFailure.optional("mobile.paper_editor_bridge_contract.json_object", { try JSONSerialization.jsonObject(with: inkDocument.encodedJSON()) }) as? [String: Any] {
      data["inkDocument"] = json
    }
    return data
  }

  public static func recognitionUpdatedEvent(
    paperId: String,
    rowId: String?,
    cellKey: String,
    status: HandwritingRecognitionStatus,
    phase: HandwritingRecognitionPhase?,
    text: String,
    errorMessage: String?
  ) -> [String: Any] {
    var data: [String: Any] = [
      idKey: paperId,
      "cellKey": cellKey,
      "status": status.rawValue,
      "text": text,
    ]
    if let rowId { data["rowId"] = rowId }
    if let phase { data["phase"] = phase.rawValue }
    if let errorMessage { data["errorMessage"] = errorMessage }
    return data
  }

  public static func rowCreateRequestedEvent(
    paperId: String,
    rowId: String,
    rowType: DigitalPaperRowType,
    objectId: String?,
    fields: [String: String]
  ) -> [String: Any] {
    var data: [String: Any] = [
      idKey: paperId,
      "rowId": rowId,
      "rowType": rowType.rawValue,
      "fields": fields,
    ]
    if let objectId { data["objectId"] = objectId }
    return data
  }

  public static func personCreatedEvent(paperId: String, rowId: String, personId: String, firstName: String, lastName: String) -> [String: Any] {
    [idKey: paperId, "rowId": rowId, "personId": personId, "firstName": firstName, "lastName": lastName]
  }

  public static func paperClosedEvent(paperId: String) -> [String: Any] {
    [idKey: paperId]
  }

  /// STORE-10: milliseconds, as the paper's `updatedAt` must pass the read model's
  /// `utc-instant` check (`new Date().toISOString()` form).
  private static func iso8601(_ date: Date) -> String {
    UtcTimestamp.string(from: date)
  }
}
