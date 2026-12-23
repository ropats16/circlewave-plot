/**
 * Stateful Fourier epicycle renderer with offscreen accumulated-trace canvases,
 * residual arm projection, and one of four looks (see `looks/`).
 * Draws from a prepared scene (see `prepareScene`), so no frame does Fourier work.
 */

import { frameAt, roundsEnd } from '../timeline'
import type { FrameInfo, PointPath, Renderer, RenderOptions, Scene } from '../types'
import { createBloom } from './bloom'
import type { Bloom, Bounds } from './bloom'
import { bloomStrength, lineWidth } from './density'
import { evaluateChains, sampleClosedPath } from './epicycles'
import { colorMask, ghostMask } from './ghost'
import { computeLayout, normToScreen, restingRect } from './layout'
import type { Point2D, RenderLayout } from './layout'
import { LOOKS } from './looks'
import { applyPlacement, canvasShape, solvePlacement } from './placement'
import type { ChainPlacement } from './placement'
import { prepareScene } from './prepare'
import type { PreparedRound } from './prepare'
import { createSurface, get2DContext, releaseSurface } from './surface'
import type { Canvas2DContext, OffscreenSurface } from './surface'
import { createText } from './text'

export { chooseOutSamples, computeLayout, formatCount, nextPow2, normToScreen, prevPow2 } from './layout'
export type { Point2D, Rect, RenderLayout } from './layout'
export { evaluateChain, evaluateChains, evaluateFourierExact, sampleClosedPath } from './epicycles'
export { chainExtent, placeChains } from './placement'
export { loadLookFont, LOOKS } from './looks'
export { prepareScene } from './prepare'
export type { PreparedRound, PreparedScene } from './prepare'
export type { ChainPlacement, Extent, PlacedChain } from './placement'
export type { ChainGeometry, ChainsEvaluation, EpicycleCircle, ResidualArm } from './epicycles'

function appendTraceSegments(
  traceCtx: Canvas2DContext,
  path: PointPath,
  layout: RenderLayout,
  strokeStyle: string,
  strokeWidth: number,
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
  traceCtx.lineWidth = strokeWidth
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

  if (hasPoint) traceCtx.stroke()
  traceCtx.restore()
}

/** Seconds the circles take to fade once the drawing is finished. */
const FADE_SECONDS = 0.6
/** Then the drawing glides into the room they leave, from and to these seconds. */
const GLIDE = { from: 0.3, to: 1.7 }

/** Slow start, slow end: 0..1. */
function ease(t: number): number {
  const u = Math.min(1, Math.max(0, t))
  return u * u * u * (u * (6 * u - 15) + 10)
}

