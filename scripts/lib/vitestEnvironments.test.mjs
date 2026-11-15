import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import vitestConfig, { jsdomOnlyFiles } from '../../vitest.config.ts'

describe('vitest DOM environments (vitest.config.ts)', () => {
  it('runs every DOM test on happy-dom except the listed jsdom files, each with its reason, which run only on jsdom', () => {
    const projects = vitestConfig.test.projects
    const jsdomFiles = Object.keys(jsdomOnlyFiles)
    expect(jsdomFiles.length).toBeGreaterThan(0)
    for (const [file, reason] of Object.entries(jsdomOnlyFiles)) {
      expect(existsSync(file), file).toBe(true)
      expect(reason.length, file).toBeGreaterThan(20)
    }
    const jsdomProjects = projects.filter((project) => project.test.environment === 'jsdom')
    expect(jsdomProjects.map((project) => project.test.name)).toEqual(['ui-jsdom'])
    expect(jsdomProjects[0].test.include).toEqual(jsdomFiles)
    expect(vitestConfig.test.environment).toBe('happy-dom')
    const ui = projects.find((project) => project.test.name === 'ui')
    for (const file of jsdomFiles) expect(ui.test.exclude, file).toContain(file)
    for (const name of ['ui', 'dom', 'forks-ui']) expect(projects.find((project) => project.test.name === name).test.environment, name).toBe('happy-dom')
  })

  it('runs the DOM-free node project with module reuse (temporary, plan item 38.2) and every other project isolated', () => {
    for (const project of vitestConfig.test.projects) expect(project.test.isolate ?? true, project.test.name).toBe(project.test.name !== 'node')
  })
})
