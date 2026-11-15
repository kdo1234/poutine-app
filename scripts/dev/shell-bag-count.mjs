// Counts handler-named entries in the object literals of AppShellInner.tsx that hold six or more of them
// (the dependency bags the action registry replaces; docs/design/action-registry.md "The guard").
// Usage: node scripts/dev/shell-bag-count.mjs [file] [--json]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const HANDLER_NAME = /^(open|close|set|handle|toggle|save|create|delete|rename|run|reload|refresh|choose|select|start|stop|move|add|remove|show|hide|focus|apply|reset|submit|cancel|on)[A-Z]/
export const MIN_BAG_ENTRIES = 6
// Owners that stay as bag entries, each with its reason (the Known gap list in docs/design/action-registry.md).
export const ALLOWED = {
  vaultOpsRef: 'AR-7 owner: the ref the vault boot hook fills; the registry handlers read it',
  setRecoveryMessage: 'a notice setter, owned by the notice channel (FU-NOTICE-CHANNEL-DESIGN), not an action',
  showAppError: 'the notice channel (FU-NOTICE-CHANNEL-DESIGN): a notice sink every owner calls, not an app action',
  deleteGatePorts: 'a port factory the delete owner builds (ports are values handed to the delete runner), not an action',
  deleteOperationPorts: 'a port factory the delete owner builds (ports are values handed to the delete runner), not an action',
  saveManyObjectMutations: 'the persistence owner function: the object save pipeline itself, which registry handlers call, not an app action',
  saveObjectMutation: 'the persistence owner function (the object save pipeline itself, like saveManyObjectMutations): registry handlers and orchestrator ports call it, it is not an app action',
  showDeleteBlocked: 'a notice sink (the delete-blocked message on the notice channel, FU-NOTICE-CHANNEL-DESIGN) the delete owners call, not an app action',
  showServerConnectionError: 'a notice sink (the server connection error on the notice channel, FU-NOTICE-CHANNEL-DESIGN) the chat adapter calls, not an app action',
  showChatResponseNotification: 'a notice sink (the desktop notification the notifications owner posts when a chat reply lands) the chat adapter calls, not an app action',
  onLockSettingsLoaded: 'an owner input callback: the settings boot hook calls it when the lock settings load, so the lock owner can react; an event, not an app action',
  onPrimaryCopy: 'an owner input callback: the vault boot hook reports a primary-copy event to the mounted-vaults owner; an event, not an app action',
  onIncomingWorkspaceObjects: 'an owner input callback: the vault boot hook reports objects that arrive from disk to the draft and cache owners; an event, not an app action',
  applySavedTabLayoutRef: 'a late-bound port ref the settings boot hook reads to hand the saved tab layout to its applier (like vaultOpsRef); a port, not an app action',
  openPanelMenu: 'a state value (the open panel menu), not a handler; the counter cannot tell a state value from a handler by name',
  openPanelMenuTimerRef: 'a value ref (a timer handle), not a function',
  openPanelMenuPointerRef: 'a value ref (pointer coordinates), not a function',
  deleteSeries: 'a ports object (chainMembers, showMessage, choose, archive, runSeries) the task delete hook reads, like deleteGatePorts: values handed to a hook, not an app action',
  runChatTaskExtractionRequest: 'a model request runner the AI task helpers owner binds to the vault model settings and the chat adapter awaits for its reply; a service function that returns the model response, not an app action',
  runNaturalTaskCreationRequest: 'a model request runner the AI task helpers owner binds to the vault model settings and the chat adapter awaits for its reply; a service function that returns the model response, not an app action',
  resetListPanelState: 'an owner input callback: the vault boot hook calls it when the mounted vault changes so the list filter and calendar view owners drop the old vault filters; a reset event over state two hooks own, not an app action',
  deleteOperationEntriesRef: 'a value ref (the recorded delete entries array), not a function',
  stopOneShotRecordingIfClosing: 'a member of the ReleaseClosingPanelsDeps port object (what a closing panel releases), spread into the tab mutator and close runner inputs: a port the close owners call, not an app action',
  saveWorkspacePanelBeforeClose: 'a member of the ReleaseClosingPanelsDeps port object (what a closing panel releases), spread into the tab mutator and close runner inputs: a port the close owners call, not an app action',
  openNamedObjectDraft: 'returns a draft id synchronously, which a registry action (async outcome) cannot give; APP-1 Known gap',
}


// An object literal passed to a register*Actions(...) call is a registration of the action owner's handlers, not a bag threaded to children.
function isRegistration(node) {
  const call = node.parent
  return ts.isCallExpression(call) && call.arguments.includes(node) && ts.isIdentifier(call.expression) && /^register[A-Za-z]*Actions?$/.test(call.expression.text)
}

function entryName(p) {
  if (ts.isShorthandPropertyAssignment(p)) return p.name.text
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return p.name.text
  return null
}

// Object literals bound to a const in this file, by name: a spread of one of them (`...releaseClosing`) brings its keys into the bag.
function localObjectLiterals(sf) {
  const found = new Map()
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isObjectLiteralExpression(node.initializer)) found.set(node.name.text, node.initializer)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

// A property's own name, or for `...obj` of a local object literal the names of that object's own entries (one level, no cycles).
function propertyNames(p, ownObjects, seen = new Set()) {
  if (ts.isSpreadAssignment(p) && ts.isIdentifier(p.expression) && ownObjects.has(p.expression.text) && !seen.has(p.expression.text)) {
    seen.add(p.expression.text)
    return ownObjects.get(p.expression.text).properties.flatMap((q) => propertyNames(q, ownObjects, seen))
  }
  return [entryName(p)]
}

export function countShellBags(source, fileName = 'AppShellInner.tsx') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const bags = []
  const ownObjects = localObjectLiterals(sf)
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node) && !isRegistration(node)) {
      const names = node.properties.flatMap((p) => propertyNames(p, ownObjects)).filter((n) => n && HANDLER_NAME.test(n))
      if (names.length >= MIN_BAG_ENTRIES) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1
        bags.push({ line, names })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  const entries = bags.flatMap((b) => b.names)
  const counted = entries.filter((n) => !(n in ALLOWED))
  return { bags, total: counted.length, setters: counted.filter((n) => n.startsWith('set')).length, actions: counted.filter((n) => !n.startsWith('set')).length, allowed: entries.length - counted.length }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'src/app/AppShellInner.tsx'
  const r = countShellBags(readFileSync(file, 'utf8'), file)
  if (process.argv.includes('--json')) console.log(JSON.stringify(r))
  else console.log(`bags ${r.bags.length} entries ${r.total} actions ${r.actions} setters ${r.setters} allowed ${r.allowed}`)
}
