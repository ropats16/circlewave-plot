import { describe, expect, it } from 'vitest'
import { DEFAULT_TRACE_OPTIONS, type PointPath, type TraceOptions } from '../types'
import { cannyEdges } from './canny'
import { buildGraphTour, buildSkeletonGraph } from './graph'
import { trace } from './index'
import { TraceError, traceGrayscale } from './pipeline'
import { extractPolylines, type Polyline } from './polylines'
import { resolveMode, rgbaToGrayscale, shouldAutoInvert } from './preprocess'
import { computeContentBox, normalizePath, resampleClosedTour } from './resample'
import { hollowSolidInteriors, zhangSuenThin } from './skeleton'
import { removeSpecks, thresholdLineArt } from './threshold'
import { buildClosedTour } from './tour'

// ---------- Synthetic bitmap helpers ----------

function createCanvas(w: number, h: number, bg = 255): Uint8Array {
  const buf = new Uint8Array(w * h)
  buf.fill(bg)
  return buf
}

function drawFilledRect(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  val = 0,
): void {
  const ix0 = Math.max(0, Math.floor(x0))
  const iy0 = Math.max(0, Math.floor(y0))
  const ix1 = Math.min(w - 1, Math.floor(x1))
  const iy1 = Math.min(h - 1, Math.floor(y1))
  for (let y = iy0; y <= iy1; y++) {
    const row = y * w
    for (let x = ix0; x <= ix1; x++) {
      buf[row + x] = val
    }
  }
}

function drawCircleStroke(
  buf: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
  thickness: number,
  val = 0,
): void {
  const half = thickness * 0.5
  const rMin = Math.max(0, r - half)
  const rMax = r + half
  const y0 = Math.max(0, Math.floor(cy - rMax - 1))
  const y1 = Math.min(h - 1, Math.ceil(cy + rMax + 1))
  const x0 = Math.max(0, Math.floor(cx - rMax - 1))
  const x1 = Math.min(w - 1, Math.ceil(cx + rMax + 1))
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy)
      if (d >= rMin && d <= rMax) {
        buf[y * w + x] = val
      }
    }
  }
}

function drawThickSegment(
  buf: Uint8Array,
  w: number,
  h: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  thickness: number,
  val = 0,
): void {
  const half = thickness * 0.5
  const vx = bx - ax
  const vy = by - ay
  const lenSq = Math.max(1e-6, vx * vx + vy * vy)
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - half - 1))
  const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + half + 1))
  const y0 = Math.max(0, Math.floor(Math.min(ay, by) - half - 1))
  const y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + half + 1))

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let t = ((x - ax) * vx + (y - ay) * vy) / lenSq
      if (t < 0) t = 0
      else if (t > 1) t = 1
      const px = ax + t * vx
      const py = ay + t * vy
      if (Math.hypot(x - px, y - py) <= half) {
        buf[y * w + x] = val
      }
    }
  }
}

function assertPathContract(path: PointPath, expectedN: number): void {
  expect(path.n).toBe(expectedN)
  expect(path.xy.length).toBe(expectedN * 2)

  let maxAbs = 0
  let nonFinite = 0
  const steps = new Float64Array(path.n)
  for (let i = 0; i < path.n; i++) {
    const x = path.xy[2 * i]
    const y = path.xy[2 * i + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) nonFinite++
    const ax = Math.abs(x)
    const ay = Math.abs(y)
    if (ax > maxAbs) maxAbs = ax
    if (ay > maxAbs) maxAbs = ay

    const j = i + 1 === path.n ? 0 : i + 1
    const step = Math.hypot(path.xy[2 * j] - x, path.xy[2 * j + 1] - y)
    if (!Number.isFinite(step)) nonFinite++
    steps[i] = step
  }

  expect(nonFinite).toBe(0)
  expect(maxAbs).toBeLessThanOrEqual(0.5 + 1e-6)

  steps.sort()
  const median = steps[Math.floor(steps.length / 2)]
  const maxStep = steps[steps.length - 1]
  expect(median).toBeGreaterThan(0)
  expect(maxStep).toBeLessThanOrEqual(median * 3)
}

