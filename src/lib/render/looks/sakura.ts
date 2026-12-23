import { textStrip } from '../layout'
import type { Canvas2DContext } from '../surface'
import { createSurface, get2DContext, releaseSurface } from '../surface'
import type { Look } from './look'
import { arms, circle, dot, eachCircle, random, wire } from './look'

const TAU = Math.PI * 2
const BARK = '#6d5058'

type Random = () => number

/** One petal from (0, 0) along +x, with the notch of a cherry petal at its end. */
function petal(ctx: Canvas2DContext, l: number, w: number, top: string, base: string): void {
  const g = ctx.createLinearGradient(0, 0, l, 0)
  g.addColorStop(0, base)
  g.addColorStop(0.3, top)
  g.addColorStop(1, '#fff3f6')
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.bezierCurveTo(l * 0.22, -w * 0.62, l * 0.7, -w * 0.78, l * 0.96, -w * 0.2)
  ctx.quadraticCurveTo(l * 0.93, -w * 0.05, l * 0.86, 0)
  ctx.quadraticCurveTo(l * 0.93, w * 0.05, l * 0.96, w * 0.2)
  ctx.bezierCurveTo(l * 0.7, w * 0.78, l * 0.22, w * 0.62, 0, 0)
  ctx.fill()
  ctx.strokeStyle = 'rgba(226,128,158,0.35)'
  ctx.lineWidth = l * 0.012
  ctx.stroke()
  ctx.strokeStyle = 'rgba(226,128,158,0.2)'
  for (const vein of [-0.16, 0, 0.16]) {
    ctx.beginPath()
    ctx.moveTo(l * 0.14, 0)
    ctx.quadraticCurveTo(l * 0.45, w * vein, l * 0.76, w * vein * 1.5)
    ctx.stroke()
  }
}

/** An open flower, seen slightly from the side. */
function blossom(ctx: Canvas2DContext, x: number, y: number, radius: number, r: Random): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(r() * TAU)
  ctx.scale(1, 0.72 + r() * 0.28)
  const [top, base] = r() > 0.6 ? ['#f7bccd', '#e8849f'] : ['#fad0dc', '#ef9bb3']
  for (let i = 0; i < 5; i++) {
    ctx.save()
    ctx.rotate((i * TAU) / 5 + (r() - 0.5) * 0.1)
    petal(ctx, radius * (0.94 + r() * 0.1), radius * 0.62, top, base)
    ctx.restore()
  }
  ctx.lineCap = 'round'
  for (let i = 0; i < 13; i++) {
    const a = (i * TAU) / 13 + r() * 0.2
    const l = radius * (0.24 + r() * 0.15)
    const tip = { x: Math.cos(a) * l, y: Math.sin(a) * l }
    ctx.strokeStyle = '#d9607f'
    ctx.lineWidth = radius * 0.014
    wire(ctx, { x: 0, y: 0 }, tip)
    dot(ctx, tip, radius * 0.026, '#e9b04c')
  }
  dot(ctx, { x: 0, y: 0 }, radius * 0.05, '#cf4f72')
  ctx.restore()
}

function bud(ctx: Canvas2DContext, x: number, y: number, s: number, angle: number): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(angle)
  ctx.scale(2, 1)
  dot(ctx, { x: s * 0.1, y: 0 }, s * 0.16, '#a8596a')
  ctx.scale(0.5, 1)
  ctx.fillStyle = '#f0a0b7'
  ctx.beginPath()
  ctx.moveTo(s * 0.3, -s * 0.17)
  ctx.quadraticCurveTo(s * 1.02, -s * 0.36, s * 1.15, 0)
  ctx.quadraticCurveTo(s * 1.02, s * 0.36, s * 0.3, s * 0.17)
  ctx.fill()
  ctx.fillStyle = '#f9ccd9'
  ctx.beginPath()
  ctx.moveTo(s * 0.4, -s * 0.06)
  ctx.quadraticCurveTo(s * 0.9, -s * 0.3, s * 1.1, -s * 0.02)
  ctx.quadraticCurveTo(s * 0.8, s * 0.08, s * 0.4, -s * 0.06)
  ctx.fill()
  ctx.restore()
}