export function createRenderer(scene: Scene): Renderer {
  const look = LOOKS[scene.look]
  const maxArms = Math.max(0, Math.floor(scene.maxArms))
  const dcX = scene.spectrum.ax[0] ?? 0
  const dcY = scene.spectrum.ay[0] ?? 0

  const prepared = scene.prepared ?? prepareScene(scene.spectrum, scene.timeline.harmonics, scene.aspect, maxArms)

  const drawText = createText(scene, look)

  // Offscreen accumulated-trace canvases (current round & completed previous round).
  let currTraceSurface: OffscreenSurface | null = null
  let currTraceCtx: Canvas2DContext | null = null
  let prevTraceSurface: OffscreenSurface | null = null
  let prevTraceCtx: Canvas2DContext | null = null

  // Tracked state for incremental append vs rebuild.
  let surfaceWidth = 0
  let surfaceHeight = 0
  let activeRoundIndex = -1
  let drawnSampleIdx = 0
  let prevRoundIndex = -1
  let hasPrevTrace = false
  let disposed = false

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

    bloom?.dispose()
    releaseSurface(original)
    original = null
    unlit = null
    bloom = look.bloom > 0 ? createBloom(width, height) : null
    surfaceWidth = width
    surfaceHeight = height
    activeRoundIndex = -1
    drawnSampleIdx = 0
    prevRoundIndex = -1
    hasPrevTrace = false
    return true
  }

  // Painted once per canvas size.
  let backdrop: OffscreenSurface | null = null

  function paintBackdrop(ctx: Canvas2DContext, layout: RenderLayout): void {
    ctx.save()
    look.backdrop(ctx, layout)
    ctx.restore()
  }

  // The user's picture as a faint drawing, made once per size.
  let original: OffscreenSurface | null = null

  function drawOriginal(ctx: Canvas2DContext, layout: RenderLayout): void {
    if (!scene.showGhost || !scene.ghost) return
    const { x, y, width, height } = layout.drawRect
    if (!original) {
      const mask = scene.ghostIsMask ? null : ghostMask(scene.ghost)
      original = colorMask(mask ?? scene.ghost, width, height, look.original.color)
      releaseSurface(mask)
    }
    if (!original) return
    ctx.globalAlpha = look.original.opacity
    ctx.drawImage(original, x, y, width, height)
    ctx.globalAlpha = 1
  }

  function drawBackdrop(ctx: Canvas2DContext, layout: RenderLayout): void {
    if (!backdrop || backdrop.width !== layout.width || backdrop.height !== layout.height) {
      releaseSurface(backdrop)
      backdrop = createSurface(layout.width, layout.height)
      const own = get2DContext(backdrop)
      if (own) paintBackdrop(own, layout)
      else backdrop = null
    }
    if (backdrop) ctx.drawImage(backdrop, 0, 0)
    else paintBackdrop(ctx, layout)
  }

  /** The current trace with its glow, and what changed since it was last lit. */
  let bloom: Bloom | null = null
  let unlit: Bounds | null = null

  function clearCurrent(): void {
    currTraceCtx?.clearRect(0, 0, surfaceWidth, surfaceHeight)
    bloom?.clear()
    unlit = null
  }

  function strokeCurrent(path: PointPath, layout: RenderLayout, width: number, from: number, to: number): void {
    if (currTraceCtx) appendTraceSegments(currTraceCtx, path, layout, look.line, width, from, to)
    if (!bloom) return
    appendTraceSegments(bloom.target, path, layout, look.line, width, from, to)
    unlit ??= { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
    for (let i = from; i <= to; i++) {
      const { x, y } = normToScreen(layout, path.xy[2 * (i % path.n)], path.xy[2 * (i % path.n) + 1])
      unlit.x0 = Math.min(unlit.x0, x)
      unlit.y0 = Math.min(unlit.y0, y)
      unlit.x1 = Math.max(unlit.x1, x)
      unlit.y1 = Math.max(unlit.y1, y)
    }
  }

  function syncAccumulatedTrace(
    frame: FrameInfo,
    roundData: PreparedRound,
    layout: RenderLayout,
    width: number,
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
        strokeCurrent(roundData.path, layout, width, drawnSampleIdx, targetIdx)
        drawnSampleIdx = targetIdx
      }
      return targetIdx
    }

    if (rIdx === activeRoundIndex + 1 && activeRoundIndex >= 0) {
      // Sequential advance to the next round: finish previous round, swap surfaces, clear current.
      const { path } = prepared.rounds[activeRoundIndex]
      if (drawnSampleIdx < path.n) {
        strokeCurrent(path, layout, width, drawnSampleIdx, path.n)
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

      clearCurrent()
      if (targetIdx > 0) {
        strokeCurrent(roundData.path, layout, width, 0, targetIdx)
      }
      activeRoundIndex = rIdx
      drawnSampleIdx = targetIdx
      return targetIdx
    }

    // Seek, backwards jump, skipped rounds, or first draw: rebuild current (and previous if needed).
    clearCurrent()
    if (targetIdx > 0) {
      strokeCurrent(roundData.path, layout, width, 0, targetIdx)
    }
    activeRoundIndex = rIdx
    drawnSampleIdx = targetIdx

    if (rIdx > 0 && frame.phase === 'round') {
      if (prevRoundIndex !== rIdx - 1 || !hasPrevTrace) {
        prevTraceCtx.clearRect(0, 0, surfaceWidth, surfaceHeight)
        const { path } = prepared.rounds[rIdx - 1]
        appendTraceSegments(prevTraceCtx, path, layout, look.line, width, 0, path.n)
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
  let placement: (ChainPlacement & { width: number; height: number }) | null = null

  function placementFor(layout: RenderLayout): ChainPlacement {
    if (placement && placement.width === layout.width && placement.height === layout.height) return placement
    const { x, y } = prepared.placementInput
    const shape = canvasShape(layout.width, layout.height)
    const solved = prepared.placements.find((s) => s.shape === shape) ?? solvePlacement(shape, prepared.placementInput)
    placement = { ...applyPlacement(layout, solved, x, y), width: layout.width, height: layout.height }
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
      const layout: RenderLayout = { ...base, xChainOrigin: chains.x.origin, yChainOrigin: chains.y.origin }
      const roundData = prepared.rounds[frame.roundIndex]
      const hasSurfaces = ensureTraceSurfaces(opts.width, opts.height)
      const width = lineWidth(prepared.spacing, layout.scale, layout.unit, look.lineWidth)
      const targetIdx = syncAccumulatedTrace(frame, roundData, layout, width)

      ctx.save()
      drawBackdrop(ctx, layout)

      if (look.drift) {
        ctx.save()
        look.drift(ctx, layout, frame.time)
        ctx.restore()
      }

      const sinceEnd = frame.phase === 'endcard' ? frame.time - roundsEnd(scene.timeline) : 0
      const glide = ease((sinceEnd - GLIDE.from) / (GLIDE.to - GLIDE.from))
      ctx.save()
      if (glide > 0) {
        const { drawRect } = layout
        const rest = restingRect(layout)
        const grow = 1 + (rest.width / drawRect.width - 1) * glide
        ctx.translate(drawRect.x + (rest.x - drawRect.x) * glide, drawRect.y + (rest.y - drawRect.y) * glide)
        ctx.scale(grow, grow)
        ctx.translate(-drawRect.x, -drawRect.y)
      }
      drawOriginal(ctx, layout)
      if (hasSurfaces && currTraceSurface) {
        const old = look.previous * (1 - frame.progress * 1.1)
        if (frame.phase === 'round' && hasPrevTrace && prevTraceSurface && old > 0) {
          ctx.globalAlpha = old
          ctx.drawImage(prevTraceSurface, 0, 0)
          ctx.globalAlpha = 1
        }
        if (bloom && unlit) {
          bloom.update(currTraceSurface, unlit, look.bloom * bloomStrength(width, prepared.spacing, layout.scale))
          unlit = null
        }
        ctx.drawImage(bloom?.surface ?? currTraceSurface, 0, 0)
      } else {
        // Fallback when running without offscreen canvas (e.g. minimal mock ctx in node tests)
        appendTraceSegments(ctx, roundData.path, layout, look.line, width, 0, targetIdx)
      }
      ctx.restore()

      // The circles, until they fade after the last round.
      const visible = Math.max(0, 1 - sinceEnd / FADE_SECONDS)
      if (visible > 0) {
        // When every harmonic has an arm, the pen is their exact sum; otherwise it is
        // read off the round's path and a last arm closes the chain to it.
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
          ctx.strokeStyle = look.line
          ctx.lineWidth = width
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(lastSampleScreen.x, lastSampleScreen.y)
          ctx.lineTo(pen.x, pen.y)
          ctx.stroke()
          ctx.restore()
        }

        ctx.save()
        look.machine(ctx, { x: xChain, y: yChain, pen, center: layout.center, unit: layout.unit }, visible)
        ctx.restore()
      }

      // Count, equation and watermark on every frame.
      drawText(ctx, layout, frame.k, roundData, opts.watermarkText)

      ctx.restore()

      return frame
    },

    dispose(): void {
      disposed = true
      releaseSurface(currTraceSurface)
      releaseSurface(prevTraceSurface)
      releaseSurface(backdrop)
      releaseSurface(original)
      backdrop = null
      original = null
      bloom?.dispose()
      bloom = null
      currTraceSurface = null
      currTraceCtx = null
      prevTraceSurface = null
      prevTraceCtx = null
      surfaceWidth = 0
      surfaceHeight = 0
      activeRoundIndex = -1
      drawnSampleIdx = 0
      prevRoundIndex = -1
      hasPrevTrace = false
    },
  }
}
