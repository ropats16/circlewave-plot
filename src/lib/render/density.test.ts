import { describe, expect, it } from 'vitest'
import type { PointPath } from '../types'
import { bloomStrength, lineWidth, strokeSpacing } from './density'

/** Horizontal strokes `gap` apart, each drawn out and back. */
function hatch(gap: number): PointPath {
  const pts: number[] = []
  for (let y = -0.4; y <= 0.4; y += gap) pts.push(-0.5, y, 0.5, y, -0.5, y)
  return { xy: Float32Array.from(pts), n: pts.length / 2 }
}

const SCALE = 850
const width = (p: PointPath) => lineWidth(strokeSpacing(p), SCALE, 1080, 11)

describe('line weight', () => {
  it('draws lone strokes at full weight, counting retraced ones once', () => {
    expect(width(hatch(0.2))).toBe(11)
    const twice = hatch(0.2)
    const xy = new Float32Array(twice.xy.length * 2)
    xy.set(twice.xy)
    xy.set(twice.xy, twice.xy.length)
    expect(width({ xy, n: twice.n * 2 })).toBe(11)
  })

  it('gets thinner as strokes get closer, always leaving gaps, down to a minimum', () => {
    const gaps = [0.03, 0.02, 0.012]
    const widths = gaps.map((g) => width(hatch(g)))
    for (let i = 0; i < gaps.length; i++) {
      expect(widths[i]).toBeLessThan(0.6 * gaps[i] * SCALE)
      if (i) expect(widths[i]).toBeLessThan(widths[i - 1])
    }
    expect(width(hatch(0.004))).toBeCloseTo(2.3)
  })

  it('looks the same in preview and export', () => {
    const s = strokeSpacing(hatch(0.02))
    expect(lineWidth(s, SCALE / 2, 540, 11) * 2).toBeCloseTo(lineWidth(s, SCALE, 1080, 11))
  })

  it('handles an empty path', () => {
    expect(width({ xy: new Float32Array(0), n: 0 })).toBe(11)
  })
})

describe('bloomStrength', () => {
  it('is full for open drawings and fades with coverage', () => {
    expect(bloomStrength(7, 0.058, SCALE)).toBe(1)
    const dense = bloomStrength(4, 0.012, SCALE)
    expect(dense).toBeGreaterThan(0)
    expect(dense).toBeLessThan(0.4)
  })
})
