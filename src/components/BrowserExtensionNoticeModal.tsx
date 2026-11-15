import { Copy } from 'lucide-react'
import { browserExtensionMeta, browserExtensionNoticeAriaLabel, sidebarFooterMeta } from '../app/panelMeta'
import type { BrowserExtensionNotice } from './useBrowserExtension'
import { CenteredPopup } from './CenteredPopup'
import { useMotionPresenceValue } from './motionHooks'
import { TextButton } from './TextButton'

export interface BrowserExtensionNoticeModalProps {
  notice: BrowserExtensionNotice
  onClose: () => void
  onOpenTarget: (browser: BrowserExtensionBrowser) => void
  onOpenMacShareTarget: () => void
  copyText: (text: string) => void
}

export function BrowserExtensionNoticeModal({ notice, onClose, onOpenTarget, onOpenMacShareTarget, copyText }: BrowserExtensionNoticeModalProps) {
  const noticePresence = useMotionPresenceValue(notice)
  const activeNotice = noticePresence.present
  return (
    <CenteredPopup
      open={Boolean(notice)}
      title={activeNotice?.title ?? 'Browser extension'}
      ariaLabel={activeNotice?.title ?? 'Browser extension'}
      size="md"
      closeLabel={browserExtensionNoticeAriaLabel(activeNotice?.title ?? 'Browser extension')}
      onClose={onClose}
      className="browser-extension-notice"
    >
      {activeNotice ? (
        <>
        <p>{activeNotice.message}</p>
        {activeNotice.steps?.length ? (
          <ol className="browser-extension-notice-steps">
            {activeNotice.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        ) : null}
        {activeNotice.extensionPath ? (
          <div className="browser-extension-path-row">
            <code>{activeNotice.extensionPath}</code>
            <button
              type="button"
              className="button-base button-icon-inline"
              aria-label={sidebarFooterMeta.extensionNotice.copyPathLabel}
              title={sidebarFooterMeta.extensionNotice.copyPathLabel}
              onClick={() => copyText(activeNotice.extensionPath ?? '')}
            >
              <Copy size={14} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {activeNotice.browser || activeNotice.target === 'mac-share' ? (
          <div className="browser-extension-notice-actions">
            <TextButton
              onClick={() => activeNotice.browser ? onOpenTarget(activeNotice.browser) : onOpenMacShareTarget()}
            >
              {activeNotice.openLabel ?? (activeNotice.browser ? `Open ${browserExtensionMeta[activeNotice.browser].label}` : 'Open Extensions Settings')}
            </TextButton>
          </div>
        ) : null}
        </>
      ) : null}
    </CenteredPopup>
  )
}
