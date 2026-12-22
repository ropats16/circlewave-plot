import { describe, expect, it } from 'vitest'
import { buildGraphTour, buildSkeletonGraph } from './graph'
import { zhangSuenThin } from './skeleton'
import { buildInkCoverage, findCorners, refineCenterline, smoothChain } from './smooth'
import { thresholdLineArt } from './threshold'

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

function distToLine(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax
  const vy = by - ay
  return Math.abs((px - ax) * vy - (py - ay) * vx) / Math.hypot(vx, vy)
}

/** Anti-aliased straight stroke (dark on white) via 8x8 supersampling. */
function aaStroke(
  w: number,
  h: number,
  line: (x: number) => number,
  x0: number,
  x1: number,
  halfWidth: number,
): Uint8Array {
  const img = new Uint8Array(w * h).fill(255)
  const ss = 8
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let hit = 0
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss
          const py = y + (sy + 0.5) / ss
          if (px >= x0 && px <= x1 && Math.abs(py - line(px)) <= halfWidth) hit++
        }
      }
      img[y * w + x] = Math.round(255 * (1 - hit / (ss * ss)))
    }
  }
  return img
}

describe('smoothChain', () => {
  it('keeps open-chain endpoints exactly and straightens a pixel staircase', () => {
    const raw = new Float32Array(digitalLine(0, 0, 60, 17))
    const n = raw.length >> 1
    const out = smoothChain(raw, { sigma: 1.5 })
    expect(out[0]).toBe(raw[0])
    expect(out[1]).toBe(raw[1])
    expect(out[2 * (n - 1)]).toBe(raw[2 * (n - 1)])
    expect(out[2 * (n - 1) + 1]).toBe(raw[2 * (n - 1) + 1])

    const [ax, ay, bx, by] = [raw[0], raw[1], raw[2 * (n - 1)], raw[2 * (n - 1) + 1]]
    let rawErr = 0
    let outErr = 0
    for (let i = 0; i < n; i++) {
      rawErr += distToLine(raw[2 * i], raw[2 * i + 1], ax, ay, bx, by)
      outErr += distToLine(out[2 * i], out[2 * i + 1], ax, ay, bx, by)
    }
    expect(outErr).toBeLessThan(rawErr * 0.5)
  })

  it('preserves sharp corners (fixed corner vertex, legs stay on their lines)', () => {
    // L shape: right 30px, then down 30px
    const pts = [...digitalLine(0, 0, 30, 0), ...digitalLine(30, 0, 30, 30).slice(2)]
    const raw = new Float32Array(pts)
    const n = raw.length >> 1
    const cornerIdx = 30
    expect(findCorners(raw, false, 3, 50)).toEqual([cornerIdx])

    const out = smoothChain(raw, { sigma: 1.5, cornerAngle: 50 })
    expect(out[2 * cornerIdx]).toBe(raw[2 * cornerIdx])
    expect(out[2 * cornerIdx + 1]).toBe(raw[2 * cornerIdx + 1])
    // Every point stays on its own leg: no rounding of the corner.
    for (let i = 0; i < n; i++) {
      if (i <= cornerIdx) expect(Math.abs(out[2 * i + 1] - 0.5)).toBeLessThan(1e-5)
      else expect(Math.abs(out[2 * i] - 30.5)).toBeLessThan(1e-5)
    }
  })

  it('smooths gentle curves without flagging staircase steps as corners', () => {
    // Digital circle (pixel-center ring), radius 20, as a closed chain
    const r = 20
    const ring: number[] = []
    const seen = new Set<string>()
    for (let i = 0; i < 720; i++) {
      const a = (i / 720) * Math.PI * 2
      const x = Math.round(50 + r * Math.cos(a)) + 0.5
      const y = Math.round(50 + r * Math.sin(a)) + 0.5
      const key = `${x},${y}`
      if (seen.has(key)) continue
      seen.add(key)
      ring.push(x, y)
    }
    ring.push(ring[0], ring[1])
    const raw = new Float32Array(ring)
    expect(findCorners(raw, true, 3, 50)).toEqual([])

    const out = smoothChain(raw, { sigma: 1.5, closed: true })
    const n = out.length >> 1
    expect(out[0]).toBe(out[2 * (n - 1)])
    expect(out[1]).toBe(out[2 * (n - 1) + 1])

    const radialErr = (p: Float32Array): number => {
      const rs: number[] = []
      for (let i = 0; i < n - 1; i++) rs.push(Math.hypot(p[2 * i] - 50.5, p[2 * i + 1] - 50.5))
      const mean = rs.reduce((s, v) => s + v, 0) / rs.length
      return Math.sqrt(rs.reduce((s, v) => s + (v - mean) ** 2, 0) / rs.length)
    }
    expect(radialErr(out)).toBeLessThan(radialErr(raw) * 0.5)
  })
})

