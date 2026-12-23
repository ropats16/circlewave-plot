import { afterEach, describe, expect, it, vi } from 'vitest'
import { circlePath, fixturePath } from '../fixtures'
import type { Epicycle, LookId, PointPath, Scene, Spectrum } from '../types'
import { WATERMARK_TEXT } from '../types'
import { equationStrip, restingRect, textStrip } from './layout'
import {
  chooseOutSamples,
  computeLayout,
  createRenderer,
  evaluateChains,
  evaluateFourierExact,
  normToScreen,
  sampleClosedPath,
} from './index'

// ---------- Local naive DFT helper for tests (does not touch src/lib/fourier) ----------

function naiveAnalyze(path: PointPath, maxHarmonics?: number): Spectrum {
  const n = path.n
  const maxK = Math.min(Math.floor(n / 2) - 1, maxHarmonics ?? Math.floor(n / 2) - 1)
  const ax = new Float64Array(maxK + 1)
  const bx = new Float64Array(maxK + 1)
  const ay = new Float64Array(maxK + 1)
  const by = new Float64Array(maxK + 1)

  let sumX0 = 0
  let sumY0 = 0
  for (let i = 0; i < n; i++) {
    sumX0 += path.xy[2 * i]
    sumY0 += path.xy[2 * i + 1]
  }
  ax[0] = sumX0 / n
  ay[0] = sumY0 / n

  const twoPiOverN = (Math.PI * 2) / n
  for (let k = 1; k <= maxK; k++) {
    let reX = 0
    let imX = 0
    let reY = 0
    let imY = 0
    for (let i = 0; i < n; i++) {
      const angle = twoPiOverN * k * i
      const c = Math.cos(angle)
      const s = Math.sin(angle)
      const x = path.xy[2 * i]
      const y = path.xy[2 * i + 1]
      reX += x * c
      imX -= x * s
      reY += y * c
      imY -= y * s
    }
    ax[k] = (2 * reX) / n
    bx[k] = (-2 * imX) / n
    ay[k] = (2 * reY) / n
    by[k] = (-2 * imY) / n
  }

  return { n, maxK, ax, bx, ay, by }
}

function naiveReconstruct(s: Spectrum, k: number, outSamples: number): PointPath {
  const kEff = Math.min(Math.max(0, Math.floor(k)), s.maxK)
  const xy = new Float32Array(outSamples * 2)
  for (let i = 0; i < outSamples; i++) {
    const pt = evaluateFourierExact(s, kEff, i / outSamples)
    xy[2 * i] = pt.x
    xy[2 * i + 1] = pt.y
  }
  return { xy, n: outSamples }
}

function naiveEpicycles(s: Spectrum, axis: 'x' | 'y', k: number, maxArms: number): Epicycle[] {
  const count = Math.min(Math.max(0, Math.floor(k)), s.maxK, Math.max(0, Math.floor(maxArms)))
  const aArr = axis === 'x' ? s.ax : s.ay
  const bArr = axis === 'x' ? s.bx : s.by
  const out: Epicycle[] = []
  for (let h = 1; h <= count; h++) {
    const a = aArr[h]
    const b = bArr[h]
    out.push({
      k: h,
      r: Math.hypot(a, b),
      phase: -Math.atan2(b, a),
    })
  }
  return out
}

const mockReconstruct = vi.fn(naiveReconstruct)
const mockEpicycles = vi.fn(naiveEpicycles)

vi.mock('../fourier/index', () => ({
  analyze: (p: PointPath) => naiveAnalyze(p),
  reconstruct: (s: Spectrum, k: number, outSamples: number) => mockReconstruct(s, k, outSamples),
  epicycles: (s: Spectrum, axis: 'x' | 'y', k: number, maxArms: number) =>
    mockEpicycles(s, axis, k, maxArms),
}))

/** Deterministic PRNG (Mulberry32) so tests are 100% reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Scale that fits a chain whose radii sum to `sum` in `budget` px. */
function chainScaleFor(drawScale: number, budget: number, sum: number): number {
  return Math.min(drawScale, budget / sum)
}

// ---------- Pure layout & projection tests ----------

