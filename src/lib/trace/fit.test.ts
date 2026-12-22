import { describe, expect, it } from 'vitest'
import { endTangent, fitCubics } from './fit'
import { buildGraphTour, buildSkeletonGraph } from './graph'
import { computeHistogram, computeOtsu } from './preprocess'
import { fillSmallHoles, inkValleyCutoff } from './threshold'

/** Digital (8-connected, pixel-center) line from (x0,y0) to (x1,y1). */
function digitalLine(x0: number, y0: number, x1: number, y1: number): number[] {
  const pts: number[] = []
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps
    pts.push(Math.round(x0 + t * (x1 - x0)) + 0.5, Math.round(y0 + t * (y1 - y0)) + 0.5)
  }
  return pts
}

/** Deterministic pseudo-random noise in [-1, 1]. */
function noise(i: number): number {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453
  return 2 * (s - Math.floor(s)) - 1
}

describe('fitCubics / endTangent', () => {
  it('ignores an off-center end point when estimating the end tangent', () => {
    // Horizontal chain whose first point sits 0.5px off the line.
    const pts = [0, 0.5]
    for (let i = 1; i <= 8; i++) pts.push(i, 0)
    const t = endTangent(pts, 0, 1, 0, 8, 4)
    expect(Math.abs(t[1])).toBeLessThan(1e-9)
    expect(t[0]).toBeCloseTo(1, 9)
  })

  it('returns one cubic for data that is already a smooth curve', () => {
    const pts: number[] = []
    for (let i = 0; i <= 30; i++) pts.push(i, 0.01 * i * i)
    expect(fitCubics(pts, 0.5)).toHaveLength(1)
  })
})

describe('graph integration', () => {
  it('gives strokes crossing at a junction one shared (G1) tangent', () => {
    // X crossing of two thin diagonal-ish strokes.
    const w = 80
    const h = 80
    const skel = new Uint8Array(w * h)
    const plot = (pts: number[]): void => {
      for (let i = 0; i < pts.length; i += 2) skel[Math.floor(pts[i + 1]) * w + Math.floor(pts[i])] = 1
    }
    plot(digitalLine(10, 30, 70, 50))
    plot(digitalLine(40, 5, 40, 75))
    const g = buildSkeletonGraph(skel, w, h, { minLength: 4 })
    const hubs: number[] = []
    const deg = new Map<number, number>()
    for (const e of g.edges) {
      deg.set(e.u, (deg.get(e.u) ?? 0) + 1)
      deg.set(e.v, (deg.get(e.v) ?? 0) + 1)
    }
    for (const [node, d] of deg) if (d >= 4) hubs.push(node)
    expect(hubs).toHaveLength(1)
    const hub = hubs[0]
    // Unit direction of each arm leaving the hub (first fitted segment).
    const dirs: [number, number][] = []
    for (const e of g.edges) {
      const p = e.points
      const k = e.n
      if (e.u === hub) dirs.push(unit(p[2] - p[0], p[3] - p[1]))
      if (e.v === hub) dirs.push(unit(p[2 * k - 4] - p[2 * k - 2], p[2 * k - 3] - p[2 * k - 1]))
    }
    expect(dirs).toHaveLength(4)
    // Each arm has an exactly opposite partner.
    for (const a of dirs) {
      const best = Math.min(...dirs.map((b) => a[0] * b[0] + a[1] * b[1]))
      expect(best).toBeLessThan(-0.9999)
    }
  })

  it('fitted edges still meet nodes exactly and retraces stay identical', () => {
    const w = 60
    const h = 60
    const skel = new Uint8Array(w * h)
    for (const [x0, y0, x1, y1] of [
      [30, 30, 30, 5],
      [30, 30, 8, 50],
      [30, 30, 52, 47],
    ]) {
      const pts = digitalLine(x0, y0, x1, y1)
      for (let i = 0; i < pts.length; i += 2) skel[Math.floor(pts[i + 1]) * w + Math.floor(pts[i])] = 1
    }
    const g = buildSkeletonGraph(skel, w, h, { minLength: 4 })
    for (const e of g.edges) {
      expect(e.points[0]).toBe(g.nodesX[e.u])
      expect(e.points[1]).toBe(g.nodesY[e.u])
      expect(e.points[2 * e.n - 2]).toBe(g.nodesX[e.v])
      expect(e.points[2 * e.n - 1]).toBe(g.nodesY[e.v])
    }
    const tour = buildGraphTour(g)
    expect(tour.connectorLength).toBe(0)
    // Every tour vertex lies on some edge's fitted vertex set.
    const verts = new Set<string>()
    for (const e of g.edges) {
      for (let i = 0; i < e.n; i++) verts.add(`${e.points[2 * i]},${e.points[2 * i + 1]}`)
    }
    for (let i = 0; i < tour.n; i++) {
      expect(verts.has(`${tour.points[2 * i]},${tour.points[2 * i + 1]}`)).toBe(true)
    }
  })
})

function unit(x: number, y: number): [number, number] {
  const l = Math.hypot(x, y)
  return [x / l, y / l]
}

describe('fillSmallHoles', () => {
  it('fills pinholes but keeps real holes and border-open background', () => {
    const w = 40
    const h = 20
    const mask = new Uint8Array(w * h)
    // Thick bar rows 4..15, x 2..37.
    for (let y = 4; y <= 15; y++) for (let x = 2; x <= 37; x++) mask[y * w + x] = 1
    // Pinhole (2px) and a real hole (5x5 = 25px).
    mask[8 * w + 6] = 0
    mask[8 * w + 7] = 0
    for (let y = 7; y <= 11; y++) for (let x = 20; x <= 24; x++) mask[y * w + x] = 0
    const filled = fillSmallHoles(mask, w, h, 6)
    expect(filled).toBe(1)
    expect(mask[8 * w + 6]).toBe(1)
    expect(mask[8 * w + 7]).toBe(1)
    expect(mask[9 * w + 22]).toBe(0)
    expect(mask[0]).toBe(0)
  })
})

describe('inkValleyCutoff', () => {
  const histOf = (counts: [number, number, number][]): { hist: Uint32Array; n: number } => {
    // [level, spread, count] gaussian-ish blobs
    const vals: number[] = []
    for (const [level, spread, count] of counts) {
      for (let i = 0; i < count; i++) {
        const v = Math.round(level + spread * noise(level * 1000 + i))
        vals.push(Math.max(0, Math.min(255, v)))
      }
    }
    const g = new Uint8Array(vals)
    return { hist: computeHistogram(g), n: g.length }
  }

  it('moves a cutoff that lands inside a mid-tone mode into the ink valley', () => {
    // Ink at ~65, a grey fill layer at ~165, paper at 250.
    const { hist, n } = histOf([
      [65, 8, 13000],
      [165, 10, 3000],
      [250, 4, 100000],
    ])
    const otsu = 165
    const cut = inkValleyCutoff(hist, otsu, n)
    expect(cut).toBeGreaterThan(75)
    expect(cut).toBeLessThan(150)
  })

  it('leaves a clean bimodal cutoff unchanged', () => {
    const { hist, n } = histOf([
      [30, 10, 8000],
      [235, 10, 90000],
    ])
    const otsu = computeOtsu(hist, n).threshold
    expect(inkValleyCutoff(hist, otsu, n)).toBe(otsu)
  })
})
