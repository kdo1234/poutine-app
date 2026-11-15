import type { HTMLAttributes, ReactNode } from 'react'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { cx } from '../app/uiText'
import { fileDropProps } from './dropCaptureProps'

/** The sidebar Sources row. It is the nav row, and it also takes a file or link drop. */
export function SourceFileDrop({ className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { children?: ReactNode }) {
  const { sourceCaptureFromFiles } = useRecordActions()
  return (
    <div
      {...rest}
      className={cx('nav-item', className)}
      {...fileDropProps((files, url) => { void sourceCaptureFromFiles(files, url ? { url } : {}) })}
    >
      {children}
    </div>
  )
}
