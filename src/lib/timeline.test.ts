import { describe, expect, it } from 'vitest'
import { chimeTimes, frameAt, scheduleToHarmonics, totalDuration } from './timeline'
import { DEFAULT_KS } from './types'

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
  })
})
