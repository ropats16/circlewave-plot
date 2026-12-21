import type { PointPath } from './types'

/**
 * Deterministic test/mock path: a rose-ish closed curve with sharp-ish detail,
 * normalized to the contract box. Lets render/export/UI work before trace lands.
 */
export function fixturePath(n = 262144): PointPath {
  const xy = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2
    const r = 0.3 + 0.12 * Math.cos(5 * t) + 0.04 * Math.sign(Math.sin(17 * t)) * Math.abs(Math.sin(17 * t)) ** 0.3
    xy[2 * i] = r * Math.cos(t) * 0.75
    xy[2 * i + 1] = r * Math.sin(t)
  }
  return { xy, n }
}

/** Unit circle radius 0.4 (analytic test). */
export function circlePath(n = 1024): PointPath {
  const xy = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2
    xy[2 * i] = 0.4 * Math.cos(t)
    xy[2 * i + 1] = 0.4 * Math.sin(t)
  }
  return { xy, n }
}
