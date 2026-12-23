import { describe, expect, it } from 'vitest'
import { chimeTimes } from '../timeline'
import type { ExportSettings, Scene, Spectrum } from '../types'
import { WATERMARK_TEXT } from '../types'
import {
  exportVideo,
  normalizeExportDimensions,
  scoreNotes,
  selectMediaRecorderMimeType,
  validateExportSettings,
} from './index'

const KS = [1, 3, 8, 20, 50, 128, 320, 1024, 4096, 16384, 65536]

function makeDummyScene(): Scene {
  const spectrum: Spectrum = {
    n: 1024,
    maxK: 64,
    ax: new Float64Array(65),
    bx: new Float64Array(65),
    ay: new Float64Array(65),
    by: new Float64Array(65),
  }
  return {
    spectrum,
    ghost: null,
    aspect: 1,
    timeline: { harmonics: KS, roundSeconds: KS.map(() => 5), endCardSeconds: 5 },
    look: 'glow',
    showGhost: false,
    showEquation: true,
    maxArms: 64,
  }
}

describe('exportVideo validation & abort handling', () => {
  const baseSettings: ExportSettings = {
    width: 1080,
    height: 1920,
    fps: 30,
    bitrate: 8_000_000,
    audio: true,
    watermarkText: WATERMARK_TEXT,
  }

  it('throws if watermarkText is empty or whitespace-only', async () => {
    const scene = makeDummyScene()
    await expect(exportVideo(scene, { ...baseSettings, watermarkText: '' })).rejects.toThrow(/watermark/i)
    await expect(exportVideo(scene, { ...baseSettings, watermarkText: '   \t\n ' })).rejects.toThrow(/watermark/i)
  })

  it('rejects with AbortError when signal is already aborted', async () => {
    const scene = makeDummyScene()
    const controller = new AbortController()
    controller.abort()

    await expect(exportVideo(scene, baseSettings, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('validates settings and rounds odd dimensions to positive even integers', () => {
    expect(normalizeExportDimensions(1080, 1920)).toEqual({ width: 1080, height: 1920 })
    expect(normalizeExportDimensions(721, 1281)).toEqual({ width: 722, height: 1282 })
    expect(normalizeExportDimensions(1, 1)).toEqual({ width: 2, height: 2 })

    const validated = validateExportSettings({
      ...baseSettings,
      width: 721,
      height: 1281,
      watermarkText: '  aibuildspace.com  ',
    })
    expect(validated.width).toBe(722)
    expect(validated.height).toBe(1282)
    expect(validated.watermarkText).toBe('aibuildspace.com')

    expect(() => validateExportSettings({ ...baseSettings, width: 0 })).toThrow()
    expect(() => validateExportSettings({ ...baseSettings, height: -10 })).toThrow()
  })
})

describe('selectMediaRecorderMimeType', () => {
  it('prefers MP4 when supported', () => {
    const picked = selectMediaRecorderMimeType((m) => m.startsWith('video/mp4') || m.startsWith('video/webm'))
    expect(picked.extension).toBe('mp4')
    expect(picked.mimeType).toContain('mp4')
  })

  it('falls back to WebM VP9/VP8 when MP4 is unsupported', () => {
    const picked = selectMediaRecorderMimeType((m) => m === 'video/webm;codecs=vp9,opus')
    expect(picked).toEqual({ mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' })
  })

  it('returns empty mimeType with webm default when nothing matches', () => {
    const picked = selectMediaRecorderMimeType(() => false)
    expect(picked).toEqual({ mimeType: '', extension: 'webm' })
  })
})

describe('soundtrack', () => {
  const tl = { harmonics: KS, roundSeconds: KS.map((_, i) => 2.2 + i * 0.3), endCardSeconds: 3 }
  const notes = scoreNotes(tl)

  it('plays a chord when each round finishes, and one at the start', () => {
    for (const at of [0, ...chimeTimes(tl)]) {
      expect(notes.some((n) => n.voice === 'piano' && Math.abs(n.at - at) < 1e-9)).toBe(true)
    }
  })

  it('stays soft: no high or loud notes', () => {
    for (const n of notes) {
      expect(n.pitch).toBeGreaterThanOrEqual(40)
      expect(n.pitch).toBeLessThanOrEqual(81)
      expect(n.gain).toBeLessThanOrEqual(0.1)
    }
  })

  it('keeps every note inside the video', () => {
    const short = { harmonics: [1, 3], roundSeconds: [5, 5], endCardSeconds: 0 }
    for (const n of scoreNotes(short)) expect(n.at).toBeLessThan(10)
    expect(scoreNotes({ harmonics: [], roundSeconds: [], endCardSeconds: 3 })).toEqual([])
    expect(scoreNotes({ harmonics: [1], roundSeconds: [6], endCardSeconds: 3 }).length).toBeGreaterThan(5)
  })
})

describe('watermark cannot be bypassed', () => {
  const base = { width: 1080, height: 1920, fps: 30 as const, bitrate: 8e6, audio: false }
  it('ignores caller-supplied text and burns the canonical watermark', () => {
    for (const text of ['​', 'my-brand.com', ' aibuildspace.com ', 'x']) {
      expect(validateExportSettings({ ...base, watermarkText: text }).watermarkText).toBe(WATERMARK_TEXT)
    }
  })
  it('still rejects empty text', () => {
    expect(() => validateExportSettings({ ...base, watermarkText: '   ' })).toThrow()
  })
})