function opts(overrides: Partial<TraceOptions> = {}): TraceOptions {
  return {
    ...DEFAULT_TRACE_OPTIONS,
    sampleCount: 1024,
    ...overrides,
  }
}

// ---------- Tests ----------

describe('trace preprocess & mode detection', () => {
  it('composites transparency onto white and converts to Rec.709 luminance', () => {
    // 3 pixels: transparent black -> white (255), opaque black -> 0, 50% black -> ~128
    const rgba = new Uint8ClampedArray([
      0, 0, 0, 0,
      0, 0, 0, 255,
      0, 0, 0, 128,
    ])
    const gray = rgbaToGrayscale(rgba, 3, 1)
    expect(gray[0]).toBe(255)
    expect(gray[1]).toBe(0)
    expect(gray[2]).toBeGreaterThanOrEqual(126)
    expect(gray[2]).toBeLessThanOrEqual(129)
  })

  it('auto-detects lineart vs photo via histogram', () => {
    const lineart = createCanvas(128, 128, 255)
    drawCircleStroke(lineart, 128, 128, 64, 64, 36, 3, 0)
    expect(resolveMode('auto', lineart, false)).toBe('lineart')

    // Inverted dark-bg lineart
    const inverted = createCanvas(128, 128, 0)
    drawCircleStroke(inverted, 128, 128, 64, 64, 36, 3, 255)
    expect(resolveMode('auto', inverted, true)).toBe('lineart')

    // Smooth midtone gradient photo
    const photo = new Uint8Array(128 * 128)
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        photo[y * 128 + x] = Math.round(60 + ((x + y) / 254) * 130)
      }
    }
    expect(resolveMode('auto', photo, false)).toBe('photo')
  })
})

