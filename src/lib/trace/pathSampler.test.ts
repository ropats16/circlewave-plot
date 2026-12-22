import { describe, expect, it } from 'vitest'
import { flattenPath, polylineSampler } from './pathSampler'
import { splitSvgPathData } from './vector'

const sampler = (d: string) => polylineSampler(flattenPath(splitSvgPathData(d)[0].d, 1))

describe('polylineSampler', () => {
  it('gives the expected points along a closed path of lines', () => {
    const s = sampler('M10 10 h30 V50 l-30 0 Z')
    expect(s.length).toBe(140)
    const at = [0, 15, 30, 50, 70, 85, 100, 120, 140].map((d) => s.at(d))
    expect(at).toEqual([
      { x: 10, y: 10 }, { x: 25, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 30 }, { x: 40, y: 50 },
      { x: 25, y: 50 }, { x: 10, y: 50 }, { x: 10, y: 30 }, { x: 10, y: 10 },
    ])
  })

  it('skips zero-length segments and stops at both ends', () => {
    const s = sampler('M0 0L0 0L3 4L3 4L6 8')
    expect(s.length).toBe(10)
    expect(s.at(-1)).toEqual({ x: 0, y: 0 })
    expect(s.at(5)).toEqual({ x: 3, y: 4 })
    expect(s.at(99)).toEqual({ x: 6, y: 8 })
    expect(polylineSampler([]).length).toBe(0)
  })

  it('visits every vertex of a 10,000 point polyline in order', () => {
    const pts = Array.from({ length: 10000 }, (_, i) => [i, (i * 7919) % 100])
    const s = sampler(`M${pts.map((p) => p.join(' ')).join('L')}`)
    let along = 0
    pts.forEach(([x, y], i) => {
      if (i) along += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1])
      const p = s.at(along)
      if (Math.hypot(p.x - x, p.y - y) > 1e-6) expect.fail(`vertex ${i}`)
    })
    expect(s.length).toBeCloseTo(along, 6)
  })
})

describe('flattenPath', () => {
  const radii = (d: string, cx: number, cy: number) => {
    const p = flattenPath(d, 1)
    return Array.from({ length: p.length / 2 }, (_, i) => Math.hypot(p[2 * i] - cx, p[2 * i + 1] - cy))
  }

  it('follows arcs, choosing the right one of four', () => {
    for (const [large, sweep, cx, cy, length] of [
      [0, 1, 0, 0, 0.5], [1, 0, 0, 0, 1.5], [0, 0, 100, 100, 0.5], [1, 1, 100, 100, 1.5],
    ] as const) {
      // Quarter circles around (cx, cy), radius 100, between (100, 0) and (0, 100).
      const d = `M100 0 A100 100 0 ${large} ${sweep} 0 100`
      for (const r of radii(d, cx, cy)) expect(r).toBeCloseTo(100, 6)
      expect(sampler(d).length / (Math.PI * 100)).toBeCloseTo(length, 3)
    }
  })

  it('turns and enlarges ellipses as the spec says', () => {
    // Too small to reach: scaled up to a half ellipse, here turned upright.
    const p = flattenPath('M0 0 A10 5 90 0 1 0 40', 1)
    const xs = p.filter((_, i) => i % 2 === 0)
    expect(Math.max(...xs.map(Math.abs))).toBeCloseTo(10, 1)
    expect(p.slice(-2)).toEqual([0, 40])
  })

  it('mirrors control points for smooth curves', () => {
    expect(flattenPath('M0 0 C1 2 3 4 5 5 S8 8 10 10', 1)).toEqual(flattenPath('M0 0 C1 2 3 4 5 5 C7 6 8 8 10 10', 1))
    expect(flattenPath('M0 0 Q1 2 4 0 T8 0', 1)).toEqual(flattenPath('M0 0 Q1 2 4 0 Q7 -2 8 0', 1))
    // Nothing to mirror after a line.
    expect(flattenPath('M0 0 L4 0 T8 0', 1).filter((_, i) => i % 2).every((y) => y === 0)).toBe(true)
  })

  it('uses more vertices when drawn larger', () => {
    const d = 'M0 0 C0 10 10 10 10 0'
    expect(flattenPath(d, 100).length).toBeGreaterThan(3 * flattenPath(d, 1).length)
  })
})
