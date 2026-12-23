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
}

export function sanitizeAspect(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 1
  return Math.min(10, Math.max(0.1, aspect))
}

/** Margin from the top or bottom edge to the text there, px. */
export function textMargin(canvas: { width: number; height: number; unit: number }): number {
  return canvas.unit * (canvas.height > canvas.width * 1.2 ? 0.1 : 0.07)
}

/** Height of the strip along the bottom that holds the circle count and watermark, px. */
export function textStrip(canvas: { width: number; height: number; unit: number }): number {
  return textMargin(canvas) + canvas.unit * 0.066
}

/** Height of the strip along the top that holds the equation, px. */
export function equationStrip(canvas: { width: number; height: number; unit: number }): number {
  return textMargin(canvas) + canvas.unit * 0.066
}

interface Area {
  left: number
  right: number
  top: number
  bottom: number
}

/** Room for the drawing, in units of min(w, h): with the circles in a band above
 *  it, or in a band on its left. */
function drawingAreas(w: number, h: number, strip: number, head: number): Area[] {
  const bottom = h - strip - (h > 1.2 * w ? 0.019 : 0)
  return [
    { left: 0.12, right: w - 0.093, top: head + (h > 1.2 * w ? 0.44 : 0.26), bottom },
    { left: w > 1.2 * h ? 0.42 : 0.36, right: w - 0.08, top: head + 0.01, bottom },
  ]
}

/**
 * Compute layout for any canvas width x height (9:16, 1:1, 16:9, or arbitrary)
 * and any content box aspect ratio (width / height). Of the two drawing areas it
 * takes the one that shows the drawing larger.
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

  // Normalized content box: aspect-preserving, centered at (0,0), max(|x|,|y|) <= 0.5.
  const normWidth = safeAspect >= 1 ? 1 : safeAspect
  const normHeight = safeAspect >= 1 ? 1 / safeAspect : 1

  const canvas = { width: safeW, height: safeH, unit }
  const strip = textStrip(canvas) / unit
  const head = equationStrip(canvas)
  const [area, scale] = drawingAreas(safeW / unit, safeH / unit, strip, head / unit)
    .map((a): [Area, number] => [a, unit * Math.min((a.right - a.left) / normWidth, (a.bottom - a.top) / normHeight)])
    .reduce((best, next) => (next[1] > best[1] ? next : best))

  const drawW = normWidth * scale
  const drawH = normHeight * scale
  // In a tall area a wide drawing sits above the middle, nearer to its circles.
  const spare = (area.bottom - area.top) * unit - drawH
  const center = { x: ((area.left + area.right) / 2) * unit, y: area.top * unit + spare * 0.35 + drawH / 2 }
  const drawRect: Rect = { x: center.x - drawW / 2, y: center.y - drawH / 2, width: drawW, height: drawH }

  // Fallback chain spots, used only when placement finds no free space.
  const radius = (band: number): number => Math.min(unit * 0.15, Math.max(unit * 0.035, band * 0.4))
  return {
    width: safeW,
    height: safeH,
    unit,
    drawRect,
    center,
    scale,
    normWidth,
    normHeight,
    xChainOrigin: { x: center.x, y: (head + drawRect.y) / 2 },
    yChainOrigin: { x: drawRect.x / 2, y: center.y },
    xChainRadius: radius(drawRect.y - head),
    yChainRadius: radius(drawRect.x),
    dcX,
    dcY,
  }
}

/** How far the finished drawing may grow: it is enlarged as an image. */
const MAX_GROWTH = 1.12

/** Where the finished drawing rests once the circles are gone: in the middle
 *  between the two strips of text, as large as fits. */
export function restingRect(layout: RenderLayout): Rect {
  const { width, height, unit, drawRect } = layout
  const top = equationStrip(layout)
  const bottom = height - textStrip(layout)
  const grow = Math.max(1, Math.min(MAX_GROWTH, (width - 0.18 * unit) / drawRect.width, (bottom - top - 0.04 * unit) / drawRect.height))
  const w = drawRect.width * grow
  const h = drawRect.height * grow
  return { x: (width - w) / 2, y: (top + bottom - h) / 2, width: w, height: h }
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
