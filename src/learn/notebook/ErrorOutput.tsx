import { useId, useMemo, useState } from 'react'
import { HeightCollapse } from '../../components/Motion'
import { VizRenderer } from '../viz/VizRenderer'
import { errorLine, explainError, supportedNames, type ErrorContext } from './errorExplainer'
import { InlineCodeText } from './InlineCodeText'
import { TextButton } from '../../components/TextButton'

export interface ErrorOutputProps {
  ename: string
  evalue: string
  traceback: string[]
  /** The notebook's other cells, so a NameError can point at the cell that sets the name. */
  context?: ErrorContext
}

/**
 * A Python error in plain English (PLAN §14.3 S5): what went wrong, what to
 * try, a picture of the shapes when it's a shape error, and the full
 * traceback one click away. Errors the explainer doesn't know show the
 * traceback straight away.
 */
export function ErrorOutput({ ename, evalue, traceback, context }: ErrorOutputProps) {
  const explanation = useMemo(() => explainError({ ename, evalue, traceback }, context), [ename, evalue, traceback, context])
  const [showDetails, setShowDetails] = useState(false)
  const [showSupported, setShowSupported] = useState(false)
  const detailsId = useId()
  const supportedId = useId()
  const line = errorLine(traceback)
  const raw = [...traceback, `${ename}: ${evalue}`].join('\n')

  if (!explanation) {
    return (
      <pre className="notebook-cell-output-error" role="alert">
        {raw}
      </pre>
    )
  }

  const unsupported = explanation.unsupported
  return (
    <div className="notebook-cell-output-error notebook-error" role="alert">
      <p className="notebook-error-heading">
        <strong>{ename}</strong>
        {line != null ? <span className="notebook-error-line"> on line {line}</span> : null}
      </p>
      <p className="notebook-error-summary">
        <InlineCodeText text={explanation.summary} />
      </p>
      <p className="notebook-error-fix">
        <span className="notebook-error-fix-label">Try: </span>
        <InlineCodeText text={explanation.fix} />
      </p>
      {explanation.shapes ? (
        <div className="notebook-error-shapes">
          <VizRenderer spec={{ primitive: 'shape', params: explanation.shapes }} />
        </div>
      ) : null}
      {unsupported ? (
        <div className="notebook-error-supported">
          {unsupported.suggestions.length > 0 ? (
            <p>
              Supported and close: {unsupported.suggestions.map((name, index) => (
                <span key={name}>
                  {index > 0 ? ', ' : ''}
                  <code>{name}</code>
                </span>
              ))}
            </p>
          ) : null}
          <TextButton
            className="notebook-error-toggle"
            aria-expanded={showSupported}
            aria-controls={supportedId}
            onClick={() => setShowSupported((current) => !current)}
          >
            {showSupported ? 'Hide' : 'Show'} everything {unsupported.namespace === 'Tensor' ? 'a tensor' : unsupported.namespace} supports here
          </TextButton>
          <HeightCollapse open={showSupported} id={supportedId}>
            <p className="notebook-error-supported-list">
              {supportedNames(unsupported.namespace).join(', ')}
            </p>
          </HeightCollapse>
        </div>
      ) : null}
      <TextButton
        className="notebook-error-toggle"
        aria-expanded={showDetails}
        aria-controls={detailsId}
        onClick={() => setShowDetails((current) => !current)}
      >
        {showDetails ? 'Hide the full error' : 'Show the full error'}
      </TextButton>
      <HeightCollapse open={showDetails} id={detailsId}>
        <pre className="notebook-error-traceback">{raw}</pre>
      </HeightCollapse>
    </div>
  )
}
