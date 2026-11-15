import Foundation
import Testing
@testable import PoutineRegistry

@Test func decodesEveryKind() throws {
  struct KindDocument: Decodable { let order: [String] }
  let document = try JSONDecoder().decode(KindDocument.self, from: Data(KindRegistry.generatedJSON.utf8))
  #expect(KindRegistry.kinds.map(\.name) == document.order)
  #expect(KindRegistry.kinds.first?.name == "person")
}

@Test func theExtraFolderIsChat() {
  #expect(KindRegistry.extraFolders == ["chat"])
}

@Test func everyKindsFolderIsItsName() {
  for kind in KindRegistry.kinds {
    #expect(kind.directory == kind.name)
  }
}

@Test func idStartGivesTheKindsIdStart() {
  #expect(KindRegistry.idStart("person") == "person_")
  #expect(KindRegistry.idStart("paper") == "paper_")
  #expect(KindRegistry.idStart("source") == "source_")
}
