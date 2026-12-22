import { describe, expect, it } from 'vitest'
import { fixturePath } from '../fixtures'
import { analyze, reconstruct } from '../fourier'
import { applyPlacement, canvasShape, placeChains } from '../render/placement'
import { computeLayout } from '../render/layout'
import { EXPORT_PX } from '../timeline'
import { analyzeTrace, prepareRounds } from './index'
import { runTask, transferables } from './tasks'

const input = () => ({ path: fixturePath(16384), ghost: null, ghostColor: '#9a9a9a' })

describe('analyze task', () => {
  it('returns spectrum, needed harmonics and a ladder that reaches them', () => {
    const a = runTask({ type: 'analyze', ...input() })
    expect(a.spectrum.n).toBe(16384)
    expect(a.autoKs.at(-1)).toBeGreaterThanOrEqual(a.autoK)
    expect(a.ghostTinted).toBe(false)
  })
})

describe('rounds task', () => {
  const spectrum = analyze(fixturePath(16384))
  const harmonics = [1, 8, 100, 2048]
  const progress: number[] = []
  const scene = runTask({ type: 'rounds', spectrum, harmonics, aspect: 1, maxArms: 64 }, (p) => progress.push(p))

  it('has one round per timeline entry with matching arms', () => {
    expect(scene.rounds.map((r) => r.kEff)).toEqual(harmonics)
    expect(scene.rounds.map((r) => r.xArms.length)).toEqual([1, 8, 64, 64])
  })

  it('reports progress up to 1', () => {
    expect(progress).toEqual([...progress].sort((a, b) => a - b))
    expect(progress.at(-1)).toBe(1)
  })

  it('samples finely enough: the drawn polyline stays within 0.25px of the full curve', () => {
    for (const { kEff, path } of scene.rounds) {
      const full = reconstruct(spectrum, kEff, spectrum.n)
      const at = (i: number) => [path.xy[2 * (i % path.n)], path.xy[2 * (i % path.n) + 1]]
      for (let i = 0; i < full.n; i++) {
        const [px, py] = [full.xy[2 * i], full.xy[2 * i + 1]]
        const seg = Math.floor((i / full.n) * path.n)
        const [ax, ay] = at(seg)
        const [bx, by] = at(seg + 1)
        const [dx, dy] = [bx - ax, by - ay]
        const u = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)))
        expect(Math.hypot(ax + u * dx - px, ay + u * dy - py) * EXPORT_PX).toBeLessThan(0.25)
      }
    }
  })

  it('preview and export share the placement a direct search would find', () => {
    const { x, y, ink, dcX, dcY, aspect } = scene.placementInput
    for (const [w, h] of [[1080, 1920], [702, 1248], [1080, 1080], [1920, 1080]]) {
      const layout = computeLayout(w, h, aspect, dcX, dcY)
      const solved = scene.placements.find((p) => p.shape === canvasShape(w, h))!
      expect(applyPlacement(layout, solved, x, y)).toEqual(placeChains(layout, aspect, ink, x, y))
    }
  })

  it('lists each transferable buffer once', () => {
    const list = transferables(scene)
    expect(new Set(list).size).toBe(list.length)
    expect(structuredClone(scene, { transfer: list }).rounds).toHaveLength(harmonics.length)
  })
})

describe('cancellation', () => {
  it('rejects with AbortError when already aborted', async () => {
    const signal = AbortSignal.abort()
    await expect(analyzeTrace(input(), signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('terminates the worker and rejects when aborted midway', async () => {
    let terminated = 0
    class FakeWorker {
      onmessage = null
      postMessage() {}
      terminate() {
        terminated++
      }
    }
    const original = globalThis.Worker
    globalThis.Worker = FakeWorker as unknown as typeof Worker
    try {
      const controller = new AbortController()
      const spectrum = analyze(fixturePath(1024))
      const pending = prepareRounds({ spectrum, harmonics: [1], aspect: 1, maxArms: 8 }, controller.signal)
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      expect(terminated).toBe(1)
    } finally {
      globalThis.Worker = original
    }
  })
})