describe('trace synthetic bitmaps (acceptance)', () => {
  it('filled square -> single closed loop in both lineart and photo modes', () => {
    const w = 128
    const h = 128
    const img = createCanvas(w, h, 255)
    drawFilledRect(img, w, h, 30, 30, 95, 95, 0)

    const resLineart = traceGrayscale(img, w, h, opts({ mode: 'auto', sampleCount: 2048 }))
    expect(resLineart.mode).toBe('lineart')
    expect(resLineart.contourCount).toBe(1)
    expect(resLineart.connectorLengthRatio).toBe(0)
    expect(resLineart.aspect).toBeCloseTo(1, 1)
    assertPathContract(resLineart.path, 2048)

    // Verify points trace the square perimeter (none collapse to the center)
    let minRadius = Infinity
    for (let i = 0; i < resLineart.path.n; i++) {
      const r = Math.hypot(resLineart.path.xy[2 * i], resLineart.path.xy[2 * i + 1])
      if (r < minRadius) minRadius = r
    }
    expect(minRadius).toBeGreaterThan(0.35)

    // Also verify photo (Canny) mode on the same filled square
    const resPhoto = traceGrayscale(img, w, h, opts({ mode: 'photo', sampleCount: 2048 }))
    expect(resPhoto.mode).toBe('photo')
    expect(resPhoto.contourCount).toBe(1)
    expect(resPhoto.connectorLengthRatio).toBe(0)
    assertPathContract(resPhoto.path, 2048)
  })

  it('two disjoint circles -> 2 contours, single closed tour with short connectors', () => {
    const w = 220
    const h = 120
    const img = createCanvas(w, h, 255)
    drawCircleStroke(img, w, h, 55, 60, 28, 3, 0)
    drawCircleStroke(img, w, h, 165, 60, 28, 3, 0)

    const res = traceGrayscale(img, w, h, opts({ mode: 'lineart', sampleCount: 4096 }))
    expect(res.contourCount).toBe(2)
    // Two circles perimeter = 2 * 2*pi*28 ~= 352px; optimal gap between closest edges = 2 * (165-28 - (55+28)) = 108px
    // Optimal connectorLengthRatio ~= 108 / (352 + 108) ~= 0.235 (far below naive opposite-side jump!)
    expect(res.connectorLengthRatio).toBeGreaterThan(0.15)
    expect(res.connectorLengthRatio).toBeLessThan(0.32)
    expect(res.aspect).toBeGreaterThan(2.2)
    expect(res.aspect).toBeLessThan(3.2)
    assertPathContract(res.path, 4096)
  })

  it('thick line -> 1px skeleton without double outlines', () => {
    const w = 160
    const h = 80
    const img = createCanvas(w, h, 255)
    // 10px-thick horizontal bar
    drawFilledRect(img, w, h, 20, 35, 139, 44, 0)

    const { mask } = thresholdLineArt(img, w, h, 0.5, false)
    const hollowed = hollowSolidInteriors(mask, w, h)
    const skel = zhangSuenThin(hollowed, w, h)

    // Along the middle columns x=35..125, every column must have exactly 1 skeleton pixel
    for (let x = 35; x <= 125; x++) {
      let colCount = 0
      for (let y = 0; y < h; y++) {
        if (skel[y * w + x] !== 0) colCount++
      }
      expect(colCount).toBe(1)
    }

    const res = traceGrayscale(img, w, h, opts({ mode: 'lineart', sampleCount: 1024 }))
    expect(res.contourCount).toBe(1)
    assertPathContract(res.path, 1024)
  })

  it('thick diagonal stroke -> single 1px polyline without double outlines', () => {
    const w = 160
    const h = 160
    const img = createCanvas(w, h, 255)
    drawThickSegment(img, w, h, 24, 24, 136, 136, 9, 0)

    const res = traceGrayscale(img, w, h, opts({ mode: 'lineart', sampleCount: 1024 }))
    expect(res.contourCount).toBe(1)
    assertPathContract(res.path, 1024)
  })

  it('blank / uniform images -> reject with empty warning', () => {
    for (const fill of [255, 0, 128]) {
      const blank = createCanvas(96, 96, fill)
      let caught: unknown
      try {
        traceGrayscale(blank, 96, 96, opts())
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(TraceError)
      const te = caught as TraceError
      expect(te.warnings).toContain('empty')
      expect(te.warnings).toContain('low-contrast')
    }
  })

  it('pure salt-and-pepper noise -> pruned to empty; noise around shape -> pruned cleanly', () => {
    const w = 128
    const h = 128
    const noisy = createCanvas(w, h, 255)
    // Deterministic isolated 1px and 2x2 specks
    for (let y = 4; y < h - 4; y += 12) {
      for (let x = 4; x < w - 4; x += 12) {
        noisy[y * w + x] = 0
        if ((x + y) % 24 === 0) {
          noisy[y * w + x + 1] = 0
        }
      }
    }

    expect(() => traceGrayscale(noisy, w, h, opts({ mode: 'lineart', minLength: 12 }))).toThrowError(
      TraceError,
    )
    try {
      traceGrayscale(noisy, w, h, opts({ mode: 'lineart', minLength: 12 }))
    } catch (err) {
      expect((err as TraceError).warnings).toContain('empty')
    }

    // Now add a real circle on top of the specks: specks get pruned, circle remains
    drawCircleStroke(noisy, w, h, 64, 64, 34, 3, 0)
    const res = traceGrayscale(noisy, w, h, opts({ mode: 'lineart', minLength: 12, sampleCount: 1024 }))
    expect(res.contourCount).toBe(1)
    assertPathContract(res.path, 1024)
  })

  it('respects invert and threshold direction (higher keeps fewer edges/pixels)', () => {
    const w = 128
    const h = 128
    const img = createCanvas(w, h, 255)
    // Dark circle + light gray circle
    drawCircleStroke(img, w, h, 40, 64, 20, 3, 20)
    drawCircleStroke(img, w, h, 90, 64, 20, 3, 175)

    const lowThresh = thresholdLineArt(img, w, h, 0.2, false)
    const highThresh = thresholdLineArt(img, w, h, 0.85, false)
    let lowCount = 0
    let highCount = 0
    for (let i = 0; i < img.length; i++) {
      lowCount += lowThresh.mask[i]
      highCount += highThresh.mask[i]
    }
    expect(lowCount).toBeGreaterThan(highCount)

    // Same direction for Canny edges in photo mode
    const cannyLow = cannyEdges(img, w, h, 0.2)
    const cannyHigh = cannyEdges(img, w, h, 0.85)
    let cLow = 0
    let cHigh = 0
    for (let i = 0; i < img.length; i++) {
      cLow += cannyLow[i]
      cHigh += cannyHigh[i]
    }
    expect(cLow).toBeGreaterThan(cHigh)

    // Invert: white circle on black background
    const darkBg = createCanvas(w, h, 0)
    drawCircleStroke(darkBg, w, h, 64, 64, 32, 3, 255)
    const invRes = traceGrayscale(darkBg, w, h, opts({ mode: 'lineart', invert: true, sampleCount: 1024 }))
    expect(invRes.contourCount).toBe(1)
    assertPathContract(invRes.path, 1024)
  })

  it('auto-inverts light-on-dark line art without inverting dark silhouettes on white', () => {
    const w = 160
    const h = 160
    const darkBg = createCanvas(w, h, 0)
    drawCircleStroke(darkBg, w, h, 80, 80, 44, 3, 220)

    expect(shouldAutoInvert(darkBg, w, h)).toBe(true)
    const autoRes = traceGrayscale(darkBg, w, h, opts({ mode: 'auto', invert: false, sampleCount: 1024 }))
    expect(autoRes.autoInverted).toBe(true)
    expect(autoRes.mode).toBe('lineart')
    expect(autoRes.contourCount).toBe(1)
    expect(autoRes.connectorLengthRatio).toBe(0)
    assertPathContract(autoRes.path, 1024)

    // Explicit invert=true works and reports autoInverted=false
    const explicitRes = traceGrayscale(darkBg, w, h, opts({ mode: 'auto', invert: true, sampleCount: 1024 }))
    expect(explicitRes.autoInverted).toBe(false)
    expect(explicitRes.contourCount).toBe(1)

    // Large black silhouette on white border must NOT auto-invert
    const lightBg = createCanvas(w, h, 255)
    drawFilledRect(lightBg, w, h, 20, 20, 140, 140, 0)
    expect(shouldAutoInvert(lightBg, w, h)).toBe(false)
  })

  it('drops border-frame rectangles and periodic grid specks while preserving interior art', () => {
    const w = 200
    const h = 200
    const img = createCanvas(w, h, 0)
    // 2px border frame rectangle hugging image edges
    drawFilledRect(img, w, h, 1, 1, w - 2, 2, 200)
    drawFilledRect(img, w, h, 1, h - 3, w - 2, h - 2, 200)
    drawFilledRect(img, w, h, 1, 1, 2, h - 2, 200)
    drawFilledRect(img, w, h, w - 3, 1, w - 2, h - 2, 200)
    // Periodic 2x2 grid dots
    for (let y = 16; y < h - 16; y += 24) {
      for (let x = 16; x < w - 16; x += 24) {
        drawFilledRect(img, w, h, x, y, x + 1, y + 1, 160)
      }
    }
    // Real interior artwork
    drawCircleStroke(img, w, h, 100, 100, 40, 3, 220)

    const res = traceGrayscale(img, w, h, opts({ mode: 'auto', sampleCount: 2048 }))
    expect(res.autoInverted).toBe(true)
    expect(res.contourCount).toBe(1)
    expect(res.connectorLengthRatio).toBe(0)
    // Content box must tightly crop to the interior circle (~60..140), NOT the 1..198 border frame
    expect(res.box.minX).toBeGreaterThan(45)
    expect(res.box.maxX).toBeLessThan(155)
    expect(res.box.minY).toBeGreaterThan(45)
    expect(res.box.maxY).toBeLessThan(155)
    assertPathContract(res.path, 2048)
  })

  it('keeps dense parallel thin strokes distinct without hollowing them into blobs', () => {
    const w = 256
    const h = 256
    const img = createCanvas(w, h, 255)
    for (let k = 0; k < 4; k++) {
      const y = 90 + k * 14
      drawThickSegment(img, w, h, 40, y, 216, y, 4, 0)
    }

    const { mask } = thresholdLineArt(img, w, h, 0.5, false)
    const hollowed = hollowSolidInteriors(mask, w, h)
    // Thin strokes should be completely untouched by hollowSolidInteriors
    expect(hollowed).toEqual(mask)

    const res = traceGrayscale(img, w, h, opts({ mode: 'lineart', sampleCount: 2048 }))
    expect(res.contourCount).toBe(4)
    expect(res.connectorLengthRatio).toBeLessThan(0.15)
    assertPathContract(res.path, 2048)
  })
})

describe('graph-walk tour (Y junction, figure-8, two components)', () => {
  it('Y junction -> single closed walk retracing along ink with zero connector jumps', () => {
    const w = 160
    const h = 160
    const img = createCanvas(w, h, 255)
    const cx = 80
    const cy = 80
    const tips: Array<[number, number]> = [
      [80, 24],
      [32, 128],
      [128, 128],
    ]
    for (const [tx, ty] of tips) {
      drawThickSegment(img, w, h, cx, cy, tx, ty, 3, 0)
    }

    const { mask } = thresholdLineArt(img, w, h, 0.5, false)
    const skel = zhangSuenThin(mask, w, h)
    const graph = buildSkeletonGraph(skel, w, h, { minLength: 10 })
    expect(graph.componentCount).toBe(1)

    const tour = buildGraphTour(graph)
    expect(tour.connectorLength).toBe(0)
    expect(tour.connectorLengthRatio).toBe(0)
    expect(tour.n).toBeGreaterThan(6)

    // Verify no consecutive step in the closed walk makes a straight jump across empty space
    let maxStep = 0
    for (let i = 0; i < tour.n; i++) {
      const j = (i + 1) % tour.n
      const dx = tour.points[2 * j] - tour.points[2 * i]
      const dy = tour.points[2 * j + 1] - tour.points[2 * i + 1]
      const step = Math.hypot(dx, dy)
      if (step > maxStep) maxStep = step
      // Midpoint of every walk segment must lie close to one of the 3 ink rays
      const mx = (tour.points[2 * i] + tour.points[2 * j]) * 0.5
      const my = (tour.points[2 * i + 1] + tour.points[2 * j + 1]) * 0.5
      let minRayDist = Infinity
      for (const [tx, ty] of tips) {
        const vx = tx - cx
        const vy = ty - cy
        const t = Math.max(0, Math.min(1, ((mx - cx) * vx + (my - cy) * vy) / (vx * vx + vy * vy)))
        const d = Math.hypot(mx - (cx + t * vx), my - (cy + t * vy))
        if (d < minRayDist) minRayDist = d
      }
      expect(minRayDist).toBeLessThan(4)
    }
    expect(maxStep).toBeGreaterThan(0)

    // Verify all 3 tips are visited by the walk
    for (const [tx, ty] of tips) {
      let best = Infinity
      for (let i = 0; i < tour.n; i++) {
        const d = Math.hypot(tour.points[2 * i] - tx, tour.points[2 * i + 1] - ty)
        if (d < best) best = d
      }
      expect(best).toBeLessThan(5)
    }
  })

  it('figure-8 -> single Eulerian circuit covering both loops without unnecessary retracing', () => {
    const w = 200
    const h = 140
    const img = createCanvas(w, h, 255)
    // Two tangent circles meeting cleanly at (100, 70)
    drawCircleStroke(img, w, h, 70, 70, 30, 3, 0)
    drawCircleStroke(img, w, h, 130, 70, 30, 3, 0)

    const { mask } = thresholdLineArt(img, w, h, 0.5, false)
    const skel = zhangSuenThin(mask, w, h)
    const graph = buildSkeletonGraph(skel, w, h, { minLength: 10 })
    expect(graph.componentCount).toBe(1)

    const totalGraphInk = graph.edges.reduce((acc, e) => acc + e.length, 0)
    const tour = buildGraphTour(graph)
    expect(tour.connectorLength).toBe(0)
    expect(tour.connectorLengthRatio).toBe(0)
    // Eulerian circuit traverses both loops ~once (no 2x full-graph doubling)
    expect(tour.contourLength).toBeLessThan(totalGraphInk * 1.15)
    expect(tour.contourLength).toBeGreaterThan(totalGraphInk * 0.99)

    // Visits both leftmost point of left loop (40, 70) and rightmost point of right loop (160, 70)
    const distToTour = (px: number, py: number): number => {
      let best = Infinity
      for (let i = 0; i < tour.n; i++) {
        const j = (i + 1) % tour.n
        const ax = tour.points[2 * i]
        const ay = tour.points[2 * i + 1]
        const bx = tour.points[2 * j]
        const by = tour.points[2 * j + 1]
        const vx = bx - ax
        const vy = by - ay
        const lenSq = vx * vx + vy * vy
        const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq)) : 0
        const d = Math.hypot(px - (ax + t * vx), py - (ay + t * vy))
        if (d < best) best = d
      }
      return best
    }
    expect(distToTour(40, 70)).toBeLessThan(2)
    expect(distToTour(160, 70)).toBeLessThan(2)
  })

  it('two components -> joined by shortest MST bridge traversed out and back', () => {
    const w = 220
    const h = 120
    const img = createCanvas(w, h, 255)
    // Two vertical strokes separated by a 40px horizontal gap (x=80 and x=120)
    drawThickSegment(img, w, h, 80, 20, 80, 100, 3, 0)
    drawThickSegment(img, w, h, 120, 20, 120, 100, 3, 0)

    const { mask } = thresholdLineArt(img, w, h, 0.5, false)
    const skel = zhangSuenThin(mask, w, h)
    const graph = buildSkeletonGraph(skel, w, h, { minLength: 10 })
    expect(graph.componentCount).toBe(2)

    const tour = buildGraphTour(graph)
    // Bridge length out + back = 2 * 40 = ~80px
    expect(tour.connectorLength).toBeGreaterThan(74)
    expect(tour.connectorLength).toBeLessThan(86)
    // Retracing along both 80px strokes counts as ink (~2 * 2 * 80 = 320px), not connectors
    expect(tour.contourLength).toBeGreaterThan(290)
    expect(tour.connectorLengthRatio).toBeLessThan(0.25)

    // Both components must be visited in one closed tour
    let minX = Infinity
    let maxX = -Infinity
    for (let i = 0; i < tour.n; i++) {
      const x = tour.points[2 * i]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
    }
    expect(minX).toBeLessThan(83)
    expect(maxX).toBeGreaterThan(117)
  })
})

