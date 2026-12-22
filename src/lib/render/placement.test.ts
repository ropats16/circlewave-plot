import { describe, expect, it } from 'vitest'
import { analyze, epicycles, reconstruct } from '../fourier/index'
import type { PointPath } from '../types'
import { evaluateChains, sampleClosedPath } from './epicycles'
import { computeLayout, scaleDrawing } from './layout'
import type { RenderLayout } from './layout'
import { chainExtent, placeChains } from './placement'

const ARMS = 64
const ROUNDS = [1, 3, 8, 20, 50, 128, 320, 1024]
const N = 8192

/** Closed polyline through `pts`, out and back, resampled evenly and normalized. */
function drawing(pts: [number, number][]): { path: PointPath; aspect: number } {
  const loop = [...pts, ...pts.slice(1, -1).reverse()]
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const size = Math.max(x1 - x0, y1 - y0)
  const cum = [0]
  loop.forEach((p, i) => {
    const q = loop[(i + 1) % loop.length]
    cum.push(cum[i] + Math.hypot(q[0] - p[0], q[1] - p[1]))
  })
  const xy = new Float32Array(2 * N)
  let s = 0
  for (let i = 0; i < N; i++) {
    const at = (i / N) * cum[loop.length]
    while (cum[s + 1] < at) s++
    const t = (at - cum[s]) / (cum[s + 1] - cum[s] || 1)
    const [p, q] = [loop[s], loop[(s + 1) % loop.length]]
    xy[2 * i] = (p[0] + t * (q[0] - p[0]) - (x0 + x1) / 2) / size
    xy[2 * i + 1] = (p[1] + t * (q[1] - p[1]) - (y0 + y1) / 2) / size
  }
  return { path: { xy, n: N }, aspect: (x1 - x0) / (y1 - y0) }
}

const DRAWINGS = {
  'wide (hills)': drawing([[0, 5], [2, 1], [4, 4], [7, 0], [10, 5], [0, 5]]),
  'tall (cross)': drawing([[4, 10], [4, 3], [1, 3], [1, 2], [4, 2], [4, 0], [5, 0], [5, 2], [8, 2], [8, 3], [5, 3], [5, 10]]),
  'very tall (pole)': drawing([[0, 0], [1, 1], [0, 5], [1, 9], [0, 10]]),
  'square (diamond)': drawing([[5, 0], [10, 5], [5, 10], [0, 5], [5, 0], [5, 10]]),
}
const CANVASES: [string, number, number][] = [
  ['9:16', 1080, 1920],
  ['1:1', 1080, 1080],
  ['16:9', 1920, 1080],
]

function setup(d: { path: PointPath; aspect: number }, w: number, h: number) {
  const spec = analyze(d.path)
  const [dcX, dcY] = [spec.ax[0], spec.ay[0]]
  const paths = ROUNDS.filter((k) => k > ARMS).map((k) => reconstruct(spec, k, N))
  const ex = chainExtent(epicycles(spec, 'x', ARMS, ARMS), 'x', dcX, paths)
  const ey = chainExtent(epicycles(spec, 'y', ARMS, ARMS), 'y', dcY, paths)
  const base = computeLayout(w, h, d.aspect, dcX, dcY)
  const chains = placeChains(base, d.aspect, paths[paths.length - 1], ex, ey)
  const layout: RenderLayout = {
    ...scaleDrawing(base, chains.drawing),
    xChainOrigin: chains.x.origin,
    yChainOrigin: chains.y.origin,
  }
  return { spec, chains, layout, base }
}