describe('computeLayout', () => {
  const canvasSizes: readonly { name: string; w: number; h: number }[] = [
    { name: '9:16 1080p', w: 1080, h: 1920 },
    { name: '9:16 720p', w: 720, h: 1280 },
    { name: '1:1 1080', w: 1080, h: 1080 },
    { name: '16:9 1080p', w: 1920, h: 1080 },
    { name: '16:9 720p', w: 1280, h: 720 },
  ]
  const imageAspects = [0.5, 0.75, 1, 1.333, 1.8]

  it('preserves scene.aspect and keeps drawRect & chain origins inside bounds across all aspects', () => {
    for (const { w, h } of canvasSizes) {
      for (const aspect of imageAspects) {
        const layout = computeLayout(w, h, aspect, 0, 0)
        expect(layout.drawRect.width / layout.drawRect.height).toBeCloseTo(aspect, 5)
        expect(layout.drawRect.x).toBeGreaterThan(0)
        expect(layout.drawRect.y).toBeGreaterThan(0)
        expect(layout.drawRect.x + layout.drawRect.width).toBeLessThan(w)
        expect(layout.drawRect.y + layout.drawRect.height).toBeLessThan(h)

        // Fallback spots: x above drawRect and horizontally aligned with center
        expect(layout.xChainOrigin.y).toBeGreaterThan(0)
        expect(layout.xChainOrigin.y).toBeLessThan(layout.drawRect.y)
        expect(layout.xChainOrigin.x).toBeCloseTo(layout.center.x, 6)

        // Y-chain sits left of drawRect and vertically aligned with center
        expect(layout.yChainOrigin.x).toBeGreaterThan(0)
        expect(layout.yChainOrigin.x).toBeLessThan(layout.drawRect.x)
        expect(layout.yChainOrigin.y).toBeCloseTo(layout.center.y, 6)
      }
    }
  })
})

const sumR = (arms: readonly { r: number }[]) => arms.reduce((a, b) => a + b.r, 0)
function expectTipsEncodePen(
  layout: ReturnType<typeof computeLayout>,
  xTip: { x: number; y: number },
  yTip: { x: number; y: number },
  penNorm: { x: number; y: number },
  scales: { x: number; y: number },
) {
  expect(Math.abs(xTip.x - (layout.xChainOrigin.x + (penNorm.x - layout.dcX) * scales.x))).toBeLessThan(1e-6)
  expect(Math.abs(yTip.y - (layout.yChainOrigin.y + (penNorm.y - layout.dcY) * scales.y))).toBeLessThan(1e-6)
}

