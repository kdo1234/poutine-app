import type { ComponentProps, ReactNode } from 'react'
import { ProjectBreadcrumbField } from './ProjectBreadcrumbField'

/** The project location line. Chat is the only caller outside ObjectDetailPanel. */
export function renderProjectLocationLine(props: ComponentProps<typeof ProjectBreadcrumbField>): ReactNode {
  return <ProjectBreadcrumbField {...props} />
}
