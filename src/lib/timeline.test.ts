import { describe, expect, it } from 'vitest'
import { autoLadder, chimeTimes, createTimeline, EXPORT_PX, frameAt, MAX_AUTO_ROUNDS, totalDuration } from './timeline'
import { MAX_K } from './types'

const KS = [1, 3, 8, 20, 50, 128, 320, 1024, 4096, 16384, 65536]
const tl = { harmonics: KS, roundSeconds: KS.map(() => 5), endCardSeconds: 5 }

describe('timeline', () => {
  it('adds up rounds and end', () => expect(totalDuration(tl)).toBe(60))
  it('maps rounds', () => {
    expect(frameAt(tl, 0)).toMatchObject({ phase: 'round', roundIndex: 0, k: 1, progress: 0 })
    expect(frameAt(tl, 7.5)).toMatchObject({ roundIndex: 1, k: 3, progress: 0.5 })
    expect(frameAt(tl, 55)).toMatchObject({ phase: 'endcard', roundIndex: 10, k: 65536 })
  })
  it('follows rounds of different lengths', () => {
    const uneven = { harmonics: [1, 5, 80], roundSeconds: [2, 3, 5], endCardSeconds: 3 }
    expect(chimeTimes(uneven)).toEqual([2, 5, 10])
    expect(totalDuration(uneven)).toBe(13)
    expect(frameAt(uneven, 2)).toMatchObject({ roundIndex: 1, k: 5, progress: 0 })
    expect(frameAt(uneven, 7.5)).toMatchObject({ roundIndex: 2, k: 80, progress: 0.5 })
    expect(frameAt(uneven, 10)).toMatchObject({ phase: 'endcard', roundIndex: 2, progress: 1 })
  })
  it('chimes at each round end', () => expect(chimeTimes(tl)).toHaveLength(11))
})

describe('autoLadder', () => {
  /** Error curve in export px, as a function of k. */
  const curve = (px: (k: number) => number, kMax: number) => Float64Array.from({ length: kMax + 1 }, (_, k) => px(Math.max(1, k)) / EXPORT_PX)
  const simple = curve((k) => 150 / k ** 1.4, 1000)
  const complex = curve((k) => 200 / (1 + k / 30) ** 1.4, 25000)

  it('gives a complex image more rounds, within the reel length', () => {
    const few = autoLadder(simple, 400)
    const many = autoLadder(complex, 21000)
    expect(few.length).toBeLessThan(many.length)
    expect(many.length).toBeLessThanOrEqual(MAX_AUTO_ROUNDS)
    expect(totalDuration(createTimeline(many))).toBeLessThanOrEqual(41)
  })

  it('shows a recognisable picture within 10 seconds, then slows down', () => {
    for (const [c, need] of [[simple, 400], [complex, 21000]] as const) {
      const tl = createTimeline(autoLadder(c, need))
      const known = tl.harmonics.findIndex((k) => c[k] * EXPORT_PX <= 22)
      expect(chimeTimes(tl)[known]).toBeLessThanOrEqual(10)
      expect(tl.roundSeconds).toEqual([...tl.roundSeconds].sort((a, b) => a - b))
      expect(tl.roundSeconds[0]).toBeGreaterThanOrEqual(2)
    }
  })

  it('gives every number of rounds a sensible length', () => {
    for (let n = 1; n <= MAX_AUTO_ROUNDS; n++) {
      const { roundSeconds } = createTimeline(KS.slice(0, n))
      expect(roundSeconds).toHaveLength(n)
      for (const s of roundSeconds) expect(s >= 2 && s <= 6).toBe(true)
    }
  })

  it('always ends at the needed count or above, whatever the curve', () => {
    for (const need of [1, 8, 815, 21875, MAX_K, 10 * MAX_K]) {
      for (const c of [simple, complex, curve(() => 0, 10), curve(() => 300, 10)]) {
        expect(autoLadder(c, need).at(-1)).toBeGreaterThanOrEqual(Math.min(MAX_K, need))
      }
    }
  })

  it('every round visibly improves on the last, without huge jumps', () => {
    for (const [c, need] of [[simple, 400], [complex, 21000]] as const) {
      const ks = autoLadder(c, need)
      expect(ks[0]).toBe(1)
      for (let i = 1; i < ks.length; i++) {
        expect(c[ks[i - 1]] / c[Math.min(ks[i], c.length - 1)]).toBeGreaterThan(1.4)
        // The last step may skip counts that would look the same as the final one.
        if (i < ks.length - 1) expect(ks[i] / ks[i - 1]).toBeLessThanOrEqual(10)
      }
    }
  })

  it('skips harmonics that add nothing (symmetric drawing)', () => {
    // Error stays flat up to 10 harmonics, then falls.
    const ks = autoLadder(curve((k) => (k < 10 ? 260 : 2600 / k ** 1.3), 5000), 4000)
    expect(ks.filter((k) => k < 10)).toEqual([1])
  })

  it('shows a plain circle in one round', () => {
    expect(autoLadder(curve(() => 0, 100), 8)).toEqual([8])
  })
})