describe('compact epicycle chain tips encode the exact pen coordinate', () => {
  // Build a realistic spectrum from fixturePath (small n=512 so naive DFT is instant)
  const fixtureSpectrum = naiveAnalyze(fixturePath(512), 120)
  const circleSpectrum = naiveAnalyze(circlePath(256), 64)

  // Also test a spectrum with explicit non-zero DC offset
  const shiftedSpectrum: Spectrum = {
    ...fixtureSpectrum,
    ax: new Float64Array(fixtureSpectrum.ax),
    ay: new Float64Array(fixtureSpectrum.ay),
  }
  shiftedSpectrum.ax[0] = 0.08
  shiftedSpectrum.ay[0] = -0.06

  const canvasSizes: readonly [number, number][] = [
    [1080, 1920],
    [1080, 1080],
    [1920, 1080],
    [720, 1280],
  ]
  const imageAspects = [0.6, 1.0, 1.5]

  it('projects exactly onto pen when all harmonics are drawn (k <= maxArms, no residual)', () => {
    const rand = mulberry32(42)
    const k = 32
    const maxArms = 64

    for (const spectrum of [circleSpectrum, fixtureSpectrum, shiftedSpectrum]) {
      const xArms = naiveEpicycles(spectrum, 'x', k, maxArms)
      const yArms = naiveEpicycles(spectrum, 'y', k, maxArms)

      for (const [w, h] of canvasSizes) {
        for (const aspect of imageAspects) {
          const layout = computeLayout(w, h, aspect, spectrum.ax[0], spectrum.ay[0])
          for (let trial = 0; trial < 15; trial++) {
            const t = rand()
            const penNorm = evaluateFourierExact(spectrum, k, t)
            const scales = { x: chainScaleFor(layout.scale, layout.xChainRadius, sumR(xArms)), y: chainScaleFor(layout.scale, layout.yChainRadius, sumR(yArms)) }
            const { pen, xChain, yChain } = evaluateChains(layout, xArms, yArms, k, t, penNorm, scales)

            expect(xChain.residual).toBeNull()
            expect(yChain.residual).toBeNull()
            expectTipsEncodePen(layout, xChain.tip, yChain.tip, penNorm, scales)
            expect(Math.abs(pen.x - (layout.center.x + penNorm.x * layout.scale))).toBeLessThan(1e-6)
            // Chain fits its slot
            for (const c of xChain.circles) expect(Math.hypot(c.cx - layout.xChainOrigin.x, c.cy - layout.xChainOrigin.y) + c.r).toBeLessThanOrEqual(layout.xChainRadius + 1e-6)
            // Chain origins stay fixed regardless of t
            expect(xChain.origin).toEqual(layout.xChainOrigin)
            expect(yChain.origin).toEqual(layout.yChainOrigin)
          }
        }
      }
    }
  })

  it('projects exactly onto pen with residual arm when k > maxArms across random t and aspects', () => {
    const rand = mulberry32(1337)
    const cases: readonly { k: number; maxArms: number }[] = [
      { k: 120, maxArms: 16 },
      { k: 120, maxArms: 64 },
      { k: 80, maxArms: 8 },
    ]

    for (const spectrum of [fixtureSpectrum, shiftedSpectrum]) {
      for (const { k, maxArms } of cases) {
        const xArms = naiveEpicycles(spectrum, 'x', k, maxArms)
        const yArms = naiveEpicycles(spectrum, 'y', k, maxArms)
        const reconstructed = naiveReconstruct(spectrum, k, 1024)

        for (const [w, h] of canvasSizes) {
          for (const aspect of imageAspects) {
            const layout = computeLayout(w, h, aspect, spectrum.ax[0], spectrum.ay[0])
            for (let trial = 0; trial < 20; trial++) {
              const t = rand()
              // Test with both exact evaluation AND reconstructed path sampling
              const penNorm = trial % 2 === 0 ? evaluateFourierExact(spectrum, k, t) : sampleClosedPath(reconstructed, t)
              const scales = { x: chainScaleFor(layout.scale, layout.xChainRadius, sumR(xArms)), y: chainScaleFor(layout.scale, layout.yChainRadius, sumR(yArms)) }
              const { xChain, yChain } = evaluateChains(layout, xArms, yArms, k, t, penNorm, scales)

              expect(xChain.circles).toHaveLength(maxArms)
              expect(yChain.circles).toHaveLength(maxArms)
              expect(xChain.residual).not.toBeNull()
              expect(yChain.residual).not.toBeNull()

              expectTipsEncodePen(layout, xChain.tip, yChain.tip, penNorm, scales)

              // Verify residual arm starts at last drawn joint and ends at tip
              const lastXJoint = xChain.joints[xChain.joints.length - 1]
              const lastYJoint = yChain.joints[yChain.joints.length - 1]
              expect(xChain.residual!.from).toEqual(lastXJoint)
              expect(xChain.residual!.to).toEqual(xChain.tip)
              expect(yChain.residual!.from).toEqual(lastYJoint)
              expect(yChain.residual!.to).toEqual(yChain.tip)
            }
          }
        }
      }
    }
  })

  it('reconstructed path interpolation stays within 1px of exact Fourier curve', () => {
    const k = 32
    const outSamples = chooseOutSamples(fixtureSpectrum.n, k)
    const reconstructed = naiveReconstruct(fixtureSpectrum, k, outSamples)
    const layout = computeLayout(1080, 1920, 0.75, fixtureSpectrum.ax[0], fixtureSpectrum.ay[0])

    for (let i = 0; i < 25; i++) {
      const t = i / 25 + 0.0037
      const exactScreen = normToScreen(layout, ...Object.values(evaluateFourierExact(fixtureSpectrum, k, t)) as [number, number])
      const sampledScreen = normToScreen(layout, ...Object.values(sampleClosedPath(reconstructed, t)) as [number, number])
      expect(Math.hypot(exactScreen.x - sampledScreen.x, exactScreen.y - sampledScreen.y)).toBeLessThan(1)
    }
  })
})

