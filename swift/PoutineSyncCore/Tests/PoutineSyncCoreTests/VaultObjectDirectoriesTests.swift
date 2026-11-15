import Testing
@testable import PoutineSyncCore

@Test func everyNamedDirectoryIsAKindsOwn() {
  for name in [VaultObjectDirectories.person, VaultObjectDirectories.project, VaultObjectDirectories.task, VaultObjectDirectories.paper] {
    #expect(VaultObjectDirectories.all.contains(name))
    #expect(VaultObjectDirectories.kindByDirectory[name] == name)
  }
}

@Test func aPathResolvesToItsKind() {
  #expect(VaultObjectDirectories.kind(forPath: "task/task_1.toml") == "task")
  #expect(VaultObjectDirectories.kind(forPath: "chat/chat_1.json") == nil)
}