/** A place on a branch where something may grow. */
interface Node {
  x: number
  y: number
  angle: number
  /** Forks still allowed: highest on the trunk. */
  depth: number
  /** 0..1 along its branch. */
  along: number
}

const FORKS = 2

/** An angular, tapering, forking branch. Returns the places to grow blossoms. */
function branch(ctx: Canvas2DContext, x: number, y: number, angle: number, length: number, width: number, depth: number, r: Random): Node[] {
  const n = 6
  const nodes: Node[] = []
  for (let i = 0; i < n; i++) {
    angle += (r() - 0.5) * 0.46 + (i % 2 ? 0.09 : -0.09)
    const step = (length / n) * (0.8 + r() * 0.4)
    const nx = x + Math.cos(angle) * step
    const ny = y + Math.sin(angle) * step
    const from = (width * (1 - (i / n) * 0.72)) / 2
    const to = (width * (1 - ((i + 1) / n) * 0.72)) / 2
    const [ax, ay] = [-Math.sin(angle), Math.cos(angle)]
    ctx.fillStyle = BARK
    ctx.beginPath()
    ctx.moveTo(x + ax * from, y + ay * from)
    ctx.lineTo(nx + ax * to, ny + ay * to)
    ctx.arc(nx, ny, to, angle + Math.PI / 2, angle - Math.PI / 2, true)
    ctx.lineTo(x - ax * from, y - ay * from)
    ctx.arc(x, y, from, angle - Math.PI / 2, angle + Math.PI / 2, true)
    ctx.fill()
    x = nx
    y = ny
    if (depth > 0 && i > 0 && r() < 0.72) {
      const turn = (r() < 0.5 ? -1 : 1) * (0.55 + r() * 0.45)
      nodes.push(...branch(ctx, x, y, angle + turn, length * (0.36 + r() * 0.2), to * 2 * 0.62, depth - 1, r))
    }
    nodes.push({ x, y, angle, depth, along: i / n })
  }
  return nodes
}

interface Tree {
  x: number
  y: number
  angle: number
  length: number
  width: number
  seed: number
  /** Share of places that carry blossoms rather than a bud. */
  bloom: number
  /** Largest blossom radius is 1.2 times this. */
  blossom: number
}

function tree(ctx: Canvas2DContext, t: Tree): void {
  const r = random(t.seed)
  const blossoms: { x: number; y: number; radius: number }[] = []
  for (const node of branch(ctx, t.x, t.y, t.angle, t.length, t.width, FORKS, r)) {
    if (node.depth === FORKS && node.along < 0.25) continue // bare trunk
    const count = r() < t.bloom ? 1 + Math.floor(r() * 2.4) : 0
    for (let i = 0; i < count; i++) {
      const radius = t.blossom * (0.6 + r() * 0.6)
      const x = node.x + (r() - 0.5) * radius * 1.5
      const y = node.y + (r() - 0.5) * radius * 1.5
      if (blossoms.every((b) => Math.hypot(b.x - x, b.y - y) >= (b.radius + radius) * 0.62)) blossoms.push({ x, y, radius })
    }
    if (!count && r() < 0.75) bud(ctx, node.x, node.y, t.blossom * 0.55, node.angle + (r() - 0.5) * 1.4)
  }
  blossoms.sort((a, b) => a.radius - b.radius)
  for (const b of blossoms) blossom(ctx, b.x, b.y, b.radius, r)
}

/** Pale paper with a branch from the top right and one from the bottom left.
 *  `u` sets their size, `opacity` how much they stand out, `lift` how far the lower
 *  one starts above the bottom edge, `top` the size of the upper one. */
