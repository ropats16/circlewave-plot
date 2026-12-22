/**
 * Stateful Fourier epicycle renderer with offscreen accumulated-trace canvases,
 * 2-round reconstructed path cache (current + next), residual arm projection,
 * and overlays matching the CircleWave visual design.
 */

import { epicycles, reconstruct } from '../fourier/index'
import { frameAt } from '../timeline'
import type { Epicycle, FrameInfo, PointPath, Renderer, RenderOptions, Scene } from '../types'
import { evaluateChains, sampleClosedPath } from './epicycles'
import type { ChainGeometry } from './epicycles'
import { chooseOutSamples, computeLayout, normToScreen, scaleDrawing } from './layout'
import type { Point2D, RenderLayout } from './layout'
import { drawEndCard, drawEquations, drawRoundHud, drawWatermark } from './overlays'
import type { Canvas2DContext } from './overlays'
import { chainExtent, placeChains } from './placement'
import type { ChainPlacement, Extent } from './placement'

export { chooseOutSamples, computeLayout, formatCount, nextPow2, normToScreen, prevPow2, scaleDrawing } from './layout'
export type { Point2D, Rect, RenderLayout } from './layout'
export { evaluateChain, evaluateChains, evaluateFourierExact, sampleClosedPath } from './epicycles'
export { chainExtent, placeChains } from './placement'
export type { ChainPlacement, Extent, PlacedChain } from './placement'
export type { ChainGeometry, ChainsEvaluation, EpicycleCircle, ResidualArm } from './epicycles'

type OffscreenSurface = OffscreenCanvas | HTMLCanvasElement

interface CachedRound {
  roundIndex: number
  k: number
  kEff: number
  path: PointPath
  xArms: Epicycle[]
  yArms: Epicycle[]
}

/** Harmonics used to measure ink and chain extents for placement. */
const PLACEMENT_MAX_K = 4096

function createSurface(width: number, height: number): OffscreenSurface | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height)
  }
  if (typeof document !== 'undefined') {
    const el = document.createElement('canvas')
    el.width = width
    el.height = height
    return el
  }
  return null
}

function get2DContext(surface: OffscreenSurface | null): Canvas2DContext | null {
  if (!surface) return null
  return surface.getContext('2d') as Canvas2DContext | null
}

function releaseSurface(surface: OffscreenSurface | null): void {
  if (!surface) return
  surface.width = 0
  surface.height = 0
}

function appendTraceSegments(
  traceCtx: Canvas2DContext,
  path: PointPath,
  layout: RenderLayout,
  strokeStyle: string,
  fromIdx: number,
  toIdx: number,
): void {
  const { xy, n } = path
  if (n < 2 || toIdx <= fromIdx) return

  const start = Math.max(0, Math.min(fromIdx, n))
  const end = Math.max(start, Math.min(toIdx, n))
  if (end <= start) return

  const startMod = start % n
  let lastX = layout.center.x + xy[2 * startMod] * layout.scale
  let lastY = layout.center.y + xy[2 * startMod + 1] * layout.scale

  traceCtx.save()
  traceCtx.strokeStyle = strokeStyle
  const coreW = traceLineWidth(layout.unit)
  traceCtx.lineWidth = coreW
  traceCtx.lineCap = 'round'
  traceCtx.lineJoin = 'round'

  traceCtx.beginPath()
  traceCtx.moveTo(lastX, lastY)

  const minStepPx = 0.45
  let hasPoint = false

  for (let i = start + 1; i <= end; i++) {
    const idx = i % n
    const sx = layout.center.x + xy[2 * idx] * layout.scale
    const sy = layout.center.y + xy[2 * idx + 1] * layout.scale
    if (i === end || Math.abs(sx - lastX) + Math.abs(sy - lastY) >= minStepPx) {
      traceCtx.lineTo(sx, sy)
      lastX = sx
      lastY = sy
      hasPoint = true
    }
  }

  if (hasPoint) {
    // Glow: wide, faint underlay baked into the cached surface (no per-frame cost),
    // then the crisp core — matches the reference's luminous gold line.
    traceCtx.globalAlpha = 0.07
    traceCtx.lineWidth = coreW * 2.4
    traceCtx.stroke()
    traceCtx.globalAlpha = 1
    traceCtx.lineWidth = coreW
    traceCtx.stroke()
  }
  traceCtx.restore()
}

