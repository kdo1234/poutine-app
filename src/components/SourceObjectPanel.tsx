import { useEffect, useState, type ReactNode } from 'react'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { useSchemaObjectPanel } from './useSchemaObjectPanel'
import { MetadataGrid, ObjectTabs, PanelSection, RelatedObjectSections, ResourceLinkList } from './ObjectPanelShared'
import { FlashcardExtractionSection } from './FlashcardExtractionSection'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { kindFormDraft, kindFormErrors } from '../app/objectFormModel'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import type { SourceRecord } from '../domain/types'
import {
  documentMetadataRows,
  sourceAssetPreview,
  sourceDefaultTab,
  sourceDocumentTabs,
  sourceFileLabel,
  sourceFileOnlyTarget,
  sourceSizeLabel,
  sourceHiddenFormFields,
  sourcePanelModel,
  sourceReadableNotice,
  sourceScreenshotPreview,
  sourceSearchLimitNote,
  sourceShownLink,
  documentRelatedSectionModels,
  type DocumentTab,
} from '../app/sourcePanelModel'
import type { RelatedObjectSectionModel } from './ObjectPanelShared'
import type { WorkspacePanel } from '../app/types'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { patchRelatedSearch, relatedSearchValue } from '../app/relatedListFilters'
import { useObjectReferenceResolution } from '../app/useObjectReferenceResolution'
import { EmptyState, StatusLine } from './FormAtoms'
import { SectionStack } from './SectionStack'
import { FilePreview } from './FilePreview'
import { isPhoneDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { platformApi } from '../platform/platformApi'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { sourceLockedMessage, useChatOwnerLock } from '../app/chatSourceLock'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { sourceKeptFromChat } from '../domain/sourceChatChip'
import { SourcePagesViewer } from './SourcePagesViewer'
import { useSourcePageActions } from './useSourcePageActions'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'

export function SourceObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'source' }> }): ReactNode {
  const device = useDeviceClass()
  const { vaultPath } = useVaultSettings()
  const { relatedFilters } = useWorkspace()
  const { draftField, editorStates: { source: sourceEditorState } } = useVaultDrafts()
  const { recordForPanel } = useVaultRecords()
  const scaffold = useSchemaObjectPanel({
    kind: 'source',
    panel,
    objectId: panel.sourceId,
    blankRecord: () => recordForPanel('source', panel.sourceId),
  })
  const { record, mutationReady, fieldError, readModel } = scaffold
  const model = sourcePanelModel(record, { draftField, readModel })
  // Project labels and ids come from the read model (whole vault), never from capped lists.
  const references = useObjectReferenceResolution(readModel)
  const title = model.title
  const draft = kindFormDraft('source', record, draftField)
  const documentLoadError = scaffold.lazyLoadError ?? references.error
  const relatedSectionModels = documentRelatedSectionModels(record, {
    readModel,
    taskFilters: relatedFilters.get('source', 'task'),
    noteFilters: relatedFilters.get('source', 'note'),
    configs: objectKindRelatedSections('source'),
  })
  const relatedSectionModelsWithFilters = relatedSectionModels.map((section) => ({
    ...section,
    filter: {
      value: relatedSearchValue(relatedFilters.get('source', section.config.relatedKind), record.id),
      onChange: (value: string) => relatedFilters.set('source', section.config.relatedKind, patchRelatedSearch(record.id, value)),
      placeholder: 'Search',
    },
  }))
  const tabs = sourceDocumentTabs(record)
  const preferred = sourceDefaultTab(record)
  const [chosen, setChosen] = useState<{ id: string; tab: DocumentTab } | null>(null)
  const tab = chosen?.id === record.id && tabs.some((item) => item.id === chosen.tab) ? chosen.tab : preferred
  const readableText = useSourceReadableText(vaultPath, record)
  const lockedBy = useChatOwnerLock(vaultPath, record.chatId)
  const { crud } = useRecordActions()
  const keepAsSource = () => {
    void crud.save('source', sourceKeptFromChat(record) as SourceRecord)
  }
  const pageActions = useSourcePageActions(record, vaultPath, mutationReady && lockedBy === null, keepAsSource)
  const pageViewer = pageActions.pages.length > 0 ? (
    <SourcePagesViewer
      sourceId={record.id}
      title={model.title}
      pages={pageActions.pages}
      vaultPath={vaultPath}
      index={pageActions.index}
      disabled={!mutationReady || lockedBy !== null}
      onSelect={pageActions.setIndex}
      onReorder={pageActions.reorder}
      onChooseRun={pageActions.chooseRun}
    />
  ) : null
  return (
    <ObjectPanelRenderer
      key={panel.id}
      definition={objectPanelDefinition('source')}
      record={record}
      title={title}
      draft={draft}
      errors={{ ...kindFormErrors('source', record, draft, fieldError), projectId: fieldError('projectId', model.fieldErrors.projectId) || references.error }}
      disabled={!mutationReady || lockedBy !== null}
      notice={lockedBy !== null ? <StatusLine role="status">{sourceLockedMessage(lockedBy)}</StatusLine> : undefined}
      hiddenFields={sourceHiddenFormFields(record)}
      viewerFirst={isPhoneDeviceClass(device)}
      bodyClassName="panel-body-stacked-fields"
      onChange={scaffold.patchFieldDraft}
      relatedSections={
        <div className="document-detail">
          <ObjectTabs className="object-tabs object-tabs-scroll" tabs={tabs} activeTab={tab} ariaLabel="Source sections" onChange={(next) => setChosen({ id: record.id, tab: next })} />
          {renderDocumentTab(tab, record, readableText, vaultPath, relatedSectionModelsWithFilters, pageViewer)}
          {pageActions.sheet}
        </div>
      }
      {...scaffold.panelChrome}
      saveError={scaffold.saveError(documentLoadError)}
      actions={scaffold.headerActions({ title, editorState: sourceEditorState(record), extraActions: pageActions.extraActions })}
    />
  )
}

