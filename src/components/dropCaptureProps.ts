import type { DragEvent } from 'react'
import { captureUrlFromDrop } from '../domain/captureSource'
import { dragPlainTextType, dragUriListType } from '../domain/objectReferenceLinks'
import { intakeFileList } from '../domain/fileIntake'

function hasFiles(event: DragEvent<HTMLElement>) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

/** Drop handlers for a file or an http(s) link. An object drag is left alone. */
export function fileDropProps(onCapture: (files: File[], url: string) => void) {
  return {
    onDragOverCapture: (event: DragEvent<HTMLElement>) => {
      const types = Array.from(event.dataTransfer?.types ?? [])
      if (!types.includes('Files') && !types.includes(dragUriListType) && !types.includes(dragPlainTextType)) return
      event.preventDefault()
    },
    onDropCapture: (event: DragEvent<HTMLElement>) => {
      const files = hasFiles(event) ? intakeFileList(event.dataTransfer.files) : []
      const url = files.length > 0 ? '' : captureUrlFromDrop(event.dataTransfer)
      if (files.length === 0 && !url) return
      event.preventDefault()
      event.stopPropagation()
      onCapture(files, url)
    },
  }
}