describe('chooseOutSamples & sampleClosedPath', () => {
  it('picks powers of 2 >= 1024 and >= 4*k clamped to spectrum.n', () => {
    expect(chooseOutSamples(262144, 1)).toBe(1024)
    expect(chooseOutSamples(262144, 128)).toBe(1024)
    expect(chooseOutSamples(262144, 320)).toBe(2048)
    expect(chooseOutSamples(262144, 1024)).toBe(4096)
    expect(chooseOutSamples(262144, 4096)).toBe(16384)
    expect(chooseOutSamples(262144, 16384)).toBe(65536)
    expect(chooseOutSamples(262144, 65536)).toBe(262144)
    expect(chooseOutSamples(512, 100)).toBe(512)
    // A short curve needs fewer: 4 per px covered.
    expect(chooseOutSamples(262144, 65536, 4300)).toBe(32768)
    expect(chooseOutSamples(262144, 65536, 50000)).toBe(262144)
  })

  it('wraps closed path smoothly at t=0 and t=1', () => {
    const p = circlePath(128)
    const start = sampleClosedPath(p, 0)
    const end = sampleClosedPath(p, 1)
    expect(start.x).toBeCloseTo(end.x, 6)
    expect(start.y).toBeCloseTo(end.y, 6)
  })
})

// ---------- Stateful renderer tests (mock canvas) ----------

interface RecordedCtx {
  ctx: CanvasRenderingContext2D
  texts: string[]
  /** Baseline of each text. */
  textYs: number[]
  lineToCount: number
  clearRectCount: number
  arcCount: number
  resetCounts: () => void
}

function createMockCtx(): RecordedCtx {
  const texts: string[] = []
  const textYs: number[] = []
  let lineToCount = 0
  let clearRectCount = 0
  let arcCount = 0

  const grad = { addColorStop: () => {} }
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    save: () => {},
    restore: () => {},
    fillRect: () => {},
    clearRect: () => {
      clearRectCount++
    },
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {
      lineToCount++
    },
    arc: () => {
      arcCount++
    },
    strokeRect: () => {},
    rect: () => {},
    clip: () => {},
    bezierCurveTo: () => {},
    quadraticCurveTo: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => {},
    stroke: () => {},
    fill: () => {},
    setLineDash: () => {},
    drawImage: () => {},
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: (text: string, _x: number, y: number) => {
      texts.push(text)
      textYs.push(y)
    },
  } as unknown as CanvasRenderingContext2D

  return {
    ctx,
    texts,
    textYs,
    get lineToCount() {
      return lineToCount
    },
    get clearRectCount() {
      return clearRectCount
    },
    get arcCount() {
      return arcCount
    },
    resetCounts() {
      texts.length = textYs.length = 0
      lineToCount = 0
      clearRectCount = 0
    },
  }
}

