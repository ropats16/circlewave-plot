import type { ChainGeometry } from '../epicycles'
import type { Point2D, Rect } from '../layout'
import type { Canvas2DContext } from '../surface'

/** Where a backdrop is painted: the whole canvas, with the drawing's center. */
export interface Stage {
  width: number
  height: number
  /** min(width, height); looks are designed at 1080. */
  unit: number
  center: Point2D
  /** Where the drawing goes. */
  drawRect: Rect
}

/** The moving parts of one frame, in canvas pixels. */
export interface Machine {
  x: ChainGeometry
  y: ChainGeometry
  pen: Point2D
  center: Point2D
  unit: number
}

export interface Look {
  /** First family is self-hosted (see `loadLookFont`). */
  font: string
  text: string
  line: string
  /** Boldest line, px at 1080; dense drawings get a thinner one. */
  lineWidth: number
  /** Strength of light spilling from the line; 0 for none. */
  bloom: number
  /** Opacity of the previous round's drawing. */
  previous: number
  /** Color and opacity of the user's picture under the drawing. */
  original: { color: string; opacity: number }
  /** Count bottom left and watermark bottom right, or both stacked bottom right. */
  textAt: 'row' | 'corner'
  backdrop(ctx: Canvas2DContext, stage: Stage): void
  /** Things that move slowly behind the drawing: a function of `time` (seconds)
   *  alone, so preview and saved video match. */
  drift?(ctx: Canvas2DContext, stage: Stage, time: number): void
  /** The app page behind the video, `focus` being the video's center
   *  and `free` the width right of the title. */
  page(ctx: Canvas2DContext, width: number, height: number, focus: Point2D, free?: number): void
  machine(ctx: Canvas2DContext, m: Machine, alpha: number): void
}

/** Circles smaller than this (px at 1080) are not drawn; their arms still are. */
const MIN_RADIUS = 9
const TAU = Math.PI * 2

/** Deterministic random numbers in [0, 1): every render of a look is the same. */
export function random(seed: number): () => number {
  let s = seed
  return () => {
    s = Math.imul(s ^ (s >>> 15), s | 1)
    s ^= s + Math.imul(s ^ (s >>> 7), s | 61)
    return ((s ^ (s >>> 14)) >>> 0) / 4294967296
  }
}

export function circle(ctx: Canvas2DContext, x: number, y: number, r: number): void {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, TAU)
}

export function dot(ctx: Canvas2DContext, p: Point2D, r: number, color: string): void {
  ctx.fillStyle = color
  circle(ctx, p.x, p.y, r)
  ctx.fill()
}

/** Calls `draw` for every circle of a chain that is big enough to show. */
export function eachCircle(chain: ChainGeometry, unit: number, draw: (x: number, y: number, r: number) => void): void {
  const min = (MIN_RADIUS * unit) / 1080
  for (const c of chain.circles) if (c.r >= min) draw(c.cx, c.cy, c.r)
}

/** All arms of a chain as one line, ending at its tip. */
export function arms(ctx: Canvas2DContext, chain: ChainGeometry, color: string, width: number): void {
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  chain.joints.forEach((j, i) => (i ? ctx.lineTo(j.x, j.y) : ctx.moveTo(j.x, j.y)))
  ctx.lineTo(chain.tip.x, chain.tip.y)
  ctx.stroke()
}

export function wire(ctx: Canvas2DContext, from: Point2D, to: Point2D): void {
  ctx.beginPath()
  ctx.moveTo(from.x, from.y)
  ctx.lineTo(to.x, to.y)
  ctx.stroke()
}

/** Square grid through `center`. */
export function grid(ctx: Canvas2DContext, w: number, h: number, center: Point2D, step: number, color: string, width: number): void {
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.beginPath()
  for (let x = center.x % step; x < w; x += step) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x, h)
  }
  for (let y = center.y % step; y < h; y += step) {
    ctx.moveTo(0, y)
    ctx.lineTo(w, y)
  }
  ctx.stroke()
}