/** Trace core stroke width in px for a canvas whose short side is `unit`. */
export function traceLineWidth(unit: number): number {
  return Math.max(1.2, unit * 0.0021)
}

function drawChain(
  ctx: Canvas2DContext,
  chain: ChainGeometry,
  color: string,
  unit: number,
): void {
  const circleLineW = Math.max(0.75, unit * 0.0011)
  const armLineW = Math.max(1.2, unit * 0.0017)
  const jointRadius = Math.max(1.3, unit * 0.002)
  const tipRadius = Math.max(2.2, unit * 0.0031)

  ctx.save()

  // 1. Epicycle circles (thin, low alpha)
  ctx.strokeStyle = color
  ctx.lineWidth = circleLineW
  for (let i = 0; i < chain.circles.length; i++) {
    const c = chain.circles[i]
    if (c.r < 0.75) continue
    ctx.globalAlpha = c.r > unit * 0.03 ? 0.22 : 0.14
    ctx.beginPath()
    ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2)
    ctx.stroke()
  }

  // 2. Drawn harmonic arms
  if (chain.joints.length >= 2) {
    ctx.strokeStyle = color
    ctx.lineWidth = armLineW
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.globalAlpha = 0.82
    ctx.beginPath()
    ctx.moveTo(chain.joints[0].x, chain.joints[0].y)
    for (let i = 1; i < chain.joints.length; i++) {
      ctx.lineTo(chain.joints[i].x, chain.joints[i].y)
    }
    ctx.stroke()
  }

  // 3. Faint residual arm for undrawn harmonics (k > maxArms)
  if (chain.residual && chain.residual.length > 0.25) {
    const { from, to, length } = chain.residual
    if (length >= 1.5) {
      ctx.strokeStyle = color
      ctx.lineWidth = circleLineW * 0.9
      ctx.globalAlpha = 0.12
      ctx.beginPath()
      ctx.arc(from.x, from.y, length, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(0.9, armLineW * 0.75)
    ctx.lineCap = 'round'
    ctx.globalAlpha = 0.45
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()
  }

  // 4. Joint dots (origin + significant joints + tip)
  ctx.fillStyle = color
  ctx.globalAlpha = 0.7
  ctx.beginPath()
  ctx.arc(chain.origin.x, chain.origin.y, jointRadius * 1.15, 0, Math.PI * 2)
  ctx.fill()

  ctx.globalAlpha = 0.65
  for (let i = 0; i < chain.circles.length; i++) {
    if (chain.circles[i].r < 2) continue
    const joint = chain.joints[i + 1]
    ctx.beginPath()
    ctx.arc(joint.x, joint.y, jointRadius, 0, Math.PI * 2)
    ctx.fill()
  }

  // Tip dot
  ctx.globalAlpha = 0.95
  ctx.beginPath()
  ctx.arc(chain.tip.x, chain.tip.y, tipRadius, 0, Math.PI * 2)
  ctx.fill()

  ctx.restore()
}

function drawProjectionsAndPen(
  ctx: Canvas2DContext,
  xTip: Point2D,
  yTip: Point2D,
  pen: Point2D,
  xColor: string,
  yColor: string,
  penColor: string,
  unit: number,
): void {
  const dashLen = Math.max(3, unit * 0.0065)
  const lineW = Math.max(1, unit * 0.0014)

  ctx.save()
  ctx.lineWidth = lineW
  ctx.setLineDash([dashLen, dashLen])
  ctx.globalAlpha = 0.46

  // Dashed line: x-chain tip -> pen
  ctx.strokeStyle = xColor
  ctx.beginPath()
  ctx.moveTo(xTip.x, xTip.y)
  ctx.lineTo(pen.x, pen.y)
  ctx.stroke()

  // Dashed line: y-chain tip -> pen
  ctx.strokeStyle = yColor
  ctx.beginPath()
  ctx.moveTo(yTip.x, yTip.y)
  ctx.lineTo(pen.x, pen.y)
  ctx.stroke()

  ctx.setLineDash([])

  // Soft white glow around pen
  const glowR = Math.max(8, unit * 0.017)
  const grad = ctx.createRadialGradient(pen.x, pen.y, 0, pen.x, pen.y, glowR)
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.72)')
  grad.addColorStop(0.35, 'rgba(255, 255, 255, 0.28)')
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)')

  ctx.globalAlpha = 1
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(pen.x, pen.y, glowR, 0, Math.PI * 2)
  ctx.fill()

  // White pen dot
  const dotR = Math.max(2.6, unit * 0.0042)
  ctx.fillStyle = penColor
  ctx.beginPath()
  ctx.arc(pen.x, pen.y, dotR, 0, Math.PI * 2)
  ctx.fill()

  ctx.restore()
}

