import type { Point2D } from '../layout'
import type { Canvas2DContext } from '../surface'
import type { Look } from './look'
import { arms, circle, dot, eachCircle, grid, random, wire } from './look'

/** Stippled light around (cx, cy), thinning out with distance. `size`: speck px. */
function dust(ctx: Canvas2DContext, cx: number, cy: number, radius: number, count: number, size: number): void {
  const r = random(5)
  for (let i = 0; i < count; i++) {
    const a = r() * Math.PI * 2
    const q = r() ** 0.62 * radius * 1.75
    const near = Math.exp(-((q / radius) ** 2) * 1.5)
    if (r() > near * 0.95 + 0.03) continue
    ctx.fillStyle = `rgba(255,255,255,${(0.07 + r() * 0.34) * (0.25 + near * 0.75)})`
    ctx.fillRect(cx + Math.cos(a) * q, cy + Math.sin(a) * q * 1.05, size * (1.1 + r() * 1.5), size * (1.1 + r() * 1.5))
  }
}

function night(ctx: Canvas2DContext, w: number, h: number, at: Point2D, radius: number): void {
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, w, h)
  const g = ctx.createRadialGradient(at.x, at.y, 0, at.x, at.y, radius * 1.25)
  g.addColorStop(0, 'rgba(255,255,255,0.085)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, h)
}

/** Pure black and white: a white line that gives off light. */
export const glow: Look = {
  font: '"Instrument Sans", system-ui, sans-serif',
  text: '#fff',
  line: '#fff',
  lineWidth: 7.5,
  bloom: 1,
  previous: 0.1,
  original: { color: '#fff', opacity: 0.3 },
  textAt: 'row',

  backdrop(ctx, { width: w, height: h, unit, center }) {
    const k = unit / 1080
    night(ctx, w, h, center, 520 * k)
    grid(ctx, w, h, center, 62 * k, 'rgba(255,255,255,0.065)', 1.4 * k)
    ctx.strokeStyle = 'rgba(255,255,255,0.17)'
    ctx.lineWidth = 1.8 * k
    wire(ctx, { x: 0, y: center.y }, { x: w, y: center.y })
    wire(ctx, { x: center.x, y: 0 }, { x: center.x, y: h })
    dust(ctx, center.x, center.y, 520 * k, 15000, k)
  },

  page(ctx, w, h, focus) {
    const radius = Math.max(300, Math.min(w * 0.6, h * 0.52))
    night(ctx, w, h, focus, radius)
    dust(ctx, focus.x, focus.y, radius, Math.round((radius / 470) ** 2 * 9000), 1)
  },

  machine(ctx, { x, y, pen, unit }, alpha) {
    const k = unit / 1080
    ctx.strokeStyle = ctx.fillStyle = '#fff'
    for (const chain of [x, y]) {
      ctx.globalAlpha = alpha * 0.3
      ctx.lineWidth = 1.8 * k
      wire(ctx, chain.tip, pen)
      ctx.lineWidth = 1.9 * k
      eachCircle(chain, unit, (cx, cy, r) => {
        circle(ctx, cx, cy, r)
        ctx.globalAlpha = alpha * 0.055
        ctx.fill()
        ctx.globalAlpha = alpha * 0.5
        ctx.stroke()
      })
      ctx.globalAlpha = alpha * 0.75
      arms(ctx, chain, '#fff', 2.4 * k)
    }
    ctx.globalAlpha = alpha
    ctx.globalCompositeOperation = 'lighter'
    const g = ctx.createRadialGradient(pen.x, pen.y, 0, pen.x, pen.y, 120 * k)
    g.addColorStop(0, 'rgba(255,255,255,0.95)')
    g.addColorStop(0.1, 'rgba(255,255,255,0.55)')
    g.addColorStop(0.4, 'rgba(255,255,255,0.12)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    circle(ctx, pen.x, pen.y, 120 * k)
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'
    dot(ctx, pen, 12 * k, '#fff')
  },
}
