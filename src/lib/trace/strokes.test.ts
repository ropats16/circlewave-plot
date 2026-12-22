import { describe, expect, it } from 'vitest'
import { DEFAULT_TRACE_OPTIONS } from '../types'
import { buildGraphTour, buildSkeletonGraph, type SkeletonGraph } from './graph'
import { traceGrayscale } from './pipeline'
import { zhangSuenThin } from './skeleton'
import { buildInkCoverage, findCorners } from './smooth'
import { smoothStroke } from './strokes'
import { thresholdLineArt } from './threshold'

type Seg = [number, number, number, number]

/** Anti-aliased strokes, dark on white: coverage from the distance to each shape. */
function draw(w: number, h: number, width: number, segs: Seg[], rings: [number, number, number][] = []): Uint8Array {
  const img = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5
      const py = y + 0.5
      let d = Infinity
      for (const s of segs) d = Math.min(d, segDist(px, py, s))
      for (const [cx, cy, r] of rings) d = Math.min(d, Math.abs(Math.hypot(px - cx, py - cy) - r))
      img[y * w + x] = Math.round(255 * Math.max(0, Math.min(1, d - width / 2 + 0.5)))
    }
  }
  return img
}

function segDist(px: number, py: number, [ax, ay, bx, by]: Seg): number {
  const vx = bx - ax
  const vy = by - ay
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)))
  return Math.hypot(ax + t * vx - px, ay + t * vy - py)
}

function graphOf(img: Uint8Array, w: number, h: number): SkeletonGraph {
  const { mask, cutoff, normalized } = thresholdLineArt(img, w, h, 0.5, false)
  const ink = buildInkCoverage(normalized, w, h, cutoff)
  return buildSkeletonGraph(zhangSuenThin(mask, w, h), w, h, { minLength: 8, ink })
}

/** Largest distance from any traced vertex to the true geometry, ends excluded. */
function maxError(g: SkeletonGraph, truth: (x: number, y: number) => number): number {
  let m = 0
  for (const e of g.edges) for (let i = 0; i < e.n; i++) m = Math.max(m, truth(e.points[2 * i], e.points[2 * i + 1]))
  return m
}

function degrees(g: SkeletonGraph): number[] {
  const deg = new Map<number, number>()
  for (const e of g.edges) {
    deg.set(e.u, (deg.get(e.u) ?? 0) + 1)
    deg.set(e.v, (deg.get(e.v) ?? 0) + 1)
  }
  return [...deg.values()].sort((a, b) => b - a)
}

describe('vectorizeStrokes', () => {
  for (const width of [2.5, 6, 16]) {
    it(`keeps crossing lines straight through one shared node (stroke ${width}px)`, () => {
      const segs: Seg[] = [
        [20, 40, 280, 200],
        [20, 200, 280, 50],
      ]
      const g = graphOf(draw(300, 240, width, segs), 300, 240)
      expect(degrees(g)[0]).toBe(4)
      expect(degrees(g).filter((d) => d > 2)).toHaveLength(1)
      const err = maxError(g, (x, y) => Math.min(...segs.map((s) => segDist(x, y, s))))
      expect(err).toBeLessThan(Math.max(0.25, 0.03 * width))
    })
  }

  it('puts corners on the intersection of their sides', () => {
    const pts: [number, number][] = [
      [40, 170],
      [150, 30],
      [260, 170],
    ]
    const segs = pts.map((p, i): Seg => [...p, ...pts[(i + 1) % 3]])
    const g = graphOf(draw(300, 200, 3, segs), 300, 200)
    for (const [cx, cy] of pts) {
      let best = Infinity
      for (const e of g.edges) for (let i = 0; i < e.n; i++) best = Math.min(best, Math.hypot(e.points[2 * i] - cx, e.points[2 * i + 1] - cy))
      expect(best).toBeLessThan(0.6)
    }
    expect(maxError(g, (x, y) => Math.min(...segs.map((s) => segDist(x, y, s))))).toBeLessThan(0.5)
  })

  it('traces circles round, including where a line crosses them', () => {
    const line: Seg = [10, 100, 190, 100]
    const g = graphOf(draw(200, 200, 3, [line], [[100, 100, 60]]), 200, 200)
    const err = maxError(g, (x, y) => Math.min(segDist(x, y, line), Math.abs(Math.hypot(x - 100, y - 100) - 60)))
    expect(err).toBeLessThan(0.4)
  })

  it('keeps parallel strokes 3px apart separate and straight', () => {
    const segs = [0, 1, 2, 3].map((i): Seg => [20, 40 + 3 * i, 220, 60 + 3 * i])
    const g = graphOf(draw(240, 110, 1.2, segs), 240, 110)
    expect(g.edges).toHaveLength(4)
    expect(maxError(g, (x, y) => Math.min(...segs.map((s) => segDist(x, y, s))))).toBeLessThan(0.35)
  })

  it('keeps a small ring hanging off a line', () => {
    const g = graphOf(draw(120, 80, 2, [[10, 60, 110, 60], [60, 60, 60, 44]], [[60, 38, 6]]), 120, 80)
    const top = Math.min(...g.edges.flatMap((e) => Array.from({ length: e.n }, (_, i) => e.points[2 * i + 1])))
    expect(top).toBeGreaterThan(31)
    expect(top).toBeLessThan(33.2)
  })

  it('meets nodes bit-exactly so retraces overlap', () => {
    const g = graphOf(draw(160, 160, 3, [[80, 80, 80, 20], [80, 80, 30, 130], [80, 80, 133, 127]]), 160, 160)
    for (const e of g.edges) {
      expect([e.points[0], e.points[1]]).toEqual([g.nodesX[e.u], g.nodesY[e.u]])
      expect([e.points[2 * e.n - 2], e.points[2 * e.n - 1]]).toEqual([g.nodesX[e.v], g.nodesY[e.v]])
    }
    expect(buildGraphTour(g).connectorLength).toBe(0)
  })
})

