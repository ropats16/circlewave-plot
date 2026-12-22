import { createSurface, get2DContext, releaseSurface } from './surface'
import type { OffscreenSurface } from './surface'

/**
 * Convert the grayscale ghost's luminance to alpha: white lines on transparent,
 * whatever the source background, for a look to color (see `colorMask`).
 * Reads back every pixel: run it in the worker when possible. Null without canvas.
 */
export function ghostMask(ghost: ImageBitmap): OffscreenSurface | null {
  const w = Math.max(1, ghost.width)
  const h = Math.max(1, ghost.height)
  const surf = createSurface(w, h)
  const ctx = get2DContext(surf, { willReadFrequently: true })
  if (!surf || !ctx) {
    releaseSurface(surf)
    return null
  }
  ctx.drawImage(ghost, 0, 0, w, h)
  try {
    const img = ctx.getImageData(0, 0, w, h)
    const d = img.data
    let sum = 0
    for (let i = 0; i < d.length; i += 4) sum += d[i]
    const darkLines = sum / (d.length / 4) > 127 // light background => dark lines
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] / 255
      const a = darkLines ? 1 - lum : lum
      d[i] = d[i + 1] = d[i + 2] = 255
      d[i + 3] = Math.round(255 * Math.min(1, Math.max(0, (a - 0.08) / 0.92)))
    }
    ctx.putImageData(img, 0, 0)
  } catch {
    // getImageData unavailable (mock ctx): keep plain ghost
  }
  return surf
}

/** A mask at the given size in one color. */
export function colorMask(mask: CanvasImageSource, width: number, height: number, color: string): OffscreenSurface | null {
  const surface = createSurface(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)))
  const ctx = get2DContext(surface)
  if (!surface || !ctx) return null
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(mask, 0, 0, surface.width, surface.height)
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, surface.width, surface.height)
  return surface
}
