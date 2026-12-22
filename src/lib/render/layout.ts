/**
 * Pure layout & coordinate mapping math for CircleWave.
 * Zero DOM / canvas dependencies so it is fully testable in Node Vitest.
 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Point2D {
  x: number
  y: number
}

export interface RenderLayout {
  width: number
  height: number
  /** Base scaling unit: min(width, height). */
  unit: number
  /** Horizontal & vertical safe margins. */
  padX: number
  padTop: number
  padBottom: number
  /** Pixel rect corresponding exactly to the path's normalized bounds (and ghost image). */
  drawRect: Rect
  /** Center of normalized (0, 0) in screen pixels. */
  center: Point2D
  /** Uniform pixels per normalized unit (preserves aspect ratio & circle roundness). */
  scale: number
  /** Normalized content box dimensions (max(normW, normH) === 1). */
  normWidth: number
  normHeight: number
  /** Fixed screen origin of the X-chain (centered in the band above the drawing). */
  xChainOrigin: Point2D
  /** Fixed screen origin of the Y-chain (centered in the band left of the drawing). */
  yChainOrigin: Point2D
  /** Radius budget (px) for the X-chain slot above the drawing. Chains are
   *  drawn at their own scale (<= scale) so they never clip; tips connect to
   *  the pen with dashed lines, like the reference reel. */
  xChainRadius: number
  /** Radius budget (px) for the Y-chain slot left of the drawing. */
  yChainRadius: number
  /** Spectrum DC offsets (normalized), subtracted when mapping chain sums. */
  dcX: number
  dcY: number
  /** Vertical anchor for end-card headline (above drawing area). */
  endCardTitleY: number
}

export function sanitizeAspect(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 1
  return Math.min(10, Math.max(0.1, aspect))
}

/**
 * Compute layout for any canvas width x height (9:16, 1:1, 16:9, or arbitrary)
 * and any content box aspect ratio (width / height).
 *
 * `dcX` and `dcY` are the spectrum DC offsets (`ax[0]`, `ay[0]`), which are
 * constant across time `t` so both chain origins remain fixed throughout playback.
 */
