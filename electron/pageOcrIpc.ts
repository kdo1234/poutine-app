/**
 * `capture:rerunPageOcr`: a window's Re-run OCR on one page (CAM-4) runs in main, where Vision (the
 * speech helper) and the Ollama pass both are. The root must be a vault the sending window mounted
 * (SEC-1); the page store writes through that vault's write queue (STORE-9).
 */
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { rerunPageOcrWith, type PageOcrDeps } from '../src/services/pageOcr'

type Sender = { id: number }

export function registerPageOcrIpc(ipc: Pick<IpcRegistrar<{ sender: Sender }>, 'handle'>, deps: {
  assertSenderVaultRoot: (senderId: number, root: string) => Promise<string>
  pageOcrDeps: (root: string) => Promise<Omit<PageOcrDeps, 'log'>>
}): void {
  ipc.handle('capture:rerunPageOcr', async (event, root, sourceId, pageId, engine) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    return rerunPageOcrWith(await deps.pageOcrDeps(trustedRoot), sourceId, pageId, engine)
  })
}
