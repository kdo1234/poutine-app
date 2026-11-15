import { describe, expect, it } from 'vitest'
import { freshSeed, seededRandom, seededStream } from './seededRandom'

describe('seededRandom', () => {
  it('picks the value the draw lands on, and refuses an empty list', () => {
    const random = seededRandom(20261017)
    expect(['a', 'b', 'c', 'd']).toContain(random.pick(['a', 'b', 'c', 'd']))
    expect(random.pick([undefined])).toBeUndefined()
    expect(() => random.pick([])).toThrow('pick needs at least one value')
  })

  it('keeps the mulberry32 sequence every recorded seed was made with', () => {
    const random = seededRandom(20261017)
    expect([random.next(), random.next(), random.next()]).toEqual([0.17471173079684377, 0.3875309091527015, 0.03451144276186824])
  })

  it('replays the same draws from the same seed and stays inside each range', () => {
    const draw = (seed: number) => {
      const random = seededRandom(seed)
      return Array.from({ length: 200 }, () => [random.int(3, 7), random.pick(['a', 'b', 'c']), random.chance(0.5)] as const)
    }
    const draws = draw(42)
    expect(draw(42)).toEqual(draws)
    expect(draws.every(([value]) => value >= 3 && value <= 7)).toBe(true)
    expect(new Set(draws.map(([value]) => value))).toEqual(new Set([3, 4, 5, 6, 7]))
  })

  it('gives each labelled stream its own sequence, whatever order they are drawn in', () => {
    const first = seededStream(5, 'atom:1001')
    const second = seededStream(5, 'case:1')
    expect([first.next(), second.next()]).toEqual([0.20652563008479774, 0.7689416075590998])
    expect(seededStream(5, 'case:1').next()).toBe(0.7689416075590998)
    expect(seededStream(6, 'case:1').next()).not.toBe(0.7689416075590998)
  })

  it('draws fresh seeds as unsigned 32-bit integers from the crypto source', () => {
    const seeds = Array.from({ length: 20 }, freshSeed)
    expect(seeds.every((seed) => Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff)).toBe(true)
    expect(new Set(seeds).size).toBeGreaterThan(1)
  })
})
