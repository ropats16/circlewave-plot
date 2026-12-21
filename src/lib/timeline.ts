import type { FrameInfo, HarmonicSchedule, Timeline } from './types'
import { DEFAULT_KS, MAX_K } from './types'

export function scheduleToHarmonics(s: HarmonicSchedule): number[] {
  if (s.kind === 'preset') return [...DEFAULT_KS]
  if (s.kind === 'fixed') return [clampK(s.k)]
  const ks = [...new Set(s.ks.map(clampK))].sort((a, b) => a - b)
  return ks.length ? ks : [...DEFAULT_KS]
}

export function clampK(k: number): number {
  return Math.min(MAX_K, Math.max(1, Math.round(Number.isFinite(k) ? k : 1)))
}

export function totalDuration(tl: Timeline): number {
  return tl.harmonics.length * tl.roundSeconds + tl.endCardSeconds
}

/** Single source of truth for what is shown at a given second. */
export function frameAt(tl: Timeline, seconds: number): FrameInfo {
  const rounds = tl.harmonics.length
  const time = Math.max(0, seconds)
  const roundsEnd = rounds * tl.roundSeconds
  if (time >= roundsEnd) {
    const last = rounds - 1
    return { phase: 'endcard', roundIndex: last, k: tl.harmonics[last], progress: 1, time }
  }
  const roundIndex = Math.min(rounds - 1, Math.floor(time / tl.roundSeconds))
  const progress = (time - roundIndex * tl.roundSeconds) / tl.roundSeconds
  return { phase: 'round', roundIndex, k: tl.harmonics[roundIndex], progress, time }
}

/** Seconds at which each round completes (chime times). */
export function chimeTimes(tl: Timeline): number[] {
  return tl.harmonics.map((_, i) => (i + 1) * tl.roundSeconds)
}