describe('refineCenterline', () => {
  it('moves skeleton points onto the sub-pixel stroke center of anti-aliased ink', () => {
    const w = 140
    const h = 60
    const line = (x: number): number => 25.3 + 0.12 * (x - 10)
    const img = aaStroke(w, h, line, 10, 130, 1.7)

    const { mask, cutoff, normalized } = thresholdLineArt(img, w, h, 0.5, false)
    const ink = buildInkCoverage(normalized, w, h, cutoff)
    const skel = zhangSuenThin(mask, w, h)

    const err = (useInk: boolean): number => {
      const g = buildSkeletonGraph(skel, w, h, {
        minLength: 10,
        ink: useInk ? ink : undefined,
        smoothSigma: 0,
        simplifyEpsilon: 0,
        fitTolerance: 0,
      })
      let sum = 0
      let count = 0
      for (const e of g.edges) {
        for (let i = 0; i < e.n; i++) {
          const x = e.points[2 * i]
          if (x < 25 || x > 115) continue
          sum += Math.abs(e.points[2 * i + 1] - line(x))
          count++
        }
      }
      expect(count).toBeGreaterThan(50)
      return sum / count
    }

    const rawErr = err(false)
    const refinedErr = err(true)
    expect(refinedErr).toBeLessThan(0.06)
    expect(refinedErr).toBeLessThan(rawErr * 0.3)
  })

  it('never moves open-chain endpoints and skips solid regions', () => {
    const w = 40
    const h = 40
    const cov = new Float32Array(w * h).fill(1) // everything is ink: no exit
    const raw = new Float32Array(digitalLine(5, 5, 30, 12))
    const out = refineCenterline(raw, { cov, width: w, height: h })
    expect(Array.from(out)).toEqual(Array.from(raw))
  })
})

describe('graph polish keeps topology and exact retraces', () => {
  function drawThick(
    img: Uint8Array,
    w: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    r: number,
  ): void {
    const len = Math.hypot(x1 - x0, y1 - y0)
    for (let s = 0; s <= len * 2; s++) {
      const t = s / (len * 2)
      const cx = x0 + t * (x1 - x0)
      const cy = y0 + t * (y1 - y0)
      for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
        for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
          if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) img[y * w + x] = 0
        }
      }
    }
  }

  it('edges meet exactly at shared nodes and retraced arms are identical on both passes', () => {
    const w = 160
    const h = 160
    const img = new Uint8Array(w * h).fill(255)
    drawThick(img, w, 80, 80, 80, 20, 1.5)
    drawThick(img, w, 80, 80, 30, 130, 1.5)
    drawThick(img, w, 80, 80, 133, 127, 1.5)

    const { mask, cutoff, normalized } = thresholdLineArt(img, w, h, 0.5, false)
    const ink = buildInkCoverage(normalized, w, h, cutoff)
    const graph = buildSkeletonGraph(zhangSuenThin(mask, w, h), w, h, { minLength: 10, ink })
    expect(graph.componentCount).toBe(1)

    for (const e of graph.edges) {
      expect(e.points[0]).toBe(graph.nodesX[e.u])
      expect(e.points[1]).toBe(graph.nodesY[e.u])
      expect(e.points[2 * (e.n - 1)]).toBe(graph.nodesX[e.v])
      expect(e.points[2 * (e.n - 1) + 1]).toBe(graph.nodesY[e.v])
    }

    // A Y walk retraces every arm (3 dead ends). Each vertex is visited out and
    // back at bit-identical coordinates, except the 3 tips (turnaround points).
    const tour = buildGraphTour(graph)
    expect(tour.connectorLength).toBe(0)
    const counts = new Map<string, number>()
    for (let i = 0; i < tour.n; i++) {
      const key = `${tour.points[2 * i]},${tour.points[2 * i + 1]}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    let singles = 0
    for (const c of counts.values()) if (c === 1) singles++
    expect(singles).toBeLessThanOrEqual(3)
  })

  it('contracts tiny junction ladders into one node without dropping components', () => {
    // Skeleton: horizontal line with two vertical branches 1px apart sharing a
    // 1px rung -> two junctions joined by a 1px edge.
    const w = 60
    const h = 40
    const skel = new Uint8Array(w * h)
    for (let x = 5; x < 55; x++) skel[20 * w + x] = 1
    for (let y = 5; y < 20; y++) skel[y * w + 29] = 1
    for (let y = 21; y < 35; y++) skel[y * w + 30] = 1

    const merged = buildSkeletonGraph(skel, w, h, { minLength: 4, smoothSigma: 0, fitTolerance: 0 })
    const unmerged = buildSkeletonGraph(skel, w, h, {
      minLength: 4,
      smoothSigma: 0,
      fitTolerance: 0,
      junctionMergeLength: 0,
    })
    expect(unmerged.componentCount).toBe(1)
    expect(merged.componentCount).toBe(1)

    const junctions = (g: typeof merged): number => {
      const deg = new Map<number, number>()
      for (const e of g.edges) {
        deg.set(e.u, (deg.get(e.u) ?? 0) + 1)
        deg.set(e.v, (deg.get(e.v) ?? 0) + 1)
      }
      let c = 0
      for (const d of deg.values()) if (d >= 3) c++
      return c
    }
    expect(junctions(unmerged)).toBe(2)
    expect(junctions(merged)).toBe(1)
    expect(merged.edges.length).toBe(4)
    const tour = buildGraphTour(merged)
    expect(tour.connectorLength).toBe(0)
  })
})
