import type { Canvas2DContext } from '../surface'
import { createSurface, get2DContext, releaseSurface } from '../surface'
import type { Look } from './look'
import { arms, circle, dot, eachCircle, grid, random, wire } from './look'

const CHALK = '#eaf4fa'
const YELLOW = '#ffd66b'
const GRAIN_PX = 700

/** Paper grain over the whole canvas. `strength` 0..1. */
function grain(ctx: Canvas2DContext, w: number, h: number, strength: number): void {
  const tile = createSurface(GRAIN_PX, GRAIN_PX)
  const t = get2DContext(tile)
  if (tile && t) {
    const img = t.createImageData(GRAIN_PX, GRAIN_PX)
    const r = random(9)
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = img.data[i + 1] = img.data[i + 2] = r() * 255
      img.data[i + 3] = strength * 255
    }
    t.putImageData(img, 0, 0)
    ctx.save()
    ctx.globalCompositeOperation = 'soft-light'
    ctx.drawImage(tile, 0, 0, w, h)
    ctx.restore()
  }
  releaseSurface(tile)
}

/** A blue sheet with a thin frame, white lines and tick marks. */
export const blueprint: Look = {
  font: '"Barlow Condensed", system-ui, sans-serif',
  text: CHALK,
  line: '#fbfeff',
  lineWidth: 9.5,
  bloom: 0.22,
  previous: 0.16,
  original: { color: CHALK, opacity: 0.28 },
  textAt: 'row',

  backdrop(ctx, { width: w, height: h, unit, center }) {
    const k = unit / 1080
    ctx.fillStyle = '#194f97'
    ctx.fillRect(0, 0, w, h)
    const far = Math.max(w, h) * 0.625
    const g = ctx.createRadialGradient(w * 0.44, h * 0.43, 80 * k, w * 0.5, h * 0.5, far)
    g.addColorStop(0, 'rgba(64,134,200,0.5)')
    g.addColorStop(1, 'rgba(8,34,86,0.5)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)
    grid(ctx, w, h, center, 62 * k, 'rgba(220,238,250,0.1)', 1.4 * k)
    grain(ctx, w, h, 0.3)
    ctx.strokeStyle = 'rgba(234,244,250,0.8)'
    ctx.lineWidth = 2.4 * k
    ctx.strokeRect(44 * k, 44 * k, w - 88 * k, h - 88 * k)
  },

  page(ctx, w, h) {
    ctx.fillStyle = '#174a8e'
    ctx.fillRect(0, 0, w, h)
    grain(ctx, Math.max(w, 1050), Math.max(h, 1050), 0.24)
  },

  machine(ctx, { x, y, pen, unit }, alpha) {
    const k = unit / 1080
    ctx.globalAlpha = alpha * 0.62
    for (const chain of [x, y]) {
      ctx.strokeStyle = CHALK
      eachCircle(chain, unit, (cx, cy, r) => {
        ctx.lineWidth = 2.2 * k
        circle(ctx, cx, cy, r)
        ctx.stroke()
        if (r <= 60 * k) return
        ctx.lineWidth = 1.6 * k
        // One stroke per tick: a single path of all ticks is far slower on the GPU.
        for (let i = 0; i < 36; i++) {
          const c = Math.cos((i * Math.PI) / 18)
          const s = Math.sin((i * Math.PI) / 18)
          wire(ctx, { x: cx + c * r, y: cy + s * r }, { x: cx + c * r * 0.94, y: cy + s * r * 0.94 })
        }
      })
      arms(ctx, chain, CHALK, 2.6 * k)
      ctx.setLineDash([12 * k, 10 * k])
      ctx.lineWidth = 2 * k
      wire(ctx, chain.tip, pen)
      ctx.setLineDash([])
    }
    ctx.globalAlpha = alpha
    ctx.strokeStyle = YELLOW
    ctx.lineWidth = 3.4 * k
    circle(ctx, pen.x, pen.y, 19 * k)
    ctx.stroke()
    dot(ctx, pen, 7 * k, YELLOW)
  },
}
