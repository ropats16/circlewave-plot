import type { FrameInfo, Timeline } from './types'
import { MAX_K } from './types'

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

/** Usual longest side of the drawing in a 1080p export, px per normalized unit. */
export const EXPORT_PX = 850
/** RMS error (px) around which a viewer stops seeing any difference. */
const VISIBLE_PX = 0.35
/** Every round must cut the visible error by at least this factor. */
const MIN_GAIN = 1.4
/** One typical round: error cut and harmonics multiplied by about this much. */
const TYPICAL_GAIN = 2.5
const TYPICAL_GROWTH = 2.5
export const MAX_AUTO_ROUNDS = 11

/** RMS error (px) below which a viewer can tell what the drawing shows. */
const RECOGNISABLE_PX = 22
/** Rounds allowed before that point: they are only loops, however many there are. */
const ABSTRACT_ROUNDS = 3

/** Length of each of those first rounds: one calm turn. */
const FIRST_SECONDS = 2.2
/** The rounds after them slow down evenly from this ... */
const NEXT_SECONDS = 3.2
/** ... to a last round of this length, longer when there are few rounds. */
const LAST_SECONDS = { min: 4.5, max: 6 }
/** Wanted length of all rounds together. */
const ROUNDS_TOTAL = 27
export const HOLD_SECONDS = 3

/**
 * Harmonic counts for the auto schedule, chosen from the image's error curve
 * (`curve[k]` = RMS error of k harmonics, normalized; see `errorCurve`).
 *
 * Starts at 1 and always ends at `kNeeded` rounded up to a "nice" count. Between
 * them it picks the nice counts whose steps are closest to one typical round,
 * where a step's size counts both the error it removes and the growth in
 * harmonics. The number of rounds follows from that: a simple drawing gets fewer.
 * A step that would not visibly improve on the previous round is never taken.
 * Then it drops rounds from the start so that a recognisable picture comes early.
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
  const error = (k: number): number => (curve[Math.min(k, curve.length - 1)] ?? 0) * EXPORT_PX
  return shortenStart(ladder, ladder.findIndex((k) => error(k) <= RECOGNISABLE_PX))
}

/** Drop rounds between the first and `ladder[known]` until `ABSTRACT_ROUNDS` are
 *  left before it, each time the one whose absence leaves the smallest jump. */
function shortenStart(ladder: number[], known: number): number[] {
  const ks = [...ladder]
  for (let end = known; end > ABSTRACT_ROUNDS; end--) {
    let drop = 1
    for (let i = 2; i < end; i++) if (ks[i + 1] / ks[i - 1] < ks[drop + 1] / ks[drop - 1]) drop = i
    ks.splice(drop, 1)
  }
  return ks
}

export function clampK(k: number): number {
  return Math.min(MAX_K, Math.max(1, Math.round(Number.isFinite(k) ? k : 1)))
}

/** The video's timeline for an image's `autoLadder`. */
export function createTimeline(harmonics: number[]): Timeline {
  const n = harmonics.length
  const first = Math.min(ABSTRACT_ROUNDS, n - 1)
  const rest = n - first
  const fill = (2 * (ROUNDS_TOTAL - first * FIRST_SECONDS)) / rest - NEXT_SECONDS
  const last = Math.min(LAST_SECONDS.max, Math.max(LAST_SECONDS.min, fill))
  const roundSeconds = harmonics.map((_, i) => {
    if (i < first) return FIRST_SECONDS
    const p = rest > 1 ? (i - first) / (rest - 1) : 1
    return Math.round((NEXT_SECONDS + (last - NEXT_SECONDS) * p) * 10) / 10
  })
  return { harmonics, roundSeconds, endCardSeconds: HOLD_SECONDS }
}

/** Seconds at which each round completes (chime times). */
export function chimeTimes(tl: Timeline): number[] {
  let end = 0
  return tl.roundSeconds.map((s) => (end += s))
}

/** When the last round completes and the finished drawing is held. */
export function roundsEnd(tl: Timeline): number {
  return chimeTimes(tl).at(-1) ?? 0
}

export function totalDuration(tl: Timeline): number {
  return roundsEnd(tl) + tl.endCardSeconds
}

/** Single source of truth for what is shown at a given second. */
export function frameAt(tl: Timeline, seconds: number): FrameInfo {
  const time = Math.max(0, seconds)
  const ends = chimeTimes(tl)
  const roundIndex = ends.findIndex((end) => time < end)
  if (roundIndex < 0) {
    const last = ends.length - 1
    return { phase: 'endcard', roundIndex: last, k: tl.harmonics[last], progress: 1, time }
  }
  const progress = (time - (ends[roundIndex - 1] ?? 0)) / tl.roundSeconds[roundIndex]
  return { phase: 'round', roundIndex, k: tl.harmonics[roundIndex], progress, time }
}
