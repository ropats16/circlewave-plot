import { describe, expect, it } from 'vitest'
import { autoHarmonics, chimeTimes, frameAt, scheduleToHarmonics, totalDuration } from './timeline'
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
    expect(scheduleToHarmonics({ kind: 'auto' }, 300)).toEqual(autoHarmonics(300))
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

    // Specific nice round-ups & fewer rounds when kMax is small
    expect(autoHarmonics(8)).toEqual([1, 2, 3, 5, 8])
    expect(autoHarmonics(9).at(-1)).toBe(10)
    expect(autoHarmonics(1000).at(-1)).toBe(1024)
    expect(autoHarmonics(65536).at(-1)).toBe(65536)
    expect(autoHarmonics(500, 1)).toEqual([500])
    expect(autoHarmonics(500, 3)).toHaveLength(3)
    expect(autoHarmonics(500, 3)[0]).toBe(1)
    expect(autoHarmonics(500, 3).at(-1)).toBe(500)
  })
})
