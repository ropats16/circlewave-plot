import { describe, expect, it } from 'vitest'
import { DEFAULT_TRACE_OPTIONS, type TraceOptions } from '../types'
import { joinStrokes } from './joins'
import { elongation, photoLines } from './photo'
import { traceGrayscale } from './pipeline'
import { flattenAlpha } from './preprocess'
import { chooseRoute, fitGround, levelGround } from './route'
import { isUseBomb, readHeader } from './source'

const opts = (o: Partial<TraceOptions> = {}): TraceOptions => ({ ...DEFAULT_TRACE_OPTIONS, sampleCount: 1024, ...o })

/** RGBA picture from a colour per pixel. */
function paint(w: number, h: number, colour: (x: number, y: number) => number[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = colour(x, y)
      out.set([r, g, b, a], 4 * (y * w + x))
    }
  }
  return out
}
const grey = (rgba: Uint8ClampedArray): Uint8Array =>
  Uint8Array.from({ length: rgba.length / 4 }, (_, i) => (54 * rgba[4 * i] + 183 * rgba[4 * i + 1] + 19 * rgba[4 * i + 2] + 128) >> 8)

/** Repeatable noise, 0..1. */
function noise(seed = 1): () => number {
  let s = seed
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

const W = 300
const disc = (x: number, y: number, r = 80): boolean => Math.hypot(x - 150, y - 150) < r
const ring = (x: number, y: number, width = 4): boolean => Math.abs(Math.hypot(x - 150, y - 150) - 80) < width / 2

function lines(rgba: Uint8ClampedArray, w = W, h = W, threshold = 0.5) {
  return photoLines({ data: rgba, channels: 4, width: w, height: h }, threshold, false, 1600)
}
/** Drawn pixels, in source coordinates. */
function drawn(l: ReturnType<typeof photoLines>): [number, number][] {
  const out: [number, number][] = []
  l.skeleton.forEach((v, i) => v && out.push([((i % l.width) + 0.5) * l.scale, (Math.floor(i / l.width) + 0.5) * l.scale]))
  return out
}

describe('photoLines', () => {
  it('outlines a shape that differs from its surroundings only in colour', () => {
    // Same lightness, pink on green.
    const pts = drawn(lines(paint(W, W, (x, y) => (disc(x, y) ? [220, 110, 150] : [110, 158, 100]))))
    expect(pts.length).toBeGreaterThan(300)
    for (const [x, y] of pts) expect(Math.abs(Math.hypot(x - 150, y - 150) - 80)).toBeLessThan(6)
  })

  it('draws a thin stroke once, not both of its sides', () => {
    const l = lines(paint(2 * W, 2 * W, (x, y) => (ring(x / 2, y / 2, 1.5) ? [40, 40, 40] : [190, 180, 170])), 2 * W, 2 * W)
    const around = (2 * Math.PI * 160) / l.scale
    const n = drawn(l).length
    expect(n).toBeGreaterThan(around * 0.75)
    expect(n).toBeLessThan(around * 1.35)
  })

  it('keeps the subject and leaves out the grass around it', () => {
    const r = noise()
    const pts = drawn(lines(paint(W, W, (x, y) => {
      if (disc(x, y)) return [225, 190, 140]
      const v = 40 + 110 * r()
      return [v * 0.7, v, v * 0.4]
    })))
    const near = pts.filter(([x, y]) => Math.abs(Math.hypot(x - 150, y - 150) - 80) < 12).length
    expect(near).toBeGreaterThan(300)
    expect(near / pts.length).toBeGreaterThan(0.6)
  })

  it('does not trace the frame around a picture', () => {
    const l = lines(paint(W, W, (x, y) => {
      if (x < 9 || y < 9 || x >= W - 9 || y >= W - 9) return [5, 5, 5]
      return disc(x, y) ? [90, 60, 50] : [200, 190, 160]
    }))
    for (const [x, y] of drawn(l)) expect(Math.min(x, y, W - x, W - y)).toBeGreaterThan(12)
  })

  it('finds lines in a very dark photo', () => {
    expect(drawn(lines(paint(W, W, (x, y) => (disc(x, y) ? [30, 26, 24] : [8, 8, 10])))).length).toBeGreaterThan(300)
  })

  it('draws more with a lower threshold', () => {
    const r = noise(7)
    const blobs = Array.from({ length: 40 }, () => [r() * W, r() * W, 6 + r() * 20, 60 + r() * 150])
    const pic = paint(W, W, (x, y) => {
      const b = blobs.find(([cx, cy, s]) => Math.hypot(x - cx, y - cy) < s)
      const v = b ? b[3] : 150
      return [v, v, v]
    })
    expect(drawn(lines(pic, W, W, 0.2)).length).toBeGreaterThan(1.2 * drawn(lines(pic, W, W, 0.8)).length)
  })

  it('takes any size and shape', () => {
    for (const [w, h] of [[1, 1], [2, 9], [20, 20], [900, 12]]) {
      expect(() => lines(paint(w, h, (x) => (x < w / 2 ? [0, 0, 0] : [255, 255, 255])), w, h)).not.toThrow()
    }
    expect(elongation(1600, 1200)).toBe(1)
    expect(elongation(20000, 200)).toBe(2.5)
  })
})

describe('joinStrokes', () => {
  const w = 60
  const h = 30
  const setup = (cells: [number, number][]) => {
    const mask = new Uint8Array(w * h)
    const worth = new Float32Array(w * h)
    for (const [x, y] of cells) {
      mask[y * w + x] = 1
      worth[y * w + x] = 2
    }
    return { mask, worth, support: new Float32Array(w * h) }
  }
  const row = (x0: number, x1: number, y: number): [number, number][] => Array.from({ length: x1 - x0 }, (_, i) => [x0 + i, y])
  const pieces = (mask: Uint8Array): number => {
    const todo = new Set<number>()
    mask.forEach((v, i) => v && todo.add(i))
    let n = 0
    while (todo.size) {
      n++
      const stack = [[...todo][0]]
      todo.delete(stack[0])
      while (stack.length) {
        const i = stack.pop()!
        for (const d of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]) if (todo.delete(i + d)) stack.push(i + d)
      }
    }
    return n
  }

  it('connects neighbours into one piece', () => {
    const s = setup([...row(5, 25, 10), ...row(30, 55, 10)])
    const shown = joinStrokes(s.mask, w, h, { ...s, price: 1 })
    expect(pieces(s.mask)).toBe(1)
    expect(shown).toBeCloseTo(5, 0)
  })

  it('leaves out a speck that is not worth its join', () => {
    const s = setup([...row(5, 30, 5), ...row(50, 52, 25)])
    joinStrokes(s.mask, w, h, { ...s, price: 1 })
    expect(s.mask[25 * w + 50]).toBe(0)
    expect(s.mask[5 * w + 10]).toBe(1)
  })

  it('follows a visible edge instead of cutting across', () => {
    const s = setup([...row(5, 20, 5), ...row(40, 55, 5)])
    const detour = [...Array.from({ length: 6 }, (_, i): [number, number] => [20, 5 + i]), ...row(20, 41, 10), ...Array.from({ length: 6 }, (_, i): [number, number] => [40, 5 + i])]
    for (const [x, y] of detour) s.support[y * w + x] = 1
    const shown = joinStrokes(s.mask, w, h, { ...s, price: 1 })
    expect(shown).toBeLessThan(2)
    expect(s.mask[10 * w + 30]).toBe(1)
    expect(s.mask[5 * w + 30]).toBe(0)
  })
})

