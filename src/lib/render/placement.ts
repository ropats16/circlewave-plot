/**
 * Where the x(t) / y(t) epicycle chains go, and how big they are.
 *
 * Each chain gets the best free slot, decided once per scene and canvas shape: as
 * large as fits up to a target size, x preferring above the drawing and y its
 * left. A wire then joins its tip to the pen.
 * "Fits" uses the chain's real extent over all t and all rounds, against the
 * drawing's ink hull, the text strips along the top and bottom and the margins.
 *
 * Pure. Works in units of min(width, height) on a canonical canvas shape, so a
 * preview and an export of the same aspect always agree.
 */
import type { Epicycle, PointPath } from '../types'
import { sampleClosedPath } from './epicycles'
import type { Point2D, RenderLayout } from './layout'
import { computeLayout, equationStrip, textStrip } from './layout'

/** Bounds relative to the chain origin, in normalized (scale 1) units. */
export interface Extent {
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface PlacedChain {
  origin: Point2D
  /** Pixels per normalized unit. */
  scale: number
}

export interface ChainPlacement {
  x: PlacedChain
  y: PlacedChain
}

/**
 * Bounds of everything a chain draws, over all t: every circle and joint of
 * every prefix (rounds with few harmonics), and for each of `paths` (rounds with
 * more harmonics than arms) the residual arm, its circle and the tip.
 */
export function chainExtent(
  arms: readonly Epicycle[],
  axis: 'x' | 'y',
  dc: number,
  paths: readonly PointPath[],
  steps = 4096,
): Extent {
  const e: Extent = { x0: 0, y0: 0, x1: 0, y1: 0 }
  const grow = (x: number, y: number, r: number): void => {
    if (x - r < e.x0) e.x0 = x - r
    if (x + r > e.x1) e.x1 = x + r
    if (y - r < e.y0) e.y0 = y - r
    if (y + r > e.y1) e.y1 = y + r
  }
  const n = arms.length
  const cos = new Float64Array(n)
  const sin = new Float64Array(n)
  const dCos = new Float64Array(n)
  const dSin = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    cos[i] = Math.cos(arms[i].phase)
    sin[i] = Math.sin(arms[i].phase)
    const d = (2 * Math.PI * arms[i].k) / steps
    dCos[i] = Math.cos(d)
    dSin[i] = Math.sin(d)
  }
  for (let s = 0; s < steps; s++) {
    let x = 0
    let y = 0
    for (let i = 0; i < n; i++) {
      const r = arms[i].r
      grow(x, y, r)
      const c = cos[i]
      const d = sin[i]
      if (axis === 'x') {
        x += r * c
        y += r * d
      } else {
        x -= r * d
        y += r * c
      }
      cos[i] = c * dCos[i] - d * dSin[i]
      sin[i] = d * dCos[i] + c * dSin[i]
    }
    grow(x, y, 0)
    for (const path of paths) {
      const pen = sampleClosedPath(path, s / steps)
      const target = axis === 'x' ? pen.x - dc : pen.y - dc
      grow(x, y, Math.abs(target - (axis === 'x' ? x : y)))
    }
  }
  return e
}

/** Grid cells per unit of min(width, height). */
const CELLS = 72
/** Preferred larger side of a free slot, and the smallest acceptable one. */
const TARGET = 0.4
const MIN_SIZE = 0.12
/** Slots may magnify a chain up to this much over the drawing: along the short
 *  side of a very narrow drawing it is otherwise too small to read. */
const MAX_MAGNIFY = 3
/** Clearance around text and ink. */
const GAP = 0.015
/** Clearance to the canvas edge: inside the blueprint look's frame. */
const EDGE = 0.05

interface Grid {
  w: number
  h: number
  /** Summed-area table of blocked cells, (w + 1) x (h + 1). */
  sum: Int32Array
}

interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

interface Candidate {
  origin: Point2D
  scale: number
  score: number
}

