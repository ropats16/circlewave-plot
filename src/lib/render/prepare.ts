/**
 * Everything the renderer needs that costs Fourier or search work, for a whole
 * video. Pure and canvas-free; normally run in `src/lib/prepare/worker.ts`.
 */
import { epicycles, reconstruct } from '../fourier/index'
import { EXPORT_PX } from '../timeline'
import type { Epicycle, PointPath, Spectrum } from '../types'
import { strokeSpacing } from './density'
import { chooseOutSamples } from './layout'
import { CANVAS_SHAPES, chainExtent, solvePlacement } from './placement'
import type { PlacementInput, SolvedPlacement } from './placement'

export interface PreparedRound {
  /** Harmonics actually used (within the spectrum). */
  kEff: number
  path: PointPath
  xArms: Epicycle[]
  yArms: Epicycle[]
}

export interface PreparedScene {
  /** One per entry of the timeline's harmonics. */
  rounds: PreparedRound[]
  placementInput: PlacementInput
  /** One per entry of `CANVAS_SHAPES`. */
  placements: SolvedPlacement[]
  /** Distance between strokes in the busy parts (see `strokeSpacing`). */
  spacing: number
}

/** Harmonics used to measure ink and chain extents for placement: beyond a few
 *  thousand the path moves by well under a pixel. */
const PLACEMENT_MAX_K = 4096

/** Running curve length by harmonic count, px at the largest export. RMS speed,
 *  so never less than the true length. */
function lengthCurve(s: Spectrum, maxK: number): Float64Array {
  const out = new Float64Array(maxK + 1)
  let sum = 0
  for (let k = 1; k <= maxK; k++) {
    sum += 0.5 * k * k * (s.ax[k] ** 2 + s.bx[k] ** 2 + s.ay[k] ** 2 + s.by[k] ** 2)
    out[k] = 2 * Math.PI * Math.sqrt(sum) * EXPORT_PX
  }
  return out
}

export function prepareScene(
  spectrum: Spectrum,
  harmonics: readonly number[],
  aspect: number,
  maxArms: number,
  onProgress?: (p: number) => void,
): PreparedScene {
  const kEffs = harmonics.map((k) => Math.min(Math.max(1, Math.floor(k)), Math.max(1, spectrum.maxK)))
  const top = Math.max(1, ...kEffs)
  const lengths = lengthCurve(spectrum, Math.min(top, spectrum.maxK))
  const xAll = epicycles(spectrum, 'x', top, maxArms)
  const yAll = epicycles(spectrum, 'y', top, maxArms)
  const steps = kEffs.length + 1 + CANVAS_SHAPES.length
  let done = 0
  const step = (): void => onProgress?.(++done / steps)

  const rounds = kEffs.map((kEff): PreparedRound => {
    const path = reconstruct(spectrum, kEff, chooseOutSamples(spectrum.n, kEff, lengths[kEff]))
    step()
    return { kEff, path, xArms: xAll.slice(0, kEff), yArms: yAll.slice(0, kEff) }
  })

  const small = (k: number): number => Math.min(k, PLACEMENT_MAX_K)
  const pathAt = (k: number): PointPath => {
    const round = rounds.find((r) => r.kEff === k)
    return round ? round.path : reconstruct(spectrum, k, chooseOutSamples(spectrum.n, k, lengths[k]))
  }
  const beyond = [...new Set(kEffs.map(small))].filter((k) => k > maxArms).map(pathAt)
  const dcX = spectrum.ax[0] ?? 0
  const dcY = spectrum.ay[0] ?? 0
  const placementInput: PlacementInput = {
    aspect,
    dcX,
    dcY,
    ink: top > maxArms ? beyond[beyond.length - 1] : pathAt(top),
    x: chainExtent(xAll, 'x', dcX, beyond),
    y: chainExtent(yAll, 'y', dcY, beyond),
  }
  step()
  const placements = CANVAS_SHAPES.map((shape) => {
    const solved = solvePlacement(shape, placementInput)
    step()
    return solved
  })
  return { rounds, placementInput, placements, spacing: strokeSpacing(placementInput.ink) }
}