describe('tour optimizer, resample, normalize, and helpers', () => {
  it('optimizes scrambled segments with reversal and bounded 2-opt', () => {
    // 40 short tangent segments placed around a circle of radius 100,
    // deliberately scrambled in order and alternating directions
    const count = 40
    const segs: Polyline[] = []
    for (let k = 0; k < count; k++) {
      // Deterministic permutation coprime to 40
      const i = (k * 17) % count
      const a0 = (i / count) * Math.PI * 2
      const a1 = ((i + 0.7) / count) * Math.PI * 2
      const x0 = 150 + 100 * Math.cos(a0)
      const y0 = 150 + 100 * Math.sin(a0)
      const x1 = 150 + 100 * Math.cos(a1)
      const y1 = 150 + 100 * Math.sin(a1)
      const pts =
        k % 2 === 0
          ? new Float32Array([x0, y0, x1, y1])
          : new Float32Array([x1, y1, x0, y0])
      segs.push({
        points: pts,
        n: 2,
        closed: false,
        length: Math.hypot(x1 - x0, y1 - y0),
      })
    }

    // Naive unoptimized connector cost
    let naiveConn = 0
    for (let i = 0; i < count; i++) {
      const a = segs[i].points
      const b = segs[(i + 1) % count].points
      naiveConn += Math.hypot(b[0] - a[2], b[1] - a[3])
    }

    const tour = buildClosedTour(segs, { timeBudgetMs: 150 })
    expect(tour.connectorLength).toBeLessThan(naiveConn * 0.15)
    expect(tour.connectorLengthRatio).toBeLessThan(0.35)
  })

  it('preserves aspect ratio and exact ghost content box mapping', () => {
    // 2:1 horizontal rectangle
    const rect = new Float32Array([10.5, 20.5, 110.5, 20.5, 110.5, 70.5, 10.5, 70.5])
    const box = computeContentBox(rect, 200, 200)
    expect(box).toEqual({ minX: 10, minY: 20, maxX: 111, maxY: 71 })

    const resampled = resampleClosedTour(rect, 512)
    const { path, aspect } = normalizePath(resampled, box)
    expect(aspect).toBeCloseTo(101 / 51, 5)
    assertPathContract(path, 512)

    let maxAbsX = 0
    let maxAbsY = 0
    for (let i = 0; i < path.n; i++) {
      maxAbsX = Math.max(maxAbsX, Math.abs(path.xy[2 * i]))
      maxAbsY = Math.max(maxAbsY, Math.abs(path.xy[2 * i + 1]))
    }
    expect(maxAbsX).toBeGreaterThan(0.48)
    expect(maxAbsX).toBeLessThanOrEqual(0.5)
    expect(maxAbsY).toBeCloseTo(0.5 / aspect, 2)
  })

  it('removeSpecks and extractPolylines handle edge cases cleanly', () => {
    const mask = new Uint8Array(20 * 20)
    mask[2 * 20 + 2] = 1
    mask[2 * 20 + 3] = 1
    const res = removeSpecks(mask, 20, 20, 4)
    expect(res.removedCount).toBe(1)
    expect(extractPolylines(mask, 20, 20, 5).polylines).toHaveLength(0)
  })
  it('handles unevenly lit sketchbook paper and continuous-tone photo mode', () => {
    const w = 160
    const h = 160
    const paper = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Uneven illumination gradient from 245 (top-left) to 155 (bottom-right)
        paper[y * w + x] = Math.round(245 - ((x + y) / (w + h)) * 90)
      }
    }
    drawCircleStroke(paper, w, h, 80, 80, 44, 4, 45)

    const paperRes = traceGrayscale(paper, w, h, opts({ mode: 'lineart', sampleCount: 1024 }))
    expect(paperRes.contourCount).toBe(1)
    assertPathContract(paperRes.path, 1024)

    // Continuous-tone photo: midtone gradient background with a shaded circle
    const photo = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bg = 90 + (x / w) * 60
        const d = Math.hypot(x - 80, y - 80)
        photo[y * w + x] = d < 40 ? Math.round(200 - d * 1.2) : Math.round(bg)
      }
    }
    const photoRes = traceGrayscale(photo, w, h, opts({ mode: 'auto', sampleCount: 1024 }))
    expect(photoRes.mode).toBe('photo')
    expect(photoRes.contourCount).toBeGreaterThanOrEqual(1)
    assertPathContract(photoRes.path, 1024)
  })
})

