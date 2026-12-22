import { describe, expect, it } from 'vitest'
import { autoHarmonics, autoLadder, chimeTimes, EXPORT_PX, frameAt, MAX_AUTO_ROUNDS, scheduleToHarmonics, totalDuration } from './timeline'
import { DEFAULT_KS, MAX_K } from './types'

const tl = { harmonics: DEFAULT_KS, roundSeconds: 5, endCardSeconds: 5 }

describe('timeline', () => {
  it('default is 60s', () => expect(totalDuration(tl)).toBe(60))
  it('maps rounds', () => {
    expect(frameAt(tl, 0)).toMatchObject({ phase: 'round', roundIndex: 0, k: 1, progress: 0 })
    expect(frameAt(tl, 7.5)).toMatchObject({ roundIndex: 1, k: 3, progress: 0.5 })
    expect(frameAt(tl, 55)).toMatchObject({ phase: 'endcard', roundIndex: 10, k: 65536 })
  })
  it('chimes at each round end', () => expect(chimeTimes(tl)).toHaveLength(11))
  it('schedules', () => {
    expect(scheduleToHarmonics({ kind: 'fixed', k: 99999 })).toEqual([65536])
    expect(scheduleToHarmonics({ kind: 'custom', ks: [5, 2, 5] })).toEqual([2, 5])
    expect(scheduleToHarmonics({ kind: 'preset' })).toEqual(DEFAULT_KS)
    expect(scheduleToHarmonics({ kind: 'auto' })).toEqual(DEFAULT_KS)
    expect(scheduleToHarmonics({ kind: 'auto' }, [1, 8, 50])).toEqual([1, 8, 50])
    expect(scheduleToHarmonics({ kind: 'preset' }, [1, 8, 50])).toEqual(DEFAULT_KS)
  })

  it('autoHarmonics builds a strictly increasing unique nice ladder ending >= kMax', () => {
    for (const kMax of [1, 5, 8, 9, 25, 80, 100, 250, 500, 900, 1024, 3500, 16384, 65536, 999999]) {
      const ks = autoHarmonics(kMax)
      expect(ks.length).toBeGreaterThanOrEqual(1)
      expect(ks.length).toBeLessThanOrEqual(11)
      expect(ks[0]).toBe(1)
      expect(ks[ks.length - 1]).toBeGreaterThanOrEqual(Math.min(MAX_K, Math.max(1, kMax)))
      expect(ks[ks.length - 1]).toBeLessThanOrEqual(MAX_K)
      for (let i = 1; i < ks.length; i++) {
        expect(ks[i]).toBeGreaterThan(ks[i - 1])
      }
      expect(new Set(ks).size).toBe(ks.length)
    }

    expect(autoHarmonics(9).at(-1)).toBe(10)
    expect(autoHarmonics(1000).at(-1)).toBe(1024)
    expect(autoHarmonics(65536).at(-1)).toBe(65536)
  })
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
    const total = (harmonics: number[]) => totalDuration({ harmonics, roundSeconds: 5, endCardSeconds: 5 })
    expect(total(many)).toBeLessThanOrEqual(60)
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