describe('smoothStroke', () => {
  const noise = (i: number): number => {
    const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453
    return 2 * (s - Math.floor(s)) - 1
  }

  it('removes jitter without shrinking a circle', () => {
    const d: number[] = []
    for (let i = 0; i < 126; i++) {
      const r = 20 + 0.4 * noise(i)
      d.push(50 + r * Math.cos(i / 20.05), 50 + r * Math.sin(i / 20.05))
    }
    d.push(d[0], d[1])
    const out = smoothStroke(d, true)
    const radii = Array.from({ length: out.length / 2 }, (_, i) => Math.hypot(out[2 * i] - 50, out[2 * i + 1] - 50))
    expect(Math.abs(radii.reduce((a, b) => a + b) / radii.length - 20)).toBeLessThan(0.1)
    expect(Math.max(...radii) - Math.min(...radii)).toBeLessThan(0.6)
    expect(out.slice(0, 2)).toEqual(out.slice(-2))
  })

  it('ignores junction residue flagged soft and bridges gaps', () => {
    const d: number[] = []
    const soft: boolean[] = []
    for (let x = 0; x <= 60; x++) {
      if (x > 27 && x < 33) continue
      const near = x > 25 && x < 35
      d.push(x, near ? 1 : 0)
      soft.push(near)
    }
    const worst = (p: number[]): number => Math.max(...p.filter((_, i) => i % 2 === 1).map(Math.abs))
    expect(worst(smoothStroke(d, false, 2, soft))).toBeLessThan(0.7 * worst(smoothStroke(d, false, 2)))
  })
})

describe('findCorners', () => {
  it('does not mistake a tight curve for a corner', () => {
    const arc: number[] = []
    for (let i = 0; i <= 14; i++) arc.push(6 * Math.cos(i / 6), 6 * Math.sin(i / 6))
    const lead = Array.from({ length: 15 }, (_, i) => [6, i - 15]).flat()
    expect(findCorners(new Float32Array([...lead, ...arc]), false, 3, 50)).toEqual([])
  })
})

describe('bridging', () => {
  it('continues a broken line instead of hopping to a closer neighbour', () => {
    // A line broken by a 12px gap, with a parallel stroke only 6px away.
    const img = draw(260, 100, 2, [
      [20, 50, 120, 50],
      [132, 50, 240, 50],
      [20, 44, 240, 44],
    ])
    const tour = buildGraphTour(graphOf(img, 260, 100))
    let inGap = 0
    for (let i = 0; i < tour.n; i++) {
      const x = tour.points[2 * i]
      if (x > 122 && x < 130 && Math.abs(tour.points[2 * i + 1] - 50) < 0.5) inGap++
    }
    expect(inGap).toBeGreaterThan(3)
  })

  it('is deterministic end to end', () => {
    const img = draw(200, 160, 3, [[20, 20, 180, 140], [20, 140, 180, 20]], [[100, 80, 40]])
    const run = (): Float32Array => traceGrayscale(img, 200, 160, { ...DEFAULT_TRACE_OPTIONS, sampleCount: 4096 }).path.xy
    expect(run()).toEqual(run())
  })
})
