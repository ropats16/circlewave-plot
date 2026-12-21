import type { FrameInfo, HarmonicSchedule, Timeline } from './types'
import { DEFAULT_KS, MAX_K } from './types'

const NICE_KS = [
  1, 2, 3, 5, 8, 10, 15, 20, 30, 50, 80, 100, 128, 200, 320, 500, 800, 1024,
  1500, 2048, 3000, 4096, 6000, 8192, 12000, 16384, 24000, 32768, 48000, 65536,
] as const

/** Round k up to the smallest "nice" harmonic count >= clampK(k). */
function roundUpToNiceK(k: number): number {
  const clamped = clampK(k)
  for (let i = 0; i < NICE_KS.length; i++) {
    if (NICE_KS[i] >= clamped) return NICE_KS[i]
  }
  return MAX_K
}

/**
 * Build a roughly geometric ladder of strictly increasing, unique "nice" harmonic
 * counts from 1 up to `kMax` rounded up to a nice number >= kMax.
 * May contain fewer than `rounds` entries when `kMax` is small.
 */
export function autoHarmonics(kMax: number, rounds = 11): number[] {
  const targetRounds = Math.max(1, Math.round(Number.isFinite(rounds) ? rounds : 11))
  const top = roundUpToNiceK(kMax)
  if (targetRounds === 1 || top === 1) return [top]

  const candidates = NICE_KS.filter((k) => k <= top)
  if (candidates.length <= targetRounds) {
    return [...candidates]
  }

  const picked = new Set<number>([1, top])
  const logTop = Math.log(top)
  for (let i = 1; i < targetRounds - 1; i++) {
    const logTarget = (i / (targetRounds - 1)) * logTop
    let best = candidates[0]
    let bestDist = Number.POSITIVE_INFINITY
    for (let j = 0; j < candidates.length; j++) {
      const dist = Math.abs(Math.log(candidates[j]) - logTarget)
      if (dist < bestDist) {
        bestDist = dist
        best = candidates[j]
      }
    }
    picked.add(best)
  }

  return [...picked].sort((a, b) => a - b)
}

export function scheduleToHarmonics(s: HarmonicSchedule, kAuto?: number): number[] {
  if (s.kind === 'auto') {
    if (kAuto !== undefined && Number.isFinite(kAuto)) {
      return autoHarmonics(kAuto)
    }
    return [...DEFAULT_KS]
  }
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