function buildGrid(layout: RenderLayout, ink: PointPath): Grid {
  const w = Math.floor(layout.width * CELLS)
  const h = Math.floor(layout.height * CELLS)
  const inked = new Uint8Array(w * h)
  for (let i = 0; i < ink.n; i++) {
    const x = Math.floor((layout.center.x + ink.xy[2 * i] * layout.scale) * CELLS)
    const y = Math.floor((layout.center.y + ink.xy[2 * i + 1] * layout.scale) * CELLS)
    if (x >= 0 && x < w && y >= 0 && y < h) inked[y * w + x] = 1
  }
  // Ink hull: a cell enclosed by ink both along its row and along its column
  // belongs to the drawing even when empty (inside of a ring or a figure).
  const left = new Int32Array(h).fill(w)
  const right = new Int32Array(h).fill(-1)
  const top = new Int32Array(w).fill(h)
  const bottom = new Int32Array(w).fill(-1)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!inked[y * w + x]) continue
      left[y] = Math.min(left[y], x)
      right[y] = Math.max(right[y], x)
      top[x] = Math.min(top[x], y)
      bottom[x] = Math.max(bottom[x], y)
    }
  }
  const blocked = new Uint8Array(w * h)
  const block = (x0: number, y0: number, x1: number, y1: number): void => {
    for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) {
      blocked.fill(1, y * w + Math.max(0, x0), y * w + Math.max(0, Math.min(w, x1 + 1)))
    }
  }
  const gap = Math.ceil(GAP * CELLS)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = x >= left[y] && x <= right[y] && y >= top[x] && y <= bottom[x]
      if (inside) block(x - gap, y - gap, x + gap, y + gap)
    }
  }
  const px = (v: number): number => Math.floor(v * CELLS)
  // Circle count and watermark: the whole bottom strip.
  block(0, px(layout.height - textStrip(layout)), w - 1, h - 1)
  const edge = px(EDGE)
  block(0, 0, edge, h - 1)
  block(w - 1 - edge, 0, w - 1, h - 1)
  // The equation: the whole top strip.
  block(0, 0, w - 1, px(equationStrip(layout)))

  const sum = new Int32Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      row += blocked[y * w + x]
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row
    }
  }
  return { w, h, sum }
}

function isFree(g: Grid, b: Box): boolean {
  const x0 = Math.floor(b.x0 * CELLS)
  const y0 = Math.floor(b.y0 * CELLS)
  const x1 = Math.floor(b.x1 * CELLS) + 1
  const y1 = Math.floor(b.y1 * CELLS) + 1
  if (x0 < 0 || y0 < 0 || x1 > g.w || y1 > g.h) return false
  const s = g.sum
  const W = g.w + 1
  return s[y1 * W + x1] - s[y0 * W + x1] - s[y1 * W + x0] + s[y0 * W + x0] === 0
}

function boxOf(e: Extent, o: Point2D, scale: number): Box {
  return { x0: o.x + e.x0 * scale, y0: o.y + e.y0 * scale, x1: o.x + e.x1 * scale, y1: o.y + e.y1 * scale }
}

function apart(a: Box, b: Box): boolean {
  return a.x1 + GAP < b.x0 || b.x1 + GAP < a.x0 || a.y1 + GAP < b.y0 || b.y1 + GAP < a.y0
}

function sizeOf(e: Extent): number {
  return Math.max(e.x1 - e.x0, e.y1 - e.y0, 1e-6)
}

/** Best free slot, avoiding `other`. `side` pulls the search that far right (x
 *  chain only) to leave room for the other chain; it does not count in the score. */
function freeSpot(g: Grid, l: RenderLayout, e: Extent, axis: 'x' | 'y', other: Box | null, side = 0): Candidate | null {
  const size = sizeOf(e)
  const max = Math.min(l.scale * MAX_MAGNIFY, TARGET / size)
  const min = MIN_SIZE / size
  const fits = (c: Point2D, scale: number): Point2D | null => {
    // `c` is the center of the chain's extent.
    const o = { x: c.x - ((e.x0 + e.x1) / 2) * scale, y: c.y - ((e.y0 + e.y1) / 2) * scale }
    const b = boxOf(e, o, scale)
    return isFree(g, b) && (!other || apart(b, other)) ? o : null
  }
  let best: Candidate | null = null
  let bestPull = -Infinity
  for (let gy = 0; gy < g.h; gy += 2) {
    for (let gx = 0; gx < g.w; gx += 2) {
      const c = { x: (gx + 0.5) / CELLS, y: (gy + 0.5) / CELLS }
      let origin = fits(c, Math.min(min, max))
      if (!origin) continue
      let lo = Math.min(min, max)
      let hi = max
      const full = fits(c, max)
      if (full) {
        origin = full
        lo = max
      } else {
        for (let k = 0; k < 6; k++) {
          const mid = (lo + hi) / 2
          const o = fits(c, mid)
          if (o) {
            origin = o
            lo = mid
          } else hi = mid
        }
      }
      const dx = c.x - l.center.x
      const dy = c.y - l.center.y
      // x reads best above the pen, y beside it on the left.
      const off = axis === 'x' ? Math.abs(dx) + (dy > 0 ? 0.6 + dy : 0) : Math.abs(dy) + (dx > 0 ? 0.6 + dx : 0)
      // Under the drawing is the last choice for either.
      const under = dy > 0.2 ? 0.3 : 0
      const score = (lo * size) / TARGET - 0.3 * off - 0.1 * Math.hypot(dx, dy) - under
      const pull = score + (side ? 0.3 * (Math.abs(dx) - Math.abs(dx - side)) : 0)
      if (pull > bestPull) {
        bestPull = pull
        best = { origin, scale: lo, score }
      }
    }
  }
  return best
}

