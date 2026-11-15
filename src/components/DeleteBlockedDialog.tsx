import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import '../styles/delete-blocked.css'
import { isPhoneDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import { deleteBlockedSnapshot, settleDeleteBlocked, subscribeDeleteBlocked, type DeleteBlockedRequest, type DeleteSelectOffer } from '../app/deleteBlockedDialogStore'
import { selectTooResult } from '../app/deleteGate'
import { isObjectKind, objectKindDisplayName } from '../domain/objectKindConfig'
import { CenteredPopup } from './CenteredPopup'
import { CheckboxInput } from './FormAtoms'
import { rowStarts, windowRange } from './listWindowModel'
import { TextButton } from './TextButton'

type OfferNode = DeleteSelectOffer['nodes'] extends Map<string, infer Node> ? Node : never

const kindLabel = (kind: string) => isObjectKind(kind) ? objectKindDisplayName(kind) : 'Chat'
const overCapLine = 'More than 2,000 objects link here, directly or through others. Archive it instead.'
const rowHeight = { desktop: 32, phone: 44 }

type DialogRow = { key: string; group: string; nodes: OfferNode[] } | { key: string; node: OfferNode }

/** One group row per kind, each followed by its nodes, in the order the gather found them. */
function dialogRows(offer: DeleteSelectOffer): DialogRow[] {
  const groups = new Map<string, OfferNode[]>()
  for (const node of offer.nodes.values()) {
    const group = groups.get(node.kind) ?? []
    group.push(node)
    groups.set(node.kind, group)
  }
  return [...groups].flatMap(([kind, nodes]) => [{ key: `group:${kind}`, group: kind, nodes }, ...nodes.map((node) => ({ key: node.id, node }))])
}

/** What the unchecked rows keep: `Keeping A also keeps B and 2 more.` */
function keptLine(offer: DeleteSelectOffer, selected: ReadonlySet<string>, result: ReadonlySet<string>): string | null {
  const kept = [...selected].filter((id) => !result.has(id))
  if (kept.length === 0) return null
  const linkersOf = (id: string) => [...offer.linksTo].filter(([, targets]) => targets.has(id)).map(([from]) => from).filter((from) => !result.has(from))
  // The cause is a row left unchecked: the first kept row with one is named, else any linker that stays.
  const first = kept.find((id) => linkersOf(id).some((from) => !selected.has(from))) ?? kept[0]
  const holder = first ? (linkersOf(first).find((from) => !selected.has(from)) ?? linkersOf(first)[0]) : undefined
  const title = (id: string | undefined) => (id ? offer.nodes.get(id)?.title : undefined) ?? id ?? 'something'
  const more = kept.length > 1 ? ` and ${kept.length - 1} more` : ''
  return `Keeping ${title(holder)} also keeps ${title(first)}${more}.`
}

function LinkerList({ request }: { request: DeleteBlockedRequest }) {
  const kinds = [...new Set(request.linkers.map((linker) => linker.kind))]
  return (
    <>
      {kinds.map((kind) => (
        <section key={kind} className="delete-blocked-group">
          <h3 className="delete-blocked-heading">{kindLabel(kind)}</h3>
          <ul className="delete-blocked-list">
            {request.linkers.filter((linker) => linker.kind === kind).map((linker) => (
              <li key={linker.id} className="delete-blocked-row">
                <TextButton variant="subtle" disabled={linker.unreadable} onClick={() => settleDeleteBlocked({ action: 'open', kind: linker.kind, id: linker.id })}>{linker.title}</TextButton>
                {linker.archived ? <span className="delete-blocked-tag">Archived</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {request.holders.map((holder) => <p key={holder.id} className="delete-blocked-holder">{holder.reason}</p>)}
    </>
  )
}

function SelectRows({ offer, selected, setSelected, rowPx }: { offer: DeleteSelectOffer; selected: Set<string>; setSelected: (next: Set<string>) => void; rowPx: number }) {
  const rows = useMemo(() => dialogRows(offer), [offer])
  const viewport = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState({ top: 0, height: 0 })
  useLayoutEffect(() => {
    const element = viewport.current
    if (element) setScroll((current) => (current.height === element.clientHeight ? current : { ...current, height: element.clientHeight }))
  }, [])
  const starts = useMemo(() => rowStarts(rows.map((row) => row.key), new Map(), rowPx), [rows, rowPx])
  const range = windowRange({ starts, count: rows.length, scrollTop: scroll.top, viewportHeight: scroll.height, overscan: 6, unmeasured: { from: 'head', rows: 40 } })
  const toggle = (ids: readonly string[], on: boolean) => {
    const next = new Set(selected)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    setSelected(next)
  }
  const choosable = (node: OfferNode) => !node.undeletableReason && !(node.ownerChatId && offer.nodes.has(node.ownerChatId))
  return (
    <div ref={viewport} className="delete-blocked-scroll" onScroll={(event) => setScroll({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })}>
      <div className="delete-blocked-window" style={{ height: starts[rows.length] ?? 0 }}>
        {rows.slice(range.start, range.end).map((row, offset) => {
          const style = { top: starts[range.start + offset], height: rowPx }
          if ('group' in row) {
            const ids = row.nodes.filter(choosable).map((node) => node.id)
            return (
              <div key={row.key} className="delete-blocked-row delete-blocked-group-row" style={style}>
                <CheckboxInput label={`Select all ${kindLabel(row.group)}`} checked={ids.length > 0 && ids.every((id) => selected.has(id))} disabled={ids.length === 0} onChange={(on) => toggle(ids, on)}>
                  {kindLabel(row.group)} ({row.nodes.length})
                </CheckboxInput>
              </div>
            )
          }
          const { node } = row
          const note = node.undeletableReason ?? (node.ownerChatId && offer.nodes.has(node.ownerChatId) ? 'Goes with its chat' : null)
          return (
            <div key={row.key} className="delete-blocked-row" style={style}>
              {choosable(node)
                ? <CheckboxInput label={node.title} checked={selected.has(node.id)} onChange={(on) => toggle([node.id], on)}>{node.title}</CheckboxInput>
                : <span className="delete-blocked-fixed">{node.title}</span>}
              {node.archived ? <span className="delete-blocked-tag">Archived</span> : null}
              {note ? <span className="delete-blocked-note">{note}</span> : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function DeleteBlockedBody({ request }: { request: DeleteBlockedRequest }) {
  const phone = isPhoneDeviceClass(useDeviceClass())
  const { offer } = request
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState(() => new Set(offer ? [...offer.nodes.values()].filter((node) => !node.undeletableReason).map((node) => node.id) : []))
  const result = useMemo(() => (offer ? selectTooResult(offer, selected) : new Set<string>()), [offer, selected])
  const cancel = () => settleDeleteBlocked({ action: 'cancel' })

  if (offer && selecting) {
    const startKept = [...offer.startIds].some((id) => !result.has(id))
    const line = keptLine(offer, selected, result)
    return (
      <CenteredPopup
        open
        title={`Delete ${result.size} items`}
        size="lg"
        className="delete-blocked-dialog"
        onClose={cancel}
        actions={(
          <>
            <TextButton onClick={() => setSelecting(false)}>Back</TextButton>
            <TextButton variant="danger" disabled={result.size === 0 || startKept} onClick={() => settleDeleteBlocked({ action: 'delete', ids: result })}>{`Delete ${result.size} items`}</TextButton>
          </>
        )}
      >
        <SelectRows offer={offer} selected={selected} setSelected={setSelected} rowPx={phone ? rowHeight.phone : rowHeight.desktop} />
        {line || startKept ? (
          <div className="delete-blocked-live" role="status">
            {line ? <p>{line}</p> : null}
            {startKept ? <p>This can&apos;t finish while that stays. Archive it instead.</p> : null}
          </div>
        ) : null}
      </CenteredPopup>
    )
  }
  return (
    <CenteredPopup
      open
      title={`Can't delete ${request.label}`}
      size="lg"
      className="delete-blocked-dialog"
      onClose={cancel}
      actions={(
        <>
          <TextButton onClick={cancel}>Cancel</TextButton>
          <TextButton onClick={() => settleDeleteBlocked({ action: 'archive' })}>Archive instead</TextButton>
          {offer ? <TextButton onClick={() => setSelecting(true)}>{`Select these too (${offer.nodes.size - offer.startIds.size})`}</TextButton> : null}
        </>
      )}
    >
      <p role="alert">{request.message}</p>
      {request.overCap ? <p>{overCapLine}</p> : null}
      <LinkerList request={request} />
    </CenteredPopup>
  )
}

/** The blocked delete: names what links it, opens it, offers "select these too" or archive. Mounted once (AppOverlays). */
export function DeleteBlockedDialog() {
  const request = useSyncExternalStore(subscribeDeleteBlocked, deleteBlockedSnapshot, deleteBlockedSnapshot)
  if (!request) return null
  return <DeleteBlockedBody key={request.label} request={request} />
}
