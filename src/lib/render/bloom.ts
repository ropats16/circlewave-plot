/**
 * A drawing with light spilling from its line. The light is built from ever
 * smaller copies (each halving blurs it) added up on the way back. Strokes go
 * straight into a small copy, and only the area around new strokes is enlarged
 * and relit, so a frame costs about as much as without glow.
 */
import type { Canvas2DContext, OffscreenSurface } from './surface'
import { createSurface, get2DContext, releaseSurface } from './surface'

interface Level {
  surface: OffscreenSurface
  ctx: Canvas2DContext
}

export interface Bounds {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Short side of the copy strokes are drawn into, px, whatever the canvas size:
 *  the light spreads equally far in a small preview and a large export. */
const BASE_PX = 190
/** Weights of the copies 2, 4 and 8 times smaller: tight halo to wide haze. */
const WEIGHTS = [0.55, 0.8, 0.85]
/** How far light travels, x the canvas's short side. */
const REACH = 0.16

export interface Bloom {
  /** The small copy, scaled so callers stroke in full-size px. */
  target: Canvas2DContext
  /** The lit drawing. */
  surface: OffscreenSurface
  clear(): void
  /** Relight around `changed` (px), from the full-size `drawing`. */
  update(drawing: OffscreenSurface, changed: Bounds, strength: number): void
  dispose(): void
}

export function createBloom(width: number, height: number): Bloom | null {
  const unit = Math.min(width, height)
  const made: Level[] = []
  const level = (short: number): Level | null => {
    const k = short / unit
    const surface = createSurface(Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k)))
    const ctx = get2DContext(surface)
    if (!surface || !ctx) return null
    made.push({ surface, ctx })
    return made[made.length - 1]
  }
  const dispose = (): void => made.forEach((l) => releaseSurface(l.surface))
  const levels = [level(unit), ...[1, 2, 4, 8, 2, 4].map((div) => level(BASE_PX / div))]
  if (levels.includes(null)) {
    dispose()
    return null
  }
  const [lit, base, half, quarter, eighth, halfSum, quarterSum] = levels as Level[]
  base.ctx.scale(base.surface.width / width, base.surface.height / height)

  const put = (to: Level, from: Level, op: 'copy' | 'lighter', alpha: number): void => {
    to.ctx.globalCompositeOperation = op
    to.ctx.globalAlpha = alpha
    to.ctx.drawImage(from.surface, 0, 0, to.surface.width, to.surface.height)
  }

  return {
    target: base.ctx,
    surface: lit.surface,
    clear() {
      base.ctx.clearRect(0, 0, width, height)
      lit.ctx.clearRect(0, 0, width, height)
    },
    update(drawing, changed, strength) {
      put(half, base, 'copy', 1)
      put(quarter, half, 'copy', 1)
      put(eighth, quarter, 'copy', 1)
      put(quarterSum, quarter, 'copy', WEIGHTS[1])
      put(quarterSum, eighth, 'lighter', WEIGHTS[2])
      put(halfSum, half, 'copy', WEIGHTS[0])
      put(halfSum, quarterSum, 'lighter', 1)

      const reach = REACH * unit
      const x = Math.max(0, Math.floor(changed.x0 - reach))
      const y = Math.max(0, Math.floor(changed.y0 - reach))
      const w = Math.min(width, Math.ceil(changed.x1 + reach)) - x
      const h = Math.min(height, Math.ceil(changed.y1 + reach)) - y
      if (w <= 0 || h <= 0) return
      const { ctx } = lit
      ctx.save()
      ctx.beginPath()
      ctx.rect(x, y, w, h)
      ctx.clip()
      ctx.clearRect(x, y, w, h)
      ctx.globalAlpha = Math.min(1, strength)
      ctx.drawImage(halfSum.surface, 0, 0, width, height)
      ctx.globalAlpha = 1
      ctx.drawImage(drawing, x, y, w, h, x, y, w, h)
      ctx.restore()
    },
    dispose,
  }
}