describe('createRenderer stateful behavior', () => {
  const originalOffscreen = globalThis.OffscreenCanvas

  afterEach(() => {
    mockReconstruct.mockClear()
    mockEpicycles.mockClear()
    if (originalOffscreen === undefined) {
      delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas
    } else {
      globalThis.OffscreenCanvas = originalOffscreen
    }
  })

  function makeScene(look: LookId = 'glow'): Scene {
    return {
      spectrum: naiveAnalyze(fixturePath(256), 60),
      ghost: null,
      aspect: 0.75,
      timeline: { harmonics: [1, 8, 50], roundSeconds: [5, 5, 5], endCardSeconds: 5 },
      look,
      showGhost: false,
      showEquation: false,
      maxArms: 16,
    }
  }

  const LOOK_IDS: LookId[] = ['glow', 'sakura', 'graph', 'blueprint']

  it('shows the circle count and watermark on every frame of every look, and nothing else', () => {
    for (const look of LOOK_IDS) {
      const renderer = createRenderer(makeScene(look))
      const main = createMockCtx()
      const opts = { width: 1080, height: 1920, purpose: 'export' as const, watermarkText: WATERMARK_TEXT }
      for (const [time, count, word] of [[2.5, '1', 'circle'], [7, '8', 'circles'], [15.1, '50', 'circles'], [19.9, '50', 'circles']] as const) {
        main.resetCounts()
        renderer.draw(main.ctx, time, opts)
        expect([...main.texts].sort()).toEqual([count, word, WATERMARK_TEXT].sort())
      }
      renderer.dispose()
      expect(() => renderer.draw(main.ctx, 0, opts)).toThrow()
    }
  })

  it('grows the equation with the circles, inside the strip kept free for text', () => {
    for (const look of LOOK_IDS) {
      const renderer = createRenderer({ ...makeScene(look), showEquation: true })
      for (const [width, height] of [[1080, 1920], [1080, 1080], [1920, 1080]]) {
        const main = createMockCtx()
        const at = (time: number) => {
          main.resetCounts()
          renderer.draw(main.ctx, time, { width, height, purpose: 'export', watermarkText: null })
          return main.texts.filter((t) => /^[xy]\(t\)/.test(t))
        }
        const terms = (line: string) => line.split('cos').length - 1
        expect(at(2.5).map(terms)).toEqual([1, 1])
        const later = at(12)
        expect(later).toHaveLength(2)
        for (const line of later) {
          expect(terms(line)).toBeGreaterThan(1)
          expect(line.endsWith('\u2026')).toBe(true)
        }
        const canvas = { width, height, unit: 1080 }
        const layout = computeLayout(width, height, 0.75)
        const equation = main.textYs.filter((y) => y < height / 2)
        const count = main.textYs.filter((y) => y > height / 2)
        expect(Math.max(...equation) + 8).toBeLessThan(equationStrip(canvas))
        expect(Math.min(...count) - 40).toBeGreaterThan(height - textStrip(canvas))
        // The drawing stays between them, at work and at rest.
        for (const r of [layout.drawRect, restingRect(layout)]) {
          expect(r.y).toBeGreaterThan(equationStrip(canvas))
          expect(r.y + r.height).toBeLessThan(height - textStrip(canvas))
          expect(r.x).toBeGreaterThan(0)
          expect(r.x + r.width).toBeLessThan(width)
        }
      }
      renderer.dispose()
    }
  })

  it('leaves the finished drawing alone once the circles have faded', () => {
    for (const look of LOOK_IDS) {
      const renderer = createRenderer(makeScene(look))
      const main = createMockCtx()
      const arcs = (time: number) => {
        // The first draw may include the backdrop; count on a second one.
        const before = main.arcCount
        renderer.draw(main.ctx, time, { width: 1080, height: 1920, purpose: 'preview', watermarkText: null })
        return main.arcCount - before
      }
      expect(arcs(16)).toBeLessThan(arcs(15.3))
      expect(arcs(16)).toBe(arcs(19))
      expect(main.texts).not.toContain(WATERMARK_TEXT)
      renderer.dispose()
    }
  })

  it('appends incrementally on forward frames and rebuilds on backwards seek using offscreen trace canvas', () => {
    const offscreenRecorders: RecordedCtx[] = []

    class FakeOffscreenCanvas {
      width: number
      height: number
      private rec: RecordedCtx
      constructor(w: number, h: number) {
        this.width = w
        this.height = h
        this.rec = createMockCtx()
        offscreenRecorders.push(this.rec)
      }
      getContext() {
        return this.rec.ctx
      }
    }
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = FakeOffscreenCanvas

    const renderer = createRenderer(makeScene())
    const main = createMockCtx()
    const opts = { width: 1080, height: 1920, purpose: 'preview' as const, watermarkText: null }

    // Frame at 50% of round 0 -> initial build draws half the path
    renderer.draw(main.ctx, 2.5, opts)
    const currRec = offscreenRecorders[0]
    const firstBuildLineTos = currRec.lineToCount
    expect(firstBuildLineTos).toBeGreaterThan(20)
    // Everything is built on creation; no frame reconstructs anything.
    const builds = mockReconstruct.mock.calls.length

    // Small forward step to 55% of round 0 -> incremental append ONLY (no clearRect, few lineTos, no re-reconstruct)
    currRec.resetCounts()
    renderer.draw(main.ctx, 2.75, opts)
    expect(currRec.clearRectCount).toBe(0)
    expect(currRec.lineToCount).toBeGreaterThan(0)
    expect(currRec.lineToCount).toBeLessThan(firstBuildLineTos / 3)
    expect(mockReconstruct).toHaveBeenCalledTimes(builds)

    // Seek backwards to 25% of round 0 -> triggers clearRect + rebuild
    currRec.resetCounts()
    renderer.draw(main.ctx, 1.25, opts)
    expect(currRec.clearRectCount).toBeGreaterThan(0)
    expect(currRec.lineToCount).toBeGreaterThan(0)
    expect(mockReconstruct).toHaveBeenCalledTimes(builds) 

    for (const t of [6, 11, 16, 6]) renderer.draw(main.ctx, t, opts)
    expect(mockReconstruct).toHaveBeenCalledTimes(builds)

    renderer.dispose()
  })
})
