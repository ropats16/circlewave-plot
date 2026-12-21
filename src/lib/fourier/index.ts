import type { Epicycle, PointPath, Spectrum } from '../types'

/** OWNER: fourier issue. */
export function analyze(_path: PointPath): Spectrum {
  throw new Error('fourier.analyze: not implemented')
}

/** Truncated reconstruction using harmonics 0..k, sampled at outSamples (power of 2). */
export function reconstruct(_s: Spectrum, _k: number, _outSamples: number): PointPath {
  throw new Error('fourier.reconstruct: not implemented')
}

/** Arms for drawing, k ascending, k = 1..min(k, maxArms). */
export function epicycles(_s: Spectrum, _axis: 'x' | 'y', _k: number, _maxArms: number): Epicycle[] {
  throw new Error('fourier.epicycles: not implemented')
}
