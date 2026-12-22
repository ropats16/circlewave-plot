import { describe, expect, it } from 'vitest'
import { equationLine, formatTerm } from './equation'

const all = () => true
const arm = (k: number, r: number, phase: number) => ({ k, r, phase })

describe('formatTerm', () => {
  it('writes amplitude to one decimal and phase to two', () => {
    expect(formatTerm(arm(3, 0.05149, 2.198), 100)).toBe('5.1 cos(3t + 2.20)')
  })
  it('leaves out the 1 of the first harmonic', () => {
    expect(formatTerm(arm(1, 0.214, 1.3), 100)).toBe('21.4 cos(t + 1.30)')
  })
  it('uses a true minus sign', () => {
    expect(formatTerm(arm(2, 0.082, -0.41), 100)).toBe('8.2 cos(2t \u2212 0.41)')
  })
  it('leaves out a phase that rounds to zero, from either side', () => {
    for (const phase of [0, -0, 0.004, -0.004, 2 * Math.PI]) expect(formatTerm(arm(2, 0.1, phase), 100)).toBe('10.0 cos(2t)')
  })
  it('keeps the phase within half a turn', () => {
    expect(formatTerm(arm(1, 0.1, Math.PI + 1), 100)).toBe('10.0 cos(t \u2212 2.14)')
  })
  it('drops amplitudes that round to zero', () => {
    expect(formatTerm(arm(4, 0.0004, 1), 100)).toBeNull()
    expect(formatTerm(arm(4, 0.0006, 1), 100)).toBe('0.1 cos(4t + 1.00)')
  })
})

describe('equationLine', () => {
  const arms = [arm(1, 0.214, 1.3), arm(2, 0, 0), arm(3, 0.051, 2.2)]

  it('shows one term for one circle', () => {
    expect(equationLine('x', arms.slice(0, 1), 1, 100, all)).toBe('x(t) = 21.4 cos(t + 1.30)')
  })
  it('skips zero terms and stops without dots when nothing is left', () => {
    expect(equationLine('x', arms, 3, 100, all)).toBe('x(t) = 21.4 cos(t + 1.30) + 5.1 cos(3t + 2.20)')
  })
  it('ends in dots when terms do not fit or are not drawn as arms', () => {
    const short = equationLine('x', arms, 3, 100, (s) => s.length < 35)
    expect(short).toBe('x(t) = 21.4 cos(t + 1.30) + \u2026')
    expect(equationLine('x', arms, 500, 100, all)).toMatch(/2\.20\) \+ \u2026$/)
  })
  it('turns y the right way up', () => {
    expect(equationLine('y', [arm(1, 0.1, 0.5)], 1, 100, all)).toBe('y(t) = 10.0 cos(t \u2212 2.64)')
  })
  it('says 0 for an axis that never moves', () => {
    expect(equationLine('y', [arm(1, 0, 0)], 1, 100, all)).toBe('y(t) = 0')
    expect(equationLine('y', [arm(1, 0, 0)], 9, 100, all)).toBe('y(t) = \u2026')
  })
  it('plots back to the drawing', () => {
    const line = equationLine('x', [arm(1, 0.3, 1), arm(2, 0.1, -2)], 2, 100, all)
    const value = (t: number) => [...line.matchAll(/([\d.]+) cos\((\d*)t (.) ([\d.]+)\)/g)].reduce((s, [, a, k, sign, p]) => s + Number(a) * Math.cos(Number(k || 1) * t + (sign === '+' ? 1 : -1) * Number(p)), 0)
    for (const t of [0, 1, 4]) expect(value(t)).toBeCloseTo(30 * Math.cos(t + 1) + 10 * Math.cos(2 * t - 2), 5)
  })
})
