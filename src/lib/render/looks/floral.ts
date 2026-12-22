import type { Canvas2DContext } from '../surface'
import { createSurface, get2DContext, releaseSurface } from '../surface'
import type { Look } from './look'
import { arms, circle, dot, eachCircle, random, wire } from './look'

const TAU = Math.PI * 2
const PINK = '#f6a5b8'
const PEACH = '#f9c39a'
const LILAC = '#c9b2ee'
const LEAF = '#a5c4ae70'
const LEAF_PALE = '#b2ccb870'
const AMBER = '#e0a640'
const BROWN = '#c98436'

type Random = () => number

function leaf(ctx: Canvas2DContext, x: number, y: number, angle: number, l: number, w: number): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(angle)
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.bezierCurveTo(l * 0.25, -w, l * 0.75, -w * 0.8, l, 0)
  ctx.bezierCurveTo(l * 0.75, w * 0.7, l * 0.25, w, 0, 0)
  ctx.fill()
  ctx.restore()
}

function stem(ctx: Canvas2DContext, x: number, y: number, angle: number, length: number, bend: number, color: string, r: Random, size: number): void {
  const n = 11
  ctx.strokeStyle = ctx.fillStyle = color
  ctx.lineCap = 'round'
  for (let i = 0; i < n; i++) {
    angle += bend
    const nx = x + (Math.cos(angle) * length) / n
    const ny = y + (Math.sin(angle) * length) / n
    ctx.lineWidth = size * 0.035 * (1 - (i / n) * 0.6)
    wire(ctx, { x, y }, { x: nx, y: ny })
    x = nx
    y = ny
    if (i > 1) {
      const s = size * (1 - i / (n * 1.6))
      leaf(ctx, x, y, angle + (i % 2 ? 1 : -1) * (0.65 + r() * 0.3), s, s * 0.22)
    }
  }
}

function flower(ctx: Canvas2DContext, x: number, y: number, radius: number, color: string, petals: number, turn: number, core: string, r: Random): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(turn)
  ctx.scale(1, 0.9)
  for (let i = 0; i < petals; i++) {
    ctx.save()
    ctx.rotate((i * TAU) / petals + (r() - 0.5) * 0.14)
    const l = radius * (0.9 + r() * 0.16)
    const w = radius * (2.05 / petals)
    const g = ctx.createLinearGradient(0, 0, l, 0)
    g.addColorStop(0, color + 'f0')
    g.addColorStop(0.35, color + 'a8')
    g.addColorStop(1, color + '5c')
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.bezierCurveTo(l * 0.18, -w * 0.75, l * 0.72, -w * 1.05, l * 0.96, -w * 0.3)
    ctx.quadraticCurveTo(l * 0.9, 0, l * 0.99, w * 0.24)
    ctx.bezierCurveTo(l * 0.72, w * 1.05, l * 0.18, w * 0.75, 0, 0)
    ctx.fill()
    ctx.strokeStyle = color + '66'
    ctx.lineWidth = radius * 0.008
    for (const v of [-0.09, 0, 0.09]) {
      ctx.beginPath()
      ctx.moveTo(l * 0.16, 0)
      ctx.quadraticCurveTo(l * 0.5, radius * v * 0.7, l * 0.84, radius * v * 1.5)
      ctx.stroke()
    }
    ctx.restore()
  }
  for (let i = 0; i < 26; i++) {
    const a = r() * TAU
    const q = Math.sqrt(r()) * radius * 0.15
    dot(ctx, { x: Math.cos(a) * q, y: Math.sin(a) * q }, radius * 0.022, core + 'd0')
  }
  ctx.restore()
}