interface Choice {
  x: Candidate
  y: Candidate
}

/** Best non-overlapping pair of spots. */
function solve(l: RenderLayout, ink: PointPath, ex: Extent, ey: Extent): Choice | null {
  const g = buildGrid(l, ink)
  const pairs: Choice[] = []
  const add = (x: Candidate | null, y: Candidate | null): void => {
    if (x && y && apart(boxOf(ex, x.origin, x.scale), boxOf(ey, y.origin, y.scale))) pairs.push({ x, y })
  }
  const xs = [0, 0.25, -0.25].map((side) => freeSpot(g, l, ex, 'x', null, side))
  const y = freeSpot(g, l, ey, 'y', null)
  for (const x of xs) {
    add(x, y)
    if (x) add(x, freeSpot(g, l, ey, 'y', boxOf(ex, x.origin, x.scale)))
  }
  if (y) add(freeSpot(g, l, ex, 'x', boxOf(ey, y.origin, y.scale)), y)
  let best: Choice | null = null
  for (const p of pairs) if (!best || p.x.score + p.y.score > best.x.score + best.y.score) best = p
  return best
}

/** The supported canvas shapes (width / height). */
export const CANVAS_SHAPES = [9 / 16, 1, 16 / 9]

/** What placement depends on besides the canvas. */
export interface PlacementInput {
  /** Content box width / height. */
  aspect: number
  dcX: number
  dcY: number
  /** The finished drawing, normalized. */
  ink: PointPath
  /** Extents of both chains, from `chainExtent`. */
  x: Extent
  y: Extent
}

/** Solution for one canvas shape, in units of min(width, height). */
export interface SolvedPlacement {
  shape: number
  choice: Choice | null
}

/** Canonical shape: preview canvases are rounded to whole pixels, and that must
 *  not tip a decision the other way in the export. */
export function canvasShape(width: number, height: number): number {
  const raw = width / height
  return CANVAS_SHAPES.find((s) => Math.abs(raw / s - 1) < 0.01) ?? raw
}

/** Search for the best placement on a canvas of this shape (tens of ms). */
export function solvePlacement(shape: number, input: PlacementInput): SolvedPlacement {
  const { aspect, dcX, dcY, ink, x: ex, y: ey } = input
  const l = computeLayout(shape >= 1 ? shape * 1e3 : 1e3, shape >= 1 ? 1e3 : 1e3 / shape, aspect, dcX, dcY)
  const unit: RenderLayout = {
    ...l,
    width: l.width / 1e3,
    height: l.height / 1e3,
    unit: 1,
    scale: l.scale / 1e3,
    center: { x: l.center.x / 1e3, y: l.center.y / 1e3 },
  }
  return { shape, choice: solve(unit, ink, ex, ey) }
}

/** Map a solved placement to a canvas of its shape. Cheap. */
export function applyPlacement(layout: RenderLayout, solved: SolvedPlacement, ex: Extent, ey: Extent): ChainPlacement {
  const { choice } = solved
  const px = layout.unit
  if (!choice) {
    // Nothing free (degenerate canvas): the fixed bands above and left.
    const fit = (e: Extent, radius: number): number => Math.min(layout.scale, (2 * radius) / sizeOf(e))
    const sx = fit(ex, layout.xChainRadius)
    const sy = fit(ey, layout.yChainRadius)
    const at = (o: Point2D, e: Extent, s: number): Point2D => ({
      x: o.x - ((e.x0 + e.x1) / 2) * s,
      y: o.y - ((e.y0 + e.y1) / 2) * s,
    })
    return {
      x: { origin: at(layout.xChainOrigin, ex, sx), scale: sx },
      y: { origin: at(layout.yChainOrigin, ey, sy), scale: sy },
    }
  }
  const place = (c: Candidate): PlacedChain => ({ origin: { x: c.origin.x * px, y: c.origin.y * px }, scale: c.scale * px })
  return { x: place(choice.x), y: place(choice.y) }
}

/**
 * Place both chains for a canvas. `ink` is the finished drawing (normalized),
 * `ex` / `ey` the chains' extents from `chainExtent`.
 */
export function placeChains(layout: RenderLayout, aspect: number, ink: PointPath, ex: Extent, ey: Extent): ChainPlacement {
  const input = { aspect, dcX: layout.dcX, dcY: layout.dcY, ink, x: ex, y: ey }
  return applyPlacement(layout, solvePlacement(canvasShape(layout.width, layout.height), input), ex, ey)
}