describe('performance & Worker wrapper (AbortSignal / progress)', () => {
  it('traces a 768x768 line-art drawing with 262,144 samples in well under 1.5s', () => {
    const w = 768
    const h = 768
    const img = createCanvas(w, h, 255)
    // Complex multi-contour drawing: face-like composition with thick and thin strokes
    drawCircleStroke(img, w, h, 384, 384, 260, 6, 0)
    drawCircleStroke(img, w, h, 290, 320, 38, 5, 0)
    drawCircleStroke(img, w, h, 478, 320, 38, 5, 0)
    drawThickSegment(img, w, h, 384, 340, 384, 440, 5, 0)
    drawThickSegment(img, w, h, 300, 500, 468, 500, 6, 0)
    drawFilledRect(img, w, h, 240, 120, 528, 175, 0)

    const t0 = performance.now()
    const res = traceGrayscale(img, w, h, {
      ...DEFAULT_TRACE_OPTIONS,
      mode: 'auto',
      sampleCount: 262144,
    })
    const elapsedMs = performance.now() - t0

    expect(elapsedMs).toBeLessThan(1500)
    expect(res.mode).toBe('lineart')
    expect(res.contourCount).toBeGreaterThanOrEqual(5)
    assertPathContract(res.path, 262144)
  })

  it('traces a 1600x1600 line-art drawing with 262,144 samples in well under 1.5s', () => {
    expect(DEFAULT_TRACE_OPTIONS.maxSize).toBe(1600)

    const w = 1600
    const h = 1600
    const img = createCanvas(w, h, 255)
    // Complex multi-contour drawing at default desktop 1600px resolution
    drawCircleStroke(img, w, h, 800, 800, 540, 8, 0)
    drawCircleStroke(img, w, h, 600, 660, 80, 6, 0)
    drawCircleStroke(img, w, h, 1000, 660, 80, 6, 0)
    drawThickSegment(img, w, h, 800, 700, 800, 920, 6, 0)
    drawThickSegment(img, w, h, 620, 1040, 980, 1040, 8, 0)
    drawFilledRect(img, w, h, 500, 240, 1100, 360, 0)

    const t0 = performance.now()
    const res = traceGrayscale(img, w, h, {
      ...DEFAULT_TRACE_OPTIONS,
      mode: 'auto',
      sampleCount: 262144,
    })
    const elapsedMs = performance.now() - t0

    expect(elapsedMs).toBeLessThan(1500)
    expect(res.mode).toBe('lineart')
    expect(res.contourCount).toBeGreaterThanOrEqual(5)
    assertPathContract(res.path, 262144)
  })

  it('rejects immediately with AbortError when signal is already aborted', async () => {
    const ac = new AbortController()
    ac.abort()
    const blob = new Blob([new Uint8Array([0])], { type: 'image/png' })
    let caught: unknown
    try {
      await trace(blob, DEFAULT_TRACE_OPTIONS, ac.signal)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(DOMException)
    expect((caught as DOMException).name).toBe('AbortError')
  })

  it('terminates worker and rejects with AbortError on mid-flight abort', async () => {
    const origWorker = globalThis.Worker
    let terminated = false
    let postedId = 0

    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null
      onerror: ((ev: ErrorEvent) => void) | null = null
      onmessageerror: (() => void) | null = null

      postMessage(data: { id: number }): void {
        postedId = data.id
        // Emit one progress message before abort
        this.onmessage?.({
          data: { type: 'progress', id: postedId, p: 0.3, stage: 'edges' },
        } as MessageEvent)
      }

      terminate(): void {
        terminated = true
      }
    }

    globalThis.Worker = MockWorker as unknown as typeof Worker
    const g = globalThis as { OffscreenCanvas?: unknown }
    const origOffscreen = g.OffscreenCanvas
    g.OffscreenCanvas ??= class {}
    try {
      const ac = new AbortController()
      const stages: string[] = []
      const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })

      const promise = trace(blob, DEFAULT_TRACE_OPTIONS, ac.signal, (_p, stage) => {
        stages.push(stage)
        ac.abort()
      })

      let caught: unknown
      try {
        await promise
      } catch (err) {
        caught = err
      }
      expect(stages).toEqual(['edges'])
      expect(terminated).toBe(true)
      expect(caught).toBeInstanceOf(DOMException)
      expect((caught as DOMException).name).toBe('AbortError')
    } finally {
      globalThis.Worker = origWorker
      g.OffscreenCanvas = origOffscreen
    }
  })
})
