import { SAMPLE_SPECS, sampleResolveSnapshot } from './samples'
import { VizRenderer } from './VizRenderer'
import './viz.css'

/**
 * Renders every viz primitive with its two representative sample specs.
 * Used for manual/visual QA during development; the future Learn "Browse"
 * gallery page reuses `SAMPLE_SPECS` directly.
 *
 * Snapshot-sourced samples (attention-explorer, token-map, logit-lens, and
 * the `snapshot:...` matrix/distribution samples) resolve against
 * `sampleResolveSnapshot`'s small embedded fixtures rather than the real
 * pack — good enough for a gallery, and needs no kernel.
 */
export function VizGallery() {
  return (
    <div className="learn-viz-gallery">
      {Object.entries(SAMPLE_SPECS).map(([primitive, specs]) => (
        <section key={primitive}>
          <h2>{primitive}</h2>
          {specs.map((spec, i) => (
            <div key={i} style={{ marginBottom: 16 }}>
              <VizRenderer spec={spec} resolveSnapshot={sampleResolveSnapshot} />
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}