/** The overflow file holds the whole extract. Until it loads, the record's text shows. */
function useSourceReadableText(vaultPath: string, record: SourceRecord): string {
  const path = record.extractedTextPath?.trim() ?? ''
  const key = `${vaultPath}\u0000${path}`
  const [loaded, setLoaded] = useState<{ key: string; text: string } | null>(null)
  useEffect(() => {
    const api = platformApi()
    if (!path || !vaultPath || !api) return
    let cancelled = false
    const pending = api.readFile(joinVaultPath(vaultPath, path))
    void (async () => {
      try {
        const value = await pending
        if (!cancelled && value.trim()) setLoaded({ key, text: value })
      } catch (error: unknown) {
        if (!cancelled) reportUiPromiseFailure(error)
      }
    })()
    return () => { cancelled = true }
  }, [key, path, vaultPath])
  if (loaded?.key === key && loaded.text) return loaded.text
  return record.readableText ?? ''
}

function renderDocumentTab(
  tab: DocumentTab,
  record: SourceRecord,
  readableText: string,
  vaultPath: string,
  relatedSections: RelatedObjectSectionModel[],
  pageViewer: ReactNode,
) {
  if (tab === 'readable') return <ReadableTab record={record} text={readableText} />
  if (tab === 'pdf') {
    const preview = sourceAssetPreview(record)
    return (
      <PanelSection className="object-tab-panel">
        {preview ? <FilePreview vaultPath={vaultPath} target={preview} /> : <EmptyState>No PDF saved.</EmptyState>}
      </PanelSection>
    )
  }
  if (tab === 'metadata') {
    return (
      <PanelSection className="object-tab-panel metadata-grid">
        <MetadataGrid rows={documentMetadataRows(record)} className={null} />
      </PanelSection>
    )
  }
  if (tab === 'linked') {
    return (
      <PanelSection className="object-tab-panel related-section-list">
        <SectionStack>
          <RelatedObjectSections parentKind="source" parentId={record.id} sections={relatedSections} />
        </SectionStack>
      </PanelSection>
    )
  }
  return <OriginalTab record={record} vaultPath={vaultPath} text={readableText} pageViewer={pageViewer} />
}

function OriginalTab({ record, vaultPath, text, pageViewer }: { record: SourceRecord; vaultPath: string; text: string; pageViewer: ReactNode }) {
  if (pageViewer) {
    const pagesNotice = !text.trim() ? sourceReadableNotice(record, '') : null
    return <PanelSection className="object-tab-panel">{pageViewer}{pagesNotice ? <EmptyState>{pagesNotice}</EmptyState> : null}</PanelSection>
  }
  const image = record.mediaType === 'image' ? sourceAssetPreview(record) : null
  const screenshot = sourceScreenshotPreview(record)
  const link = sourceShownLink(record)
  const file = record.mediaType === 'image' ? '' : sourceFileLabel(record)
  const notice = record.mediaType === 'image' && !text.trim() ? sourceReadableNotice(record, '') : null
  const fileOnly = sourceFileOnlyTarget(record)
  const size = sourceSizeLabel(record)
  return (
    <PanelSection className="object-tab-panel">
      {image ? <FilePreview vaultPath={vaultPath} target={image} /> : null}
      {screenshot ? <FilePreview vaultPath={vaultPath} target={screenshot} /> : null}
      {link ? <ResourceLinkList className={null} items={[{ key: 'link', value: link, href: link, icon: 'link' }]} /> : null}
      {file || size ? <p className="source-file-label">{[file, size].filter(Boolean).join(' · ')}</p> : null}
      {fileOnly ? <FilePreview vaultPath={vaultPath} target={fileOnly} /> : null}
      {notice ? <EmptyState>{notice}</EmptyState> : null}
    </PanelSection>
  )
}

function ReadableTab({ record, text }: { record: SourceRecord; text: string }) {
  const notice = sourceReadableNotice(record, text)
  const limit = sourceSearchLimitNote(text, Boolean(record.extractedTextPath?.trim()))
  return (
    <PanelSection className="object-tab-panel">
      {text.trim() ? <pre className="document-readable-text">{text}</pre> : <EmptyState>{notice}</EmptyState>}
      {text.trim() && notice ? <p className="source-readable-note">{notice}</p> : null}
      {limit ? <p className="source-search-note">{limit}</p> : null}
      {text.trim() ? (
        <FlashcardExtractionSection
          sourceId={record.id}
          sourceText={() => text}
          disabled={false}
        />
      ) : null}
    </PanelSection>
  )
}
