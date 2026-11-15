import { render, screen } from '@testing-library/react'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssWithImports } from '../styles/testCssImports'
import { ModelInfoPanel } from './ModelInfoPanel'

describe('ModelInfoPanel', () => {
  it('omits a redundant inline Models heading and shortcut button', () => {
    render(<ModelInfoPanel ollamaInventory={null} />)

    expect(screen.queryByRole('heading', { name: 'Models' })).not.toBeInTheDocument()
    expect(screen.queryByText('Static metrics from the latest valid model comparison runs.')).not.toBeInTheDocument()
    expect(screen.queryByText(/reruns/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /open models/i })).not.toBeInTheDocument()
  })

  it('puts the results table in a named, focusable region so it can be scrolled from the keyboard', () => {
    render(<ModelInfoPanel ollamaInventory={null} />)

    const region = screen.getByRole('region', { name: 'Model evaluation results' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(region).toContainElement(screen.getByRole('table'))
  })

  it('shows a catalog model at the catalog download size and a non-catalog result at its measured size (C5)', () => {
    render(<ModelInfoPanel ollamaInventory={null} />)

    // qwen3.8:27b's eval row said 17 GB while the catalog said 18 GB; the catalog row is the one size now.
    const qwen38 = screen.getByText('qwen3.8:27b').closest('tr')
    expect(qwen38).toHaveTextContent('Disk 18 GB')
    expect(screen.getByText('phi4:latest').closest('tr')).toHaveTextContent('Disk 9.1 GB')
  })

  it('allows the model column to wrap instead of forcing the table wide', () => {
    const css = readCssWithImports(resolve(__dirname, '../styles/misc-palette.css'))

    expect(css).toMatch(/\.model-info-table\s*{[^}]*min-width:\s*0;/s)
    expect(css).toMatch(/\.model-info-table th:first-child,\s*\.model-info-table td:first-child\s*{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/s)
  })

  it('does not force extra width into the metrics column', () => {
    const css = readCssWithImports(resolve(__dirname, '../styles/misc-palette.css'))

    expect(css).toMatch(/\.model-info-table :is\(th, td\):nth-child\(2\)\s*{[^}]*width:\s*1%;/s)
    expect(css).toMatch(/\.model-info-metrics-cell\s*{[^}]*min-width:\s*0;/s)
    expect(css).not.toMatch(/\.model-info-metrics-cell\s*{[^}]*min-width:\s*9rem;/s)
  })

  it('uses the utility panel as the vertical scroller instead of nesting a table scroller', () => {
    const { container } = render(<ModelInfoPanel ollamaInventory={null} />)
    const css = readCssWithImports(resolve(__dirname, '../styles/misc-palette.css'))

    expect(container.querySelector('.model-info-table-wrap')).not.toHaveClass('screen-subscroll')
    expect(css).toMatch(/\.model-info-table-wrap\s*{[^}]*overflow-x:\s*auto;[^}]*overflow-y:\s*visible;/s)
  })

  it('combines scalar metrics and omits the thinking column', () => {
    render(<ModelInfoPanel ollamaInventory={null} />)

    expect(screen.getByRole('columnheader', { name: 'Metrics' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Thinking' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Case avg' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Precision' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Recall' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'F1' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Total time' })).not.toBeInTheDocument()
    expect(screen.getAllByText(/Case avg/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Total time/).length).toBeGreaterThan(0)
  })

  it('lists the E4 Mac models with measured scores', () => {
    render(<ModelInfoPanel ollamaInventory={null} />)

    for (const model of ['qwen3.8:27b', 'gemma4:12b']) {
      const row = screen.getByText(model).closest('tr') as HTMLElement
      expect(row).not.toBeNull()
      expect(row.textContent).toMatch(/Case avg \d/)
      expect(row.textContent).toMatch(/Total time/)
    }
  })
})