describe('chooseRoute', () => {
  const route = (rgba: Uint8ClampedArray) => chooseRoute(grey(rgba), W, W, 'auto', false, rgba)

  it('sends a sketch on unevenly lit paper to line art, and levels it', () => {
    const r = noise()
    const pic = paint(W, W, (x, y) => {
      const light = 1 - 0.5 * ((x + y) / (2 * W)) ** 1.5
      const v = (ring(x, y) ? 70 : 235) * light + 6 * (r() - 0.5)
      return [v, v * 0.97, v * 0.9]
    })
    const chosen = route(pic)
    expect(chosen).toMatchObject({ mode: 'lineart', light: false })
    const level = levelGround(grey(pic), W, W, false, chosen.fit)
    expect(level[10 * W + 10]).toBeGreaterThan(235)
    expect(level[(W - 10) * W + W - 10]).toBeGreaterThan(235)
    expect(traceGrayscale(grey(pic), W, W, opts(), undefined, pic).contourCount).toBe(1)
  })

  it('sends light lines on dark to inverted line art, but a dark portrait to photo', () => {
    expect(route(paint(W, W, (x, y) => (ring(x, y) ? [230, 190, 90] : [12, 10, 14])))).toMatchObject({ mode: 'lineart', light: true })
    // Lit face, shaded to one side, on a near-black backdrop.
    const portrait = paint(W, W, (x, y) => (disc(x, y, 85) ? [60 + x * 0.6, 45 + x * 0.45, 40 + x * 0.35] : [14, 12, 10]))
    expect(route(portrait).mode).toBe('photo')
  })

  it('sends drawings with coloured areas to photo, even when as light as the ground', () => {
    expect(route(paint(W, W, (x, y) => (ring(x, y) ? [0, 0, 0] : disc(x, y) ? [255, 170, 80] : [255, 255, 255]))).mode).toBe('photo')
    expect(route(paint(W, W, (x, y) => (ring(x, y) ? [20, 20, 20] : disc(x, y) ? [240, 160, 70] : [120, 190, 235]))).mode).toBe('photo')
  })

  it('sends a small photo on a plain backdrop to photo', () => {
    for (const back of [255, 200, 0]) {
      // A face-sized patch that shades from light to dark, most of the picture empty.
      const pic = paint(W, W, (x, y) => (disc(x, y, 34) ? [2.4 * (x - 110), 2.2 * (x - 110), 2 * (x - 110)] : [back, back, back]))
      expect(route(pic).mode).toBe('photo')
    }
  })

  it('keeps logos and silhouettes as line art', () => {
    expect(route(paint(W, W, (x, y) => (disc(x, y) ? [0, 0, 0] : [255, 255, 255]))).mode).toBe('lineart')
  })

  it('obeys the manual choice', () => {
    const line = grey(paint(W, W, (x, y) => (ring(x, y) ? [0, 0, 0] : [255, 255, 255])))
    expect(chooseRoute(line, W, W, 'photo', false).mode).toBe('photo')
    expect(chooseRoute(line, W, W, 'auto', true).light).toBe(true)
    expect(fitGround(line, W, W).ground).toBeGreaterThan(0.9)
  })

  it('draws clean outlines when a photo is called a line drawing', () => {
    const r = noise(3)
    const photo = grey(paint(W, W, (x, y) => {
      const v = (disc(x, y) ? 60 + 0.2 * y : 150 + 0.2 * x) + 40 * (r() - 0.5)
      return [v, v, v]
    }))
    const result = traceGrayscale(photo, W, W, opts({ mode: 'lineart' }))
    expect(result.mode).toBe('lineart')
    expect(result.contourCount).toBeLessThan(4)
  })
})