export function computeLayout(
  width: number,
  height: number,
  aspect: number,
  dcX = 0,
  dcY = 0,
): RenderLayout {
  const safeW = Math.max(1, width)
  const safeH = Math.max(1, height)
  const safeAspect = sanitizeAspect(aspect)
  const unit = Math.min(safeW, safeH)
  const canvasAspect = safeW / safeH

  const padX = unit * 0.045
  const padTop = unit * 0.04
  const padBottom = unit * 0.04

  // Normalized content box: aspect-preserving, centered at (0,0), max(|x|,|y|) <= 0.5.
  const normWidth = safeAspect >= 1 ? 1 : safeAspect
  const normHeight = safeAspect >= 1 ? 1 / safeAspect : 1

  // Available drawing area bounds tuned for portrait (9:16), square (1:1), and landscape (16:9).
  let availLeft: number
  let availRight: number
  let availTop: number
  let availBottom: number

  if (canvasAspect < 0.85) {
    // Portrait (e.g. 9:16): generous top band for equations + X-chain, left band for Y-chain
    availLeft = safeW * 0.27
    availRight = safeW * 0.94
    availTop = safeH * 0.33
    availBottom = safeH * 0.84
  } else if (canvasAspect <= 1.2) {
    // Square-ish (e.g. 1:1)
    availLeft = safeW * 0.29
    availRight = safeW * 0.94
    availTop = safeH * 0.34
    availBottom = safeH * 0.84
  } else {
    // Landscape (e.g. 16:9)
    availLeft = safeW * 0.28
    availRight = safeW * 0.93
    availTop = safeH * 0.32
    availBottom = safeH * 0.84
  }

  const availW = Math.max(1, availRight - availLeft)
  const availH = Math.max(1, availBottom - availTop)

  const scale = Math.min(availW / normWidth, availH / normHeight)
  const drawW = normWidth * scale
  const drawH = normHeight * scale

  const centerX = (availLeft + availRight) * 0.5
  const centerY = (availTop + availBottom) * 0.5

  const drawRect: Rect = {
    x: centerX - drawW * 0.5,
    y: centerY - drawH * 0.5,
    width: drawW,
    height: drawH,
  }

  // X-chain: compact, centered in the band below equations (~unit*0.1) and above the drawing.
  const xBandTop = padTop + unit * 0.1
  const xBandBottom = Math.max(xBandTop + unit * 0.08, drawRect.y - unit * 0.02)
  const xChainRadius = Math.min(unit * 0.15, Math.max(unit * 0.035, (xBandBottom - xBandTop) * 0.45))
  const xChainOriginX = centerX
  const xChainOriginY = (xBandTop + xBandBottom) * 0.5

  // Y-chain: compact, centered in the band left of the drawing.
  const yBandLeft = padX
  const yBandRight = Math.max(yBandLeft + unit * 0.08, drawRect.x - unit * 0.02)
  const yChainRadius = Math.min(unit * 0.15, Math.max(unit * 0.035, (yBandRight - yBandLeft) * 0.45))
  const yChainOriginX = (yBandLeft + yBandRight) * 0.5
  const yChainOriginY = centerY

  // End-card title sits comfortably in the upper region above the drawing box.
  const endCardTitleY = Math.max(padTop + unit * 0.06, drawRect.y * 0.42)

  return {
    width: safeW,
    height: safeH,
    unit,
    padX,
    padTop,
    padBottom,
    drawRect,
    center: { x: centerX, y: centerY },
    scale,
    normWidth,
    normHeight,
    xChainOrigin: { x: xChainOriginX, y: xChainOriginY },
    yChainOrigin: { x: yChainOriginX, y: yChainOriginY },
    xChainRadius,
    yChainRadius,
    dcX,
    dcY,
    endCardTitleY,
  }
}

/** The same layout with the drawing scaled by `factor` about its center. */
export function scaleDrawing(layout: RenderLayout, factor: number): RenderLayout {
  if (factor === 1) return layout
  const width = layout.drawRect.width * factor
  const height = layout.drawRect.height * factor
  return {
    ...layout,
    scale: layout.scale * factor,
    drawRect: { x: layout.center.x - width / 2, y: layout.center.y - height / 2, width, height },
  }
}

/** Map a normalized path coordinate (x, y) to screen pixels. */
export function normToScreen(layout: RenderLayout, x: number, y: number): Point2D {
  return {
    x: layout.center.x + x * layout.scale,
    y: layout.center.y + y * layout.scale,
  }
}

/** Next power of 2 >= v (returns 1 for v <= 1). */
export function nextPow2(v: number): number {
  if (v <= 1) return 1
  let p = 1
  while (p < v) p *= 2
  return p
}

/** Largest power of 2 <= v (returns 1 for v <= 1). */
export function prevPow2(v: number): number {
  if (v <= 1) return 1
  let p = 1
  while (p * 2 <= v) p *= 2
  return p
}

/**
 * Reconstruction samples for harmonics 1..k: a power of 2, at least 1024 and at
 * least 4*k (smooth curves), at most `spectrumN`. With `length` (px the curve
 * covers on the largest export), no more than 4 samples per px: beyond that
 * points only cost memory and drawing time.
 */
export function chooseOutSamples(spectrumN: number, k: number, length = Infinity): number {
  const maxPow2 = prevPow2(Math.max(2, Math.floor(spectrumN)))
  const byHarmonics = 4 * Math.max(1, Math.floor(k))
  return Math.min(maxPow2, nextPow2(Math.max(1024, Math.min(byHarmonics, 4 * length))))
}

/** Format an integer with en-US thousands separators (e.g. 65536 -> "65,536"). */
export function formatCount(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}