function grove(ctx: Canvas2DContext, w: number, h: number, u: number, opacity: number, lift = u * 0.05, top = u): void {
  const g = ctx.createLinearGradient(0, 0, w * 0.3, h)
  g.addColorStop(0, '#fdfafa')
  g.addColorStop(1, '#f6eff1')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, h)
  // On a layer of its own, so overlapping parts do not show through each other.
  const { a, d } = typeof ctx.getTransform === 'function' ? ctx.getTransform() : { a: 1, d: 1 }
  const layer = createSurface(Math.ceil(w * a), Math.ceil(h * d))
  const l = get2DContext(layer)
  if (layer && l) {
    l.scale(a, d)
    tree(l, { x: w + top * 0.03, y: top * 0.03, angle: 2.62, length: top * 0.7, width: top * 0.026, seed: 41, bloom: 0.66, blossom: top * 0.052 })
    tree(l, { x: -u * 0.03, y: h - lift, angle: -0.42, length: u * 0.5, width: u * 0.021, seed: 12, bloom: 0.62, blossom: u * 0.047 })
    ctx.save()
    ctx.globalAlpha = opacity
    ctx.drawImage(layer, 0, 0, w, h)
    ctx.restore()
  }
  releaseSurface(layer)
}

const PETALS = 9
/** Distance from the drawing over which a petal fades away, in units. */
const PETAL_FADE = 0.1

/** Cherry blossom in two corners, whitish see-through discs, a navy line. */
export const sakura: Look = {
  font: 'Outfit, system-ui, sans-serif',
  text: '#17284a',
  line: '#17284a',
  lineWidth: 11,
  bloom: 0,
  previous: 0.13,
  original: { color: '#17284a', opacity: 0.22 },
  equationWidth: 0.69, // short of the blossoms

  backdrop(ctx, { width, height, unit }) {
    // A square leaves the least room around the drawing. Lower branch above the count,
    // upper one small enough to leave the equation clear.
    const square = Math.max(width, height) < unit * 1.2
    const size = unit * (square ? 0.33 : 0.37)
    grove(ctx, width, height, size, 0.38, unit * 0.19, size * 0.84)
  },

  // A few petals falling around the drawing, never across it or the text.
  drift(ctx, { width, height, unit, drawRect }, time) {
    const r = random(77)
    const right = drawRect.x + drawRect.width
    const bottom = drawRect.y + drawRect.height
    const text = height - textStrip({ width, height, unit })
    for (let i = 0; i < PETALS; i++) {
      const [start, speed, phase, size, from, spin, strength] = [r() * 1.3, 0.022 + r() * 0.02, r() * TAU, 0.01 + r() * 0.009, r(), 0.3 + r() * 0.4, 0.45 + r() * 0.3]
      const fall = ((from + time * speed) % 1.15) - 0.07
      const x = (start - (fall + 0.07) * 0.45 + 0.018 * Math.sin(time * 0.8 + phase)) * width
      const y = fall * height
      const away = Math.hypot(Math.max(drawRect.x - x, 0, x - right), Math.max(drawRect.y - y, 0, y - bottom))
      const alpha = strength * Math.min(1, away / (PETAL_FADE * unit), Math.max(0, text - y) / (PETAL_FADE * unit))
      if (alpha <= 0.01) continue
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(phase + time * spin)
      ctx.scale(1, 0.45 + 0.5 * Math.abs(Math.sin(time * 0.6 + phase)))
      ctx.globalAlpha = alpha
      petal(ctx, size * unit * 1.7, size * unit * 1.15, '#f7bccd', '#ec8fa9')
      ctx.restore()
    }
  },

  page(ctx, w, h, _focus, free = w) {
    // Small enough to stay beside the controls, not behind their words: the upper
    // branch reaches 0.86 of its size to the left.
    const u = Math.min(w, h) * 0.47
    grove(ctx, w, h, u, 0.62, u * 0.05, Math.min(u, free / 0.9))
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
