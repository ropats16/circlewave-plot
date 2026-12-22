/**
 * Where the x(t) / y(t) epicycle chains go, and how big they are.
 *
 * Rule, decided once per scene and canvas shape:
 *  - A chain is ALIGNED when it fits free space at the drawing's own scale with
 *    its origin on the drawing's DC line: its tip then sits exactly above/beside
 *    the pen and the dashed line is vertical (x) or horizontal (y).
 *  - Otherwise it gets the best free SLOT: as large as fits up to a target size,
 *    x preferring above the drawing and y preferring its left; dashes slant.
 * The drawing gives up at most 8% of its size, and only if that aligns a chain
 * that would otherwise not fit (a chain at drawing scale is about as large as the
 * drawing, so this mostly happens beside tall figures on wide canvases).
 * "Fits" uses the chain's real extent over all t and all rounds, against the
 * drawing's ink hull, the equations, the HUD / watermark strip and the margins.
 *
 * Pure. Works in units of min(width, height) on a canonical canvas shape, so a
 * preview and an export of the same aspect always agree.
 */
import type { Epicycle, PointPath } from '../types'
import { sampleClosedPath } from './epicycles'
import type { Point2D, RenderLayout } from './layout'
import { computeLayout, scaleDrawing } from './layout'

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
  /** Tip shares the pen's x (x chain) or y (y chain). */
  aligned: boolean
}

export interface ChainPlacement {
  /** Factor applied to the drawing's scale (see `scaleDrawing`). */
  drawing: number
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
const TARGET = 0.42
const MIN_SIZE = 0.12
/** Slots may magnify a chain up to this much over the drawing: along the short
 *  side of a very narrow drawing it is otherwise too small to read. */
const MAX_MAGNIFY = 3
/** An aligned chain larger than this would dwarf the drawing. */
const MAX_ALIGNED = 0.6
/** Clearance around text and ink. */
const GAP = 0.015
/** Drawing size kept when that lets a chain align. */
const SHRINK = 0.92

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
  aligned: boolean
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
  // Equations, top-left: three serif lines at 0.023 (see drawEquations).
  block(0, 0, px(layout.padX + 0.52 + GAP), px(layout.padTop + 0.085 + GAP))
  // HARMONICS counter, round counter and watermark: the whole bottom strip.
  block(0, px(layout.height - layout.padBottom - 0.036 - 0.072 - GAP), w - 1, h - 1)
  const edge = px(0.02)
  block(0, 0, edge, h - 1)
  block(w - 1 - edge, 0, w - 1, h - 1)
  block(0, 0, w - 1, edge)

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

/** Best aligned position: same scale as the drawing, nearest to it. */
function alignedSpot(g: Grid, l: RenderLayout, e: Extent, axis: 'x' | 'y'): Candidate | null {
  const size = sizeOf(e) * l.scale
  if (size > MAX_ALIGNED || size < MIN_SIZE) return null
  const fixed = axis === 'x' ? l.center.x + l.dcX * l.scale : l.center.y + l.dcY * l.scale
  const middle = axis === 'x' ? l.center.y : l.center.x
  let best: Candidate | null = null
  const count = axis === 'x' ? g.h : g.w
  for (let i = 0; i < count; i++) {
    const v = (i + 0.5) / CELLS
    const origin = axis === 'x' ? { x: fixed, y: v } : { x: v, y: fixed }
    if (!isFree(g, boxOf(e, origin, l.scale))) continue
    // Above / left first, then as close to the drawing as it gets.
    const score = 1.5 - 0.1 * Math.abs(v - middle) - (v > middle ? 0.2 : 0)
    if (!best || score > best.score) best = { origin, scale: l.scale, aligned: true, score }
  }
  return best
}

/** Best free slot, avoiding `other`. */
function freeSpot(g: Grid, l: RenderLayout, e: Extent, axis: 'x' | 'y', other: Box | null): Candidate | null {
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
      const score = (lo * size) / TARGET - 0.3 * off - 0.1 * Math.hypot(dx, dy)
      if (!best || score > best.score) best = { origin, scale: lo, aligned: false, score }
    }
  }
  return best
}

interface Choice {
  x: Candidate
  y: Candidate
}

function alignedCount(c: Choice): number {
  return Number(c.x.aligned) + Number(c.y.aligned)
}

/** Best non-overlapping pair of spots for one drawing size. */
function solve(l: RenderLayout, ink: PointPath, ex: Extent, ey: Extent): Choice | null {
  const g = buildGrid(l, ink)
  const pairs: Choice[] = []
  const add = (x: Candidate | null, y: Candidate | null): void => {
    if (x && y && apart(boxOf(ex, x.origin, x.scale), boxOf(ey, y.origin, y.scale))) pairs.push({ x, y })
  }
  const xs = [alignedSpot(g, l, ex, 'x'), freeSpot(g, l, ex, 'x', null)]
  const ys = [alignedSpot(g, l, ey, 'y'), freeSpot(g, l, ey, 'y', null)]
  for (const x of xs) {
    for (const y of ys) add(x, y)
    if (x) add(x, freeSpot(g, l, ey, 'y', boxOf(ex, x.origin, x.scale)))
  }
  for (const y of ys) if (y) add(freeSpot(g, l, ex, 'x', boxOf(ey, y.origin, y.scale)), y)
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
  drawing: number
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
    padX: l.padX / 1e3,
    padTop: l.padTop / 1e3,
    padBottom: l.padBottom / 1e3,
    scale: l.scale / 1e3,
    center: { x: l.center.x / 1e3, y: l.center.y / 1e3 },
  }
  let choice = solve(unit, ink, ex, ey)
  let drawing = 1
  if (!choice || !choice.x.aligned || !choice.y.aligned) {
    const smaller = solve(scaleDrawing(unit, SHRINK), ink, ex, ey)
    if (smaller && alignedCount(smaller) > (choice ? alignedCount(choice) : 0)) {
      choice = smaller
      drawing = SHRINK
    }
  }
  return { shape, drawing, choice }
}

/** Map a solved placement to a canvas of its shape. Cheap. */
export function applyPlacement(layout: RenderLayout, solved: SolvedPlacement, ex: Extent, ey: Extent): ChainPlacement {
  const { choice, drawing } = solved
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
      drawing,
      x: { origin: at(layout.xChainOrigin, ex, sx), scale: sx, aligned: false },
      y: { origin: at(layout.yChainOrigin, ey, sy), scale: sy, aligned: false },
    }
  }
  const { x, y } = choice
  const place = (c: Candidate, axis: 'x' | 'y'): PlacedChain => ({
    origin: {
      x: c.aligned && axis === 'x' ? layout.center.x + layout.dcX * layout.scale * drawing : c.origin.x * px,
      y: c.aligned && axis === 'y' ? layout.center.y + layout.dcY * layout.scale * drawing : c.origin.y * px,
    },
    scale: c.aligned ? layout.scale * drawing : c.scale * px,
    aligned: c.aligned,
  })
  return { drawing, x: place(x, 'x'), y: place(y, 'y') }
}

/**
 * Place both chains for a canvas. `ink` is the finished drawing (normalized),
 * `ex` / `ey` the chains' extents from `chainExtent`.
 */
export function placeChains(layout: RenderLayout, aspect: number, ink: PointPath, ex: Extent, ey: Extent): ChainPlacement {
  const input = { aspect, dcX: layout.dcX, dcY: layout.dcY, ink, x: ex, y: ey }
  return applyPlacement(layout, solvePlacement(canvasShape(layout.width, layout.height), input), ex, ey)
}
