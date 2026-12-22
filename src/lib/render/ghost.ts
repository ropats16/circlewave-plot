import { createSurface, get2DContext, releaseSurface } from './surface'
import type { OffscreenSurface } from './surface'

function parseHexColor(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return [154, 154, 154]
  const v = parseInt(m[1], 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/**
 * Convert the grayscale ghost's luminance to alpha, so its lines render as faint
 * theme-colored strokes on the dark background whatever the source background.
 * Reads back every pixel: run it in the worker when possible. Null without canvas.
 */
export function tintGhost(ghost: ImageBitmap, color: string): OffscreenSurface | null {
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
    const [tr, tg, tb] = parseHexColor(color)
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] / 255
      const a = darkLines ? 1 - lum : lum
      d[i] = tr
      d[i + 1] = tg
      d[i + 2] = tb
      d[i + 3] = Math.round(255 * Math.min(1, Math.max(0, (a - 0.08) / 0.92)))
    }
    ctx.putImageData(img, 0, 0)
  } catch {
    // getImageData unavailable (mock ctx): keep plain ghost
  }
  return surf
}
