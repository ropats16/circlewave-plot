import type { Look } from './look'
import { arms, circle, dot, eachCircle, grid, wire } from './look'

const PAPER = '#fcfdfb'
const RED = '#ff4b2b'
const ARM = '#4d5f59'

/** White graph paper, one black line, a red pen read off on both axes. */
export const graph: Look = {
  font: '"Instrument Sans", system-ui, sans-serif',
  text: '#111614',
  line: '#111614',
  lineWidth: 10.5,
  bloom: 0,
  previous: 0.1,
  original: { color: '#111614', opacity: 0.2 },
  textAt: 'row',

  backdrop(ctx, { width: w, height: h, unit, center }) {
    const k = unit / 1080
    ctx.fillStyle = PAPER
    ctx.fillRect(0, 0, w, h)
    grid(ctx, w, h, center, 62 * k, '#dfe9e6', 1.6 * k)
    ctx.strokeStyle = '#aebfba'
    ctx.lineWidth = 2.4 * k
    wire(ctx, { x: 0, y: center.y }, { x: w, y: center.y })
    const reach = 500 * k
    wire(ctx, { x: center.x, y: Math.max(0, center.y - reach) }, { x: center.x, y: Math.min(h - 215 * k, center.y + reach) })
  },

  page(ctx, w, h) {
    ctx.fillStyle = '#f3f6f4'
    ctx.fillRect(0, 0, w, h)
  },

  machine(ctx, { x, y, pen, center, unit }, alpha) {
    const k = unit / 1080
    ctx.globalAlpha = alpha
    for (const chain of [x, y]) {
      ctx.strokeStyle = '#8fa19b'
      ctx.lineWidth = 2.2 * k
      eachCircle(chain, unit, (cx, cy, r) => {
        circle(ctx, cx, cy, r)
        ctx.stroke()
      })
      arms(ctx, chain, ARM, 2.8 * k)
      dot(ctx, chain.tip, 6 * k, ARM)
    }
    const feet = [{ x: pen.x, y: center.y }, { x: center.x, y: pen.y }]
    ctx.strokeStyle = RED
    ctx.lineWidth = 2.6 * k
    ctx.setLineDash([11 * k, 10 * k])
    for (const foot of feet) wire(ctx, pen, foot)
    ctx.setLineDash([])
    ctx.lineWidth = 3.4 * k
    for (const foot of feet) {
      dot(ctx, foot, 8 * k, PAPER)
      ctx.stroke()
    }
    dot(ctx, pen, 16 * k, RED)
  },
}
