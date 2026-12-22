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

/** Longest side of the drawing in a 1080p export, px per normalized unit. */
export const EXPORT_PX = 724
/** RMS error (px) around which a viewer stops seeing any difference. */
const VISIBLE_PX = 0.35
/** Every round must cut the visible error by at least this factor. */
const MIN_GAIN = 1.4
/** One typical round: error cut and harmonics multiplied by about this much. */
const TYPICAL_GAIN = 2.5
const TYPICAL_GROWTH = 2.5
/** 60s at the default 5s per round plus end card. */
export const MAX_AUTO_ROUNDS = 11

/**
 * Harmonic counts for the auto schedule, chosen from the image's error curve
 * (`curve[k]` = RMS error of k harmonics, normalized; see `errorCurve`).
 *
 * Starts at 1 and always ends at `kNeeded` rounded up to a "nice" count. Between
 * them it picks the nice counts whose steps are closest to one typical round,
 * where a step's size counts both the error it removes and the growth in
 * harmonics. The number of rounds follows from that: a simple drawing gets fewer.
 * A step that would not visibly improve on the previous round is never taken.
 */
export function autoLadder(curve: ArrayLike<number>, kNeeded: number): number[] {
  const top = roundUpToNiceK(kNeeded)
  const ks = NICE_KS.filter((k) => k <= top)
  const last = ks.length - 1
  const visible = ks.map((k) => Math.hypot((curve[Math.min(k, curve.length - 1)] ?? 0) * EXPORT_PX, VISIBLE_PX))
  const minGain = Math.log(MIN_GAIN)

  // best[r][j]: cheapest way to reach ks[j] in r + 1 rounds from ks[0].
  type Node = { cost: number; from: number }
  const best: Node[][] = [ks.map((_, j) => ({ cost: j === 0 ? 0 : Infinity, from: -1 }))]
  for (let r = 1; r < Math.min(MAX_AUTO_ROUNDS, ks.length); r++) {
    best.push(
      ks.map((k, j) => {
        const node: Node = { cost: Infinity, from: -1 }
        for (let i = 0; i < j; i++) {
          const gain = Math.log(visible[i] / visible[j])
          if (gain < minGain) continue
          const step = (gain / Math.log(TYPICAL_GAIN) + Math.log(k / ks[i]) / Math.log(TYPICAL_GROWTH)) / 2
          const cost = best[r - 1][i].cost + (step - 1) ** 2
          if (cost < node.cost) {
            node.cost = cost
            node.from = i
          }
        }
        return node
      }),
    )
  }

  let rounds = 0
  for (let r = 1; r < best.length; r++) if (best[r][last].cost < best[rounds][last].cost) rounds = r
  if (!Number.isFinite(best[rounds][last].cost)) return [top] // one harmonic already looks the same
  const ladder: number[] = []
  for (let r = rounds, j = last; r >= 0; j = best[r][j].from, r--) ladder.unshift(ks[j])
  return ladder
}

/** Ladder for a typical drawing (error ~ 1/k), for when no spectrum is at hand. */
export function autoHarmonics(kMax: number): number[] {
  return autoLadder(Array.from({ length: clampK(kMax) + 1 }, (_, k) => 0.25 / Math.max(1, k)), kMax)
}

/** `autoKs`: the image's `autoLadder`, once known. */
export function scheduleToHarmonics(s: HarmonicSchedule, autoKs?: readonly number[] | null): number[] {
  if (s.kind === 'auto') return autoKs?.length ? [...autoKs] : [...DEFAULT_KS]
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