describe('flattenAlpha', () => {
  it('puts dark art on white and light art on black', () => {
    const dark = Uint8ClampedArray.from([0, 0, 0, 0, 20, 20, 20, 255])
    flattenAlpha(dark)
    expect([...dark]).toEqual([255, 255, 255, 255, 20, 20, 20, 255])
    const light = Uint8ClampedArray.from([0, 0, 0, 0, 250, 250, 250, 255])
    flattenAlpha(light)
    expect([...light]).toEqual([0, 0, 0, 255, 250, 250, 250, 255])
  })

  it('leaves opaque pictures alone', () => {
    const px = Uint8ClampedArray.from([250, 250, 250, 255])
    flattenAlpha(px)
    expect([...px]).toEqual([250, 250, 250, 255])
  })
})

describe('readHeader', () => {
  const bytes = (...parts: (string | number[])[]): Uint8Array =>
    Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)))

  it('reads type and size from the bytes', () => {
    expect(readHeader(bytes([0x89], 'PNG\r\n\x1a\n', [0, 0, 0, 13], 'IHDR', [0, 0, 4, 0, 0, 0, 3, 0]))).toEqual({ type: 'png', width: 1024, height: 768 })
    // SOI, a 4-byte camera segment, then SOF0.
    expect(readHeader(bytes([0xff, 0xd8, 0xff, 0xe1, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8, 0x0b, 0xd0, 0x0f, 0xc0, 3, 0, 0]))).toEqual({ type: 'jpeg', width: 4032, height: 3024 })
    expect(readHeader(bytes('GIF89a', [20, 0, 10, 0]))).toEqual({ type: 'gif', width: 20, height: 10 })
    expect(readHeader(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8X', [10, 0, 0, 0, 0, 0, 0, 0, 0xff, 1, 0, 0xff, 0, 0]))).toEqual({ type: 'webp', width: 512, height: 256 })
  })

  it('tells HEIC, AVIF, SVG and non-pictures apart', () => {
    expect(readHeader(bytes([0, 0, 0, 24], 'ftypheic', [0, 0, 0, 0], 'mif1heic')).type).toBe('heic')
    expect(readHeader(bytes([0, 0, 0, 24], 'ftypavif', [0, 0, 0, 0], 'mif1avif')).type).toBe('avif')
    expect(readHeader(bytes('<?xml version="1.0"?><!-- hi --><svg viewBox="0 0 1 1">')).type).toBe('svg')
    expect(readHeader(bytes('hello, not a picture')).type).toBe('unknown')
    expect(readHeader(new Uint8Array(0)).type).toBe('unknown')
  })
})

describe('isUseBomb', () => {
  const nested = (levels: number): string => {
    let defs = '<path id="l0" d="M0 0L9 9"/>'
    for (let i = 1; i <= levels; i++) defs += `<g id="l${i}">${`<use href="#l${i - 1}" x="1"/>`.repeat(10)}</g>`
    return `<svg><defs>${defs}</defs><use xlink:href="#l${levels}"/></svg>`
  }
  it('spots shapes that multiply, and allows normal reuse and loops', () => {
    expect(isUseBomb(nested(9))).toBe(true)
    expect(isUseBomb(nested(2))).toBe(false)
    expect(isUseBomb('<svg><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></svg>')).toBe(false)
    expect(isUseBomb('<svg><path d="M0 0L1 1"/></svg>')).toBe(false)
  })
})