describe('placeChains', () => {
  for (const [name, d] of Object.entries(DRAWINGS)) {
    for (const [canvas, w, h] of CANVASES) {
      it(`${name} on ${canvas}: chains stay clear for every t and round`, () => {
        const { spec, chains, layout, base } = setup(d, w, h)
        const u = layout.unit
        expect(chains.drawing).toBeGreaterThanOrEqual(0.92)
        expect(layout.drawRect.width).toBeGreaterThanOrEqual(base.drawRect.width * 0.919)

        const boxes = [0, 1].map(() => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }))
        for (const k of ROUNDS) {
          const xa = epicycles(spec, 'x', k, ARMS)
          const ya = epicycles(spec, 'y', k, ARMS)
          const path = reconstruct(spec, k, N)
          // Off the grid used by chainExtent, on purpose.
          for (let s = 0; s < 1500; s++) {
            const t = (s + 0.37) / 1500
            const pen = sampleClosedPath(path, t)
            const e = evaluateChains(layout, xa, ya, k, t, pen, { x: chains.x.scale, y: chains.y.scale })
            ;[e.xChain, e.yChain].forEach((c, i) => {
              const b = boxes[i]
              const grow = (x: number, y: number, r: number): void => {
                b.x0 = Math.min(b.x0, x - r)
                b.y0 = Math.min(b.y0, y - r)
                b.x1 = Math.max(b.x1, x + r)
                b.y1 = Math.max(b.y1, y + r)
              }
              for (const q of c.circles) grow(q.cx, q.cy, q.r)
              grow(c.tip.x, c.tip.y, 0)
              if (c.residual) grow(c.residual.from.x, c.residual.from.y, c.residual.length)
            })
            if (chains.x.aligned && Math.abs(e.xChain.tip.x - e.pen.x) > 0.5) expect.fail('x tip not above pen')
            if (chains.y.aligned && Math.abs(e.yChain.tip.y - e.pen.y) > 0.5) expect.fail('y tip not beside pen')
          }
        }

        for (const b of boxes) {
          expect(b.x0).toBeGreaterThan(0.01 * u)
          expect(b.y0).toBeGreaterThan(0.01 * u)
          expect(b.x1).toBeLessThan(w - 0.01 * u)
          // HUD, round counter and watermark strip.
          expect(b.y1).toBeLessThan(h - 0.148 * u)
          // Equations.
          expect(b.x0 > layout.padX + 0.52 * u || b.y0 > layout.padTop + 0.085 * u).toBe(true)
          // Big enough to read.
          expect(Math.max(b.x1 - b.x0, b.y1 - b.y0)).toBeGreaterThan(0.12 * u)
          // Off the finished drawing.
          let hits = 0
          for (let i = 0; i < d.path.n; i++) {
            const x = layout.center.x + d.path.xy[2 * i] * layout.scale
            const y = layout.center.y + d.path.xy[2 * i + 1] * layout.scale
            if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1) hits++
          }
          expect(hits).toBe(0)
        }
        const [a, b] = boxes
        expect(a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0).toBe(true)
      })
    }
  }

  it('aligns a chain with the pen when there is room for it at drawing scale', () => {
    const { chains, layout } = setup(DRAWINGS['tall (cross)'], 1920, 1080)
    expect(chains.y.aligned).toBe(true)
    expect(chains.y.scale).toBeCloseTo(layout.scale, 6)
    expect(chains.y.origin.y).toBeCloseTo(layout.center.y + layout.dcY * layout.scale, 6)
  })

  it('places x above and y left of a wide drawing', () => {
    const { chains, layout } = setup(DRAWINGS['wide (hills)'], 1080, 1920)
    expect(chains.x.origin.y).toBeLessThan(layout.drawRect.y)
    expect(chains.y.origin.x).toBeLessThan(layout.center.x)
  })

  it('agrees between a rounded preview canvas and the export', () => {
    for (const d of Object.values(DRAWINGS)) {
      for (const [w, h, pw, ph] of [[1080, 1920, 411, 731], [1920, 1080, 1113, 626], [1080, 1080, 537, 537]]) {
        const a = setup(d, w, h).chains
        const b = setup(d, pw, ph).chains
        const k = pw / w
        for (const axis of ['x', 'y'] as const) {
          expect(b[axis].aligned).toBe(a[axis].aligned)
          expect(Math.abs(b[axis].scale - a[axis].scale * k)).toBeLessThan(0.01 * a[axis].scale)
          expect(Math.hypot(b[axis].origin.x - a[axis].origin.x * k, b[axis].origin.y - a[axis].origin.y * k)).toBeLessThan(2)
        }
      }
    }
  })
})