/** A spray in the top right corner and one in the bottom left; `u` sets their size. */
function sprays(ctx: Canvas2DContext, w: number, h: number, u: number): void {
  const r = random(12)
  stem(ctx, w + u * 0.03, u * 0.2, 2.75, u * 0.62, 0.035, LEAF, r, u * 0.17)
  stem(ctx, w - u * 0.12, -u * 0.04, 1.95, u * 0.46, -0.05, LEAF_PALE, r, u * 0.14)
  flower(ctx, w - u * 0.05, u * 0.07, u * 0.235, PINK, 8, 0.3, AMBER, r)
  flower(ctx, w - u * 0.31, -u * 0.035, u * 0.15, LILAC, 8, 0.9, AMBER, r)
  flower(ctx, w - u * 0.005, u * 0.36, u * 0.12, PEACH, 7, 0.1, BROWN, r)
  stem(ctx, -u * 0.03, h - u * 0.24, -0.5, u * 0.56, 0.03, LEAF, r, u * 0.17)
  stem(ctx, u * 0.2, h + u * 0.04, -1.1, u * 0.36, -0.05, LEAF_PALE, r, u * 0.13)
  flower(ctx, u * 0.03, h - u * 0.07, u * 0.225, PEACH, 8, 0.6, BROWN, r)
  flower(ctx, u * 0.29, h + u * 0.045, u * 0.145, PINK, 8, 0.2, AMBER, r)
  flower(ctx, -u * 0.015, h - u * 0.36, u * 0.115, LILAC, 7, 0.5, AMBER, r)
}

/** Pixels per `u` the flowers are painted at. Enlarging them again is what makes
 *  them soft (`ctx.filter` is missing in older Safari). */
const SOFT_PX = 230

function garden(ctx: Canvas2DContext, w: number, h: number, u: number): void {
  const g = ctx.createLinearGradient(0, 0, w * 0.5, h)
  g.addColorStop(0, '#fbfaf8')
  g.addColorStop(1, '#eff4f0')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, h)
  // Paint at twice the soft size and halve it, so edges are smooth, not stepped.
  const s = Math.min(1, SOFT_PX / u)
  const sw = Math.max(1, Math.round(w * s))
  const sh = Math.max(1, Math.round(h * s))
  const fine = createSurface(sw * 2, sh * 2)
  const soft = createSurface(sw, sh)
  const f = get2DContext(fine)
  const c = get2DContext(soft)
  if (fine && soft && f && c) {
    f.scale((sw * 2) / w, (sh * 2) / h)
    sprays(f, w, h, u)
    c.imageSmoothingQuality = 'high'
    c.drawImage(fine, 0, 0, sw, sh)
    ctx.save()
    ctx.imageSmoothingQuality = 'high'
    ctx.globalAlpha = 0.72
    ctx.drawImage(soft, 0, 0, w, h)
    ctx.restore()
  }
  releaseSurface(fine)
  releaseSurface(soft)
}

/** Soft flowers in two corners, whitish see-through discs, a navy line. */
export const floral: Look = {
  font: 'Outfit, system-ui, sans-serif',
  text: '#17284a',
  line: '#17284a',
  lineWidth: 11,
  bloom: 0,
  previous: 0.13,
  original: { color: '#17284a', opacity: 0.22 },
  textAt: 'corner',

  backdrop(ctx, { width, height, unit }) {
    garden(ctx, width, height, unit)
  },

  page(ctx, w, h) {
    garden(ctx, w, h, Math.min(w, h) * (w > h ? 0.86 : 0.8))
  },

  machine(ctx, { x, y, pen, unit }, alpha) {
    const k = unit / 1080
    ctx.globalAlpha = alpha
    for (const chain of [x, y]) {
      ctx.strokeStyle = 'rgba(70,90,110,0.34)'
      ctx.lineWidth = 2 * k
      wire(ctx, chain.tip, pen)
      eachCircle(chain, unit, (cx, cy, r) => {
        const d = 4 * k + r * 0.07
        dot(ctx, { x: cx + d, y: cy + d * 1.3 }, r, 'rgba(70,90,110,0.09)')
        const g = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.4, 0, cx, cy, r)
        g.addColorStop(0, 'rgba(255,255,255,0.82)')
        g.addColorStop(1, 'rgba(240,244,247,0.5)')
        ctx.fillStyle = g
        circle(ctx, cx, cy, r)
        ctx.fill()
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 2.6 * k
        circle(ctx, cx, cy, r - k)
        ctx.stroke()
        ctx.strokeStyle = 'rgba(70,90,110,0.34)'
        ctx.lineWidth = 1.4 * k
        circle(ctx, cx, cy, r + k)
        ctx.stroke()
      })
      arms(ctx, chain, 'rgba(70,90,110,0.6)', 2.6 * k)
      dot(ctx, chain.origin, 5 * k, 'rgba(70,90,110,0.8)')
    }
    dot(ctx, { x: pen.x + 4 * k, y: pen.y + 6 * k }, 15 * k, 'rgba(70,90,110,0.25)')
    dot(ctx, pen, 15 * k, '#ef4f73')
  },
}
