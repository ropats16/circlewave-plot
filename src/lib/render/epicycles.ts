/**
 * Pure epicycle chain evaluation, residual arm calculation, and closed-path sampling.
 * Zero DOM / canvas dependencies.
 */

import type { Epicycle, PointPath, Spectrum } from '../types'
import type { Point2D, RenderLayout } from './layout'
import { normToScreen } from './layout'

export interface EpicycleCircle {
  cx: number
  cy: number
  r: number
}

export interface ResidualArm {
  from: Point2D
  to: Point2D
  length: number
}

export interface ChainGeometry {
  origin: Point2D
  /** Circles for each explicitly drawn harmonic arm (same length as drawn arms). */
  circles: EpicycleCircle[]
  /** Vertices from origin through each arm's endpoint (length = arms.length + 1). */
  joints: Point2D[]
  /** Single faint residual arm connecting the last drawn joint to the exact projected tip, if needed. */
  residual: ResidualArm | null
  /** Final tip coordinate of the chain (after residual if present). */
  tip: Point2D
}

export interface ChainsEvaluation {
  pen: Point2D
  xChain: ChainGeometry
  yChain: ChainGeometry
}

const TWO_PI = Math.PI * 2

/**
 * Evaluate the real Fourier series directly at t in [0, 1] using harmonics 0..k.
 * Exact reference evaluation (O(k)); used for tests and small k.
 */
export function evaluateFourierExact(spectrum: Spectrum, k: number, t: number): Point2D {
  const kEff = Math.min(Math.max(0, Math.floor(k)), spectrum.maxK)
  let x = spectrum.ax[0] ?? 0
  let y = spectrum.ay[0] ?? 0
  const base = TWO_PI * t
  for (let h = 1; h <= kEff; h++) {
    const theta = base * h
    const c = Math.cos(theta)
    const s = Math.sin(theta)
    x += spectrum.ax[h] * c + spectrum.bx[h] * s
    y += spectrum.ay[h] * c + spectrum.by[h] * s
  }
  return { x, y }
}

/**
 * Sample a closed PointPath at normalized parameter t in [0, 1] using linear interpolation.
 * Wraps the last point back to the first (closed implicitly per contract).
 */
export function sampleClosedPath(path: PointPath, t: number): Point2D {
  const { xy, n } = path
  if (n <= 0) return { x: 0, y: 0 }
  if (n === 1) return { x: xy[0], y: xy[1] }

  // Wrap t into [0, 1); note t === 1 maps smoothly back to index 0.
  let wrapped = t % 1
  if (wrapped < 0) wrapped += 1

  const u = wrapped * n
  const i0 = Math.floor(u) % n
  const i1 = (i0 + 1) % n
  const frac = u - Math.floor(u)

  const x0 = xy[2 * i0]
  const y0 = xy[2 * i0 + 1]
  const x1 = xy[2 * i1]
  const y1 = xy[2 * i1 + 1]

  return {
    x: x0 + (x1 - x0) * frac,
    y: y0 + (y1 - y0) * frac,
  }
}

/**
 * Compute one epicycle chain (either 'x' or 90°-rotated 'y') in screen coordinates.
 *
 * - For axis === 'x': each arm vector is r * (cos(θ + phase), sin(θ + phase)) * scale,
 *   so the sum of dx equals the real Fourier x-sum in screen pixels.
 * - For axis === 'y': each arm vector is rotated +90° to r * (-sin(θ + phase), cos(θ + phase)) * scale,
 *   so the sum of dy equals the real Fourier y-sum in screen pixels.
 * - When `includeResidual` is true, a residual arm closes any remaining offset from
 *   the last drawn harmonic joint to `targetCoord` (penX for 'x', penY for 'y'),
 *   guaranteeing exact tip-to-pen projection.
 */
export function evaluateChain(
  origin: Point2D,
  arms: readonly Epicycle[],
  axis: 'x' | 'y',
  t: number,
  scale: number,
  targetCoord: number,
  includeResidual: boolean,
): ChainGeometry {
  const circles: EpicycleCircle[] = new Array(arms.length)
  const joints: Point2D[] = new Array(arms.length + 1)

  let curX = origin.x
  let curY = origin.y
  joints[0] = { x: curX, y: curY }

  const base = TWO_PI * t
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i]
    const radiusPx = arm.r * scale
    circles[i] = { cx: curX, cy: curY, r: radiusPx }

    const angle = base * arm.k + arm.phase
    const cosA = Math.cos(angle)
    const sinA = Math.sin(angle)

    if (axis === 'x') {
      curX += radiusPx * cosA
      curY += radiusPx * sinA
    } else {
      // Rotated +90° so screen Y component equals r * cos(angle)
      curX += -radiusPx * sinA
      curY += radiusPx * cosA
    }

    joints[i + 1] = { x: curX, y: curY }
  }

  let residual: ResidualArm | null = null
  let tip: Point2D = { x: curX, y: curY }

  if (includeResidual) {
    if (axis === 'x') {
      const dx = targetCoord - curX
      const to: Point2D = { x: targetCoord, y: curY }
      residual = {
        from: { x: curX, y: curY },
        to,
        length: Math.abs(dx),
      }
      tip = to
    } else {
      const dy = targetCoord - curY
      const to: Point2D = { x: curX, y: targetCoord }
      residual = {
        from: { x: curX, y: curY },
        to,
        length: Math.abs(dy),
      }
      tip = to
    }
  }

  return {
    origin: { x: origin.x, y: origin.y },
    circles,
    joints,
    residual,
    tip,
  }
}

/** Scale (px per normalized unit) that fits a chain whose radii sum to
 *  `radiusSum` inside `radiusBudget`, never larger than the drawing scale. */
export function chainScaleFor(drawScale: number, radiusBudget: number, radiusSum: number): number {
  if (!(radiusSum > 0)) return drawScale
  return Math.min(drawScale, radiusBudget / radiusSum)
}

/**
 * Evaluate both X-chain and Y-chain and pen position in screen pixels.
 *
 * Chains are drawn compactly at their own scale (`chainScales`, default = drawing
 * scale) around fixed origins. When undrawn harmonics exist (kEff > arms), a
 * residual arm closes the chain to the exact scaled value, so the chain tip always
 * represents the true coordinate: xTip.x = origin.x + sx * (pen.x - dcX), and
 * likewise for y. Dashed lines then connect each tip to the pen.
 */
export function evaluateChains(
  layout: RenderLayout,
  xArms: readonly Epicycle[],
  yArms: readonly Epicycle[],
  kEff: number,
  t: number,
  penNorm: Point2D,
  chainScales?: { x: number; y: number },
): ChainsEvaluation {
  const pen = normToScreen(layout, penNorm.x, penNorm.y)
  const sx = chainScales?.x ?? layout.scale
  const sy = chainScales?.y ?? layout.scale
  const needsResidualX = kEff > xArms.length
  const needsResidualY = kEff > yArms.length

  const xChain = evaluateChain(
    layout.xChainOrigin,
    xArms,
    'x',
    t,
    sx,
    layout.xChainOrigin.x + (penNorm.x - layout.dcX) * sx,
    needsResidualX,
  )
  const yChain = evaluateChain(
    layout.yChainOrigin,
    yArms,
    'y',
    t,
    sy,
    layout.yChainOrigin.y + (penNorm.y - layout.dcY) * sy,
    needsResidualY,
  )

  return { pen, xChain, yChain }
}