export function createRenderer(scene: Scene): Renderer {
  const maxArms = Math.max(0, Math.floor(scene.maxArms))
  const dcX = scene.spectrum.ax[0] ?? 0
  const dcY = scene.spectrum.ay[0] ?? 0

  // Cache of reconstructed paths + arms: retains at most current + next round.
  const roundCache = new Map<number, CachedRound>()

  // Offscreen accumulated-trace canvases (current round & completed previous round).
  let currTraceSurface: OffscreenSurface | null = null
  let currTraceCtx: Canvas2DContext | null = null
  let prevTraceSurface: OffscreenSurface | null = null
  let prevTraceCtx: Canvas2DContext | null = null

  // Cached tinted ghost canvas (built once lazily).
  let tintedGhostSurface: OffscreenSurface | null = null
  let tintedGhostBuilt = false

  // Tracked state for incremental append vs rebuild.
  let surfaceWidth = 0
  let surfaceHeight = 0
  let activeRoundIndex = -1
  let drawnSampleIdx = 0
  let prevRoundIndex = -1
  let hasPrevTrace = false
  let disposed = false

  function buildRoundData(roundIndex: number): CachedRound {
    const k = scene.timeline.harmonics[roundIndex] ?? 1
    const kEff = Math.min(Math.max(1, Math.floor(k)), Math.max(1, scene.spectrum.maxK))
    const outSamples = chooseOutSamples(scene.spectrum.n, kEff)
    const path = reconstruct(scene.spectrum, kEff, outSamples)
    const xArms = epicycles(scene.spectrum, 'x', kEff, maxArms)
    const yArms = epicycles(scene.spectrum, 'y', kEff, maxArms)
    return { roundIndex, k, kEff, path, xArms, yArms }
  }

  function getOrCreateRound(roundIndex: number): CachedRound {
    let entry = roundCache.get(roundIndex)
    if (!entry) {
      entry = buildRoundData(roundIndex)
      roundCache.set(roundIndex, entry)
    }
    return entry
  }

  function evictStaleRounds(currentRoundIndex: number): void {
    // Enforce "cache current + next round only"
    for (const key of roundCache.keys()) {
      if (key !== currentRoundIndex && key !== currentRoundIndex + 1) {
        roundCache.delete(key)
      }
    }
  }

  function ensureTraceSurfaces(width: number, height: number): boolean {
    if (currTraceSurface && prevTraceSurface && surfaceWidth === width && surfaceHeight === height) {
      return true
    }

    releaseSurface(currTraceSurface)
    releaseSurface(prevTraceSurface)

    currTraceSurface = createSurface(width, height)
    prevTraceSurface = createSurface(width, height)
    currTraceCtx = get2DContext(currTraceSurface)
    prevTraceCtx = get2DContext(prevTraceSurface)

    if (!currTraceCtx || !prevTraceCtx) {
      releaseSurface(currTraceSurface)
      releaseSurface(prevTraceSurface)
      currTraceSurface = null
      prevTraceSurface = null
      currTraceCtx = null
      prevTraceCtx = null
      surfaceWidth = 0
      surfaceHeight = 0
      activeRoundIndex = -1
      drawnSampleIdx = 0
      prevRoundIndex = -1
      hasPrevTrace = false
      return false
    }

    surfaceWidth = width
    surfaceHeight = height
    activeRoundIndex = -1
    drawnSampleIdx = 0
    prevRoundIndex = -1
    hasPrevTrace = false
    return true
  }

  function parseHexColor(hex: string): [number, number, number] {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
    if (!m) return [154, 154, 154]
    const v = parseInt(m[1], 16)
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
  }

  function ensureTintedGhost(): OffscreenSurface | null {
    if (tintedGhostBuilt) return tintedGhostSurface
    tintedGhostBuilt = true

    const ghost = scene.ghost
    if (!ghost) return null

    const w = Math.max(1, ghost.width)
    const h = Math.max(1, ghost.height)
    const surf = createSurface(w, h)
    const gCtx = get2DContext(surf)
    if (!surf || !gCtx) {
      releaseSurface(surf)
      return null
    }

    // Convert luminance -> alpha so lines render as faint theme-colored strokes on
    // the dark background (like the reference), whatever the source background.
    gCtx.drawImage(ghost, 0, 0, w, h)
    try {
      const img = gCtx.getImageData(0, 0, w, h)
      const d = img.data
      let sum = 0
      for (let i = 0; i < d.length; i += 4) sum += d[i]
      const darkLines = sum / (d.length / 4) > 127 // light background => dark lines
      const [tr, tg, tb] = parseHexColor(scene.theme.ghost)
      for (let i = 0; i < d.length; i += 4) {
        const lum = d[i] / 255
        const a = darkLines ? 1 - lum : lum
        d[i] = tr
        d[i + 1] = tg
        d[i + 2] = tb
        d[i + 3] = Math.round(255 * Math.min(1, Math.max(0, (a - 0.08) / 0.92)))
      }
      gCtx.putImageData(img, 0, 0)
    } catch {
      // getImageData unavailable (mock ctx): keep plain ghost
    }

    tintedGhostSurface = surf
    return tintedGhostSurface
  }

  function syncAccumulatedTrace(
    frame: FrameInfo,
    roundData: CachedRound,
    layout: RenderLayout,
  ): number {
    const nPts = roundData.path.n
    const targetIdx =
      frame.phase === 'endcard' || frame.progress >= 1
        ? nPts
        : Math.max(0, Math.min(nPts, Math.floor(frame.progress * nPts)))

    if (!currTraceCtx || !prevTraceCtx) {
      return targetIdx
    }

    const rIdx = frame.roundIndex

    if (rIdx === activeRoundIndex && targetIdx >= drawnSampleIdx) {
      // Fast path: same round moving forward — append only newly reached segments.
      if (targetIdx > drawnSampleIdx) {
        appendTraceSegments(
          currTraceCtx,
          roundData.path,
          layout,
          scene.theme.trace,
          drawnSampleIdx,
          targetIdx,
        )
        drawnSampleIdx = targetIdx
      }
      return targetIdx
    }

    if (rIdx === activeRoundIndex + 1 && activeRoundIndex >= 0) {
      // Sequential advance to the next round: finish previous round, swap surfaces, clear current.
      const prevCached = roundCache.get(activeRoundIndex) ?? buildRoundData(activeRoundIndex)
      if (drawnSampleIdx < prevCached.path.n) {
        appendTraceSegments(
          currTraceCtx,
          prevCached.path,
          layout,
          scene.theme.trace,
          drawnSampleIdx,
          prevCached.path.n,
        )
      }

      // Swap current -> previous without pixel copy
      const tmpSurf = prevTraceSurface
      const tmpCtx = prevTraceCtx
      prevTraceSurface = currTraceSurface
      prevTraceCtx = currTraceCtx
      currTraceSurface = tmpSurf
      currTraceCtx = tmpCtx

      prevRoundIndex = activeRoundIndex
      hasPrevTrace = true

      currTraceCtx.clearRect(0, 0, surfaceWidth, surfaceHeight)
      if (targetIdx > 0) {
        appendTraceSegments(currTraceCtx, roundData.path, layout, scene.theme.trace, 0, targetIdx)
      }
      activeRoundIndex = rIdx
      drawnSampleIdx = targetIdx
      return targetIdx
    }

    // Seek, backwards jump, skipped rounds, or first draw: rebuild current (and previous if needed).
    currTraceCtx.clearRect(0, 0, surfaceWidth, surfaceHeight)
    if (targetIdx > 0) {
      appendTraceSegments(currTraceCtx, roundData.path, layout, scene.theme.trace, 0, targetIdx)
    }
    activeRoundIndex = rIdx
    drawnSampleIdx = targetIdx

    if (rIdx > 0 && frame.phase === 'round') {
      if (prevRoundIndex !== rIdx - 1 || !hasPrevTrace) {
        prevTraceCtx.clearRect(0, 0, surfaceWidth, surfaceHeight)
        // Build previous round transiently (do not keep in 2-round cache)
        const prevData = roundCache.get(rIdx - 1) ?? buildRoundData(rIdx - 1)
        appendTraceSegments(prevTraceCtx, prevData.path, layout, scene.theme.trace, 0, prevData.path.n)
        prevRoundIndex = rIdx - 1
        hasPrevTrace = true
      }
    } else if (rIdx === 0) {
      prevTraceCtx.clearRect(0, 0, surfaceWidth, surfaceHeight)
      prevRoundIndex = -1
      hasPrevTrace = false
    }

    return targetIdx
  }

  // Chain placement: fixed per canvas size, from extents that hold for the
  // whole video, so nothing moves between frames or rounds.
  let extents: { ink: PointPath; x: Extent; y: Extent } | null = null
  let placement: (ChainPlacement & { width: number; height: number }) | null = null

  function placementFor(layout: RenderLayout): ChainPlacement {
    if (placement && placement.width === layout.width && placement.height === layout.height) return placement
    if (!extents) {
      // Beyond a few thousand harmonics the path moves by well under a pixel.
      const ks = [...new Set(scene.timeline.harmonics.map((k) => Math.min(Math.max(1, Math.floor(k)), scene.spectrum.maxK, PLACEMENT_MAX_K)))]
      const pathAt = (k: number): PointPath => reconstruct(scene.spectrum, k, chooseOutSamples(scene.spectrum.n, k))
      const beyond = ks.filter((k) => k > maxArms)
      const paths = beyond.map(pathAt)
      const last = Math.max(1, ...ks)
      const ink = paths[beyond.indexOf(last)] ?? pathAt(last)
      const armCount = Math.min(maxArms, last)
      extents = {
        ink,
        x: chainExtent(epicycles(scene.spectrum, 'x', armCount, maxArms), 'x', dcX, paths),
        y: chainExtent(epicycles(scene.spectrum, 'y', armCount, maxArms), 'y', dcY, paths),
      }
    }
    placement = {
      ...placeChains(layout, scene.aspect, extents.ink, extents.x, extents.y),
      width: layout.width,
      height: layout.height,
    }
    return placement
  }

  return {
    draw(ctx: Canvas2DContext, time: number, opts: RenderOptions): FrameInfo {
      if (disposed) {
        throw new Error('Renderer has been disposed')
      }

      const frame = frameAt(scene.timeline, time)
      const base = computeLayout(opts.width, opts.height, scene.aspect, dcX, dcY)
      const chains = placementFor(base)
      const layout: RenderLayout = { ...scaleDrawing(base, chains.drawing), xChainOrigin: chains.x.origin, yChainOrigin: chains.y.origin }
      const roundData = getOrCreateRound(frame.roundIndex)
      const hasSurfaces = ensureTraceSurfaces(opts.width, opts.height)
      const targetIdx = syncAccumulatedTrace(frame, roundData, layout)
      evictStaleRounds(frame.roundIndex)

      ctx.save()

      // 1. Background
      ctx.fillStyle = scene.theme.background
      ctx.fillRect(0, 0, opts.width, opts.height)

      // 2. Ghost image (cropped to path bounds rect, tinted gray at ghostOpacity)
      if (scene.showGhost && scene.ghost) {
        const ghostSource = ensureTintedGhost() ?? scene.ghost
        ctx.save()
        ctx.globalAlpha = scene.theme.ghostOpacity
        ctx.drawImage(
          ghostSource,
          layout.drawRect.x,
          layout.drawRect.y,
          layout.drawRect.width,
          layout.drawRect.height,
        )
        ctx.restore()
      }

      // 3. Accumulated trace(s)
      if (hasSurfaces && currTraceSurface) {
        if (frame.phase === 'round' && hasPrevTrace && prevTraceSurface) {
          ctx.save()
          ctx.globalAlpha = 0.22
          ctx.drawImage(prevTraceSurface, 0, 0)
          ctx.restore()
        }
        ctx.drawImage(currTraceSurface, 0, 0)
      } else {
        // Fallback when running without offscreen canvas (e.g. minimal mock ctx in node tests)
        appendTraceSegments(ctx, roundData.path, layout, scene.theme.trace, 0, targetIdx)
      }

      const totalRounds = scene.timeline.harmonics.length

      if (frame.phase === 'round') {
        // 4. Evaluate chains & exact pen position
        // When all harmonics are explicitly drawn (kEff <= maxArms), evaluate exact analytical sum
        // via arms; when kEff > maxArms, sample reconstructed path and let residual arm close to pen.
        let penNorm: Point2D
        if (roundData.kEff <= roundData.xArms.length && roundData.kEff <= roundData.yArms.length) {
          const base = Math.PI * 2 * frame.progress
          let sumX = dcX
          let sumY = dcY
          for (let i = 0; i < roundData.xArms.length; i++) {
            const arm = roundData.xArms[i]
            sumX += arm.r * Math.cos(base * arm.k + arm.phase)
          }
          for (let i = 0; i < roundData.yArms.length; i++) {
            const arm = roundData.yArms[i]
            sumY += arm.r * Math.cos(base * arm.k + arm.phase)
          }
          penNorm = { x: sumX, y: sumY }
        } else {
          penNorm = sampleClosedPath(roundData.path, frame.progress)
        }

        const { pen, xChain, yChain } = evaluateChains(
          layout,
          roundData.xArms,
          roundData.yArms,
          roundData.kEff,
          frame.progress,
          penNorm,
          { x: chains.x.scale, y: chains.y.scale },
        )

        // Bridge tiny sub-sample gap from last committed trace vertex to current pen tip
        if (roundData.path.n > 0 && targetIdx < roundData.path.n) {
          const idx = targetIdx % roundData.path.n
          const lastSampleScreen = normToScreen(
            layout,
            roundData.path.xy[2 * idx],
            roundData.path.xy[2 * idx + 1],
          )
          ctx.save()
          ctx.strokeStyle = scene.theme.trace
          ctx.lineWidth = traceLineWidth(layout.unit)
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(lastSampleScreen.x, lastSampleScreen.y)
          ctx.lineTo(pen.x, pen.y)
          ctx.stroke()
          ctx.restore()
        }

        // 5. Epicycle chains + dashed projections + glowing white pen
        drawChain(ctx, xChain, scene.theme.xChain, layout.unit)
        drawChain(ctx, yChain, scene.theme.yChain, layout.unit)
        drawProjectionsAndPen(
          ctx,
          xChain.tip,
          yChain.tip,
          pen,
          scene.theme.xChain,
          scene.theme.yChain,
          scene.theme.pen,
          layout.unit,
        )

        // 6. Round overlays
        if (scene.showEquations) {
          drawEquations(ctx, layout, scene.theme, frame.k, 'top-left', 1)
        }
        drawRoundHud(ctx, layout, scene.theme, frame.k, frame.roundIndex, totalRounds, 1)
      } else {
        // End card phase: full last trace is already drawn above; render typography + bottom equations
        const roundsEnd = totalRounds * scene.timeline.roundSeconds
        const elapsed = Math.max(0, frame.time - roundsEnd)
        const fade = scene.timeline.endCardSeconds > 0 ? Math.min(1, 0.25 + (elapsed / 0.25) * 0.75) : 1
        drawEndCard(ctx, layout, scene.theme, frame.k, scene.showEquations, fade)
      }

      // 7. Watermark on EVERY frame (including end card) when provided
      drawWatermark(ctx, layout, opts.watermarkText)

      ctx.restore()

      return frame
    },

    dispose(): void {
      disposed = true
      roundCache.clear()
      releaseSurface(currTraceSurface)
      releaseSurface(prevTraceSurface)
      releaseSurface(tintedGhostSurface)
      currTraceSurface = null
      currTraceCtx = null
      prevTraceSurface = null
      prevTraceCtx = null
      tintedGhostSurface = null
      tintedGhostBuilt = false
      surfaceWidth = 0
      surfaceHeight = 0
      activeRoundIndex = -1
      drawnSampleIdx = 0
      prevRoundIndex = -1
      hasPrevTrace = false
    },
  }
}
