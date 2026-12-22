/**
 * Deterministic offline video export (mediabunny + WebCodecs) with synthesized
 * chime audio and real-time MediaRecorder fallback. Watermark is mandatory on
 * every exported frame.
 */

import {
  AudioBufferSource,
  BufferTarget,
  canEncodeAudio,
  canEncodeVideo,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
} from 'mediabunny'
import type { AudioCodec, VideoCodec } from 'mediabunny'
import { createRenderer, loadLookFont } from '../render/index'
import { totalDuration } from '../timeline'
import type { ExportResult, ExportSettings, Scene } from '../types'
import { WATERMARK_TEXT } from '../types'
import { getChimeTimesInBounds, renderChimeTrack, scheduleChime } from './chime'

export { CHIME_PARTIALS, getChimeTimesInBounds, playChime, renderChimeTrack, scheduleChime } from './chime'

const AUDIO_SAMPLE_RATE = 48000
const AUDIO_CHANNELS = 1 // mono chime: halves PCM memory on long exports
const AUDIO_BITRATE = 128_000

export interface ValidatedExportConfig {
  width: number
  height: number
  fps: 30 | 60
  bitrate: number
  audio: boolean
  watermarkText: string
}

export interface WebCodecsTarget {
  container: 'mp4' | 'webm'
  videoCodec: VideoCodec
  videoQuality: Quality
  audioCodec: AudioCodec | null
}

function makeAbortError(): DOMException {
  return new DOMException('Export aborted', 'AbortError')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw makeAbortError()
  }
}

/** Round dimensions to positive even integers (required by H.264 / YUV420 encoders). */
export function normalizeExportDimensions(width: number, height: number): { width: number; height: number } {
  const evenW = Math.max(2, Math.round(width / 2) * 2)
  const evenH = Math.max(2, Math.round(height / 2) * 2)
  return { width: evenW, height: evenH }
}

/** Validate export settings; throws if watermarkText is empty or dimensions invalid. */
export function validateExportSettings(settings: ExportSettings): ValidatedExportConfig {
  const requested = typeof settings.watermarkText === 'string' ? settings.watermarkText.trim() : ''
  if (!requested) {
    throw new Error('exportVideo: watermarkText is required and cannot be empty')
  }
  // Never trust the caller: every export is burned with the canonical watermark.
  const watermarkText = WATERMARK_TEXT
  if (!Number.isFinite(settings.width) || settings.width <= 0 || !Number.isFinite(settings.height) || settings.height <= 0) {
    throw new Error('exportVideo: width and height must be positive numbers')
  }
  if (settings.fps !== 30 && settings.fps !== 60) {
    throw new Error('exportVideo: fps must be 30 or 60')
  }
  const { width, height } = normalizeExportDimensions(settings.width, settings.height)
  const bitrate = Number.isFinite(settings.bitrate) && settings.bitrate > 0 ? Math.round(settings.bitrate) : 8_000_000

  return {
    width,
    height,
    fps: settings.fps,
    bitrate,
    audio: Boolean(settings.audio),
    watermarkText,
  }
}

const MEDIARECORDER_CANDIDATES: readonly { mimeType: string; extension: 'mp4' | 'webm' }[] = [
  { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
  { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4' },
  { mimeType: 'video/mp4', extension: 'mp4' },
  { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
  { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
  { mimeType: 'video/webm', extension: 'webm' },
]

/** Select the best supported MediaRecorder MIME type, preferring MP4. */
export function selectMediaRecorderMimeType(
  isTypeSupported: (mimeType: string) => boolean,
): { mimeType: string; extension: 'mp4' | 'webm' } {
  for (const candidate of MEDIARECORDER_CANDIDATES) {
    try {
      if (isTypeSupported(candidate.mimeType)) {
        return candidate
      }
    } catch {
      // Ignore malformed/unsupported checks in older browsers
    }
  }
  return { mimeType: '', extension: 'webm' }
}

async function probeVideoCodec(
  codec: VideoCodec,
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<Quality | null> {
  const explicitQuality = new Quality({ bitrate })
  try {
    if (await canEncodeVideo(codec, { width, height, frameRate: fps, quality: explicitQuality })) {
      return explicitQuality
    }
  } catch {
    // Fall through to qualitative probe
  }

  const fallbackQuality = new Quality('high')
  try {
    if (await canEncodeVideo(codec, { width, height, frameRate: fps, quality: fallbackQuality })) {
      return fallbackQuality
    }
  } catch {
    // Unsupported
  }

  return null
}

async function probeAudioCodec(codec: AudioCodec): Promise<boolean> {
  try {
    return await canEncodeAudio(codec, {
      numberOfChannels: AUDIO_CHANNELS,
      sampleRate: AUDIO_SAMPLE_RATE,
      quality: new Quality({ bitrate: AUDIO_BITRATE }),
    })
  } catch {
    return false
  }
}

async function selectWebCodecsTarget(config: ValidatedExportConfig): Promise<WebCodecsTarget | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null
  }

  const hasOfflineAudio =
    config.audio &&
    (typeof OfflineAudioContext !== 'undefined' ||
      typeof (globalThis as { webkitOfflineAudioContext?: unknown }).webkitOfflineAudioContext !== 'undefined')

  // Primary: MP4 + H.264 (avc) + AAC (best QuickTime / Safari / social compatibility)
  const avcQuality = await probeVideoCodec('avc', config.width, config.height, config.fps, config.bitrate)
  if (avcQuality) {
    const audioCodec = hasOfflineAudio && (await probeAudioCodec('aac')) ? 'aac' : null
    return {
      container: 'mp4',
      videoCodec: 'avc',
      videoQuality: avcQuality,
      audioCodec,
    }
  }

  // Fallback WebCodecs: WebM + VP9 or AV1 + Opus
  for (const codec of ['vp9', 'av1'] as const) {
    const quality = await probeVideoCodec(codec, config.width, config.height, config.fps, config.bitrate)
    if (quality) {
      const audioCodec = hasOfflineAudio && (await probeAudioCodec('opus')) ? 'opus' : null
      return {
        container: 'webm',
        videoCodec: codec,
        videoQuality: quality,
        audioCodec,
      }
    }
  }

  return null
}

async function exportWithWebCodecs(
  scene: Scene,
  config: ValidatedExportConfig,
  target: WebCodecsTarget,
  signal?: AbortSignal,
  onProgress?: (p: number) => void,
): Promise<ExportResult> {
  throwIfAborted(signal)

  const canvas: OffscreenCanvas | HTMLCanvasElement =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(config.width, config.height)
      : (() => {
          if (typeof document === 'undefined') {
            throw new Error('No OffscreenCanvas or document available for video export')
          }
          const el = document.createElement('canvas')
          el.width = config.width
          el.height = config.height
          return el
        })()

  const ctx = canvas.getContext('2d', { alpha: false }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for export')
  }

  // Synthesize chime track before starting muxer; degrade gracefully to silent if offline audio fails.
  let audioBuffer: AudioBuffer | null = null
  if (target.audioCodec) {
    try {
      audioBuffer = await renderChimeTrack(scene.timeline, AUDIO_SAMPLE_RATE, AUDIO_CHANNELS)
    } catch {
      audioBuffer = null
    }
  }
  throwIfAborted(signal)

  const bufferTarget = new BufferTarget()
  const format =
    target.container === 'mp4'
      ? new Mp4OutputFormat({ fastStart: 'in-memory' })
      : new WebMOutputFormat()

  const output = new Output({ format, target: bufferTarget })

  const videoSource = new CanvasSource(canvas, {
    codec: target.videoCodec,
    quality: target.videoQuality,
    keyFrameInterval: 2,
  })
  output.addVideoTrack(videoSource, { frameRate: config.fps })

  let audioSource: AudioBufferSource | null = null
  if (target.audioCodec && audioBuffer) {
    audioSource = new AudioBufferSource({
      codec: target.audioCodec,
      quality: new Quality({ bitrate: AUDIO_BITRATE }),
    })
    output.addAudioTrack(audioSource)
  }

  const renderer = createRenderer(scene)
  let finalized = false

  try {
    await output.start()
    throwIfAborted(signal)

    // Feed audio track upfront and close AudioEncoder early so muxer can interleave smoothly
    // during video frame emission with minimal memory pressure.
    if (audioSource && audioBuffer) {
      await audioSource.add(audioBuffer)
      audioSource.close()
      throwIfAborted(signal)
    }

    const duration = Math.max(1 / config.fps, totalDuration(scene.timeline))
    const totalFrames = Math.max(1, Math.round(duration * config.fps))
    const frameDuration = 1 / config.fps

    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(signal)
      const time = i / config.fps
      renderer.draw(ctx, time, {
        width: config.width,
        height: config.height,
        purpose: 'export',
        watermarkText: config.watermarkText,
      })
      // Await each frame add to respect encoder & muxer backpressure.
      await videoSource.add(time, frameDuration)
      onProgress?.(((i + 1) / totalFrames) * 0.96)
    }

    videoSource.close()
    throwIfAborted(signal)

    await output.finalize()
    finalized = true

    const buffer = bufferTarget.buffer
    if (!buffer) {
      throw new Error('Export finalized without producing output buffer')
    }

    const mimeType = await output.getMimeType().catch(() => format.mimeType)
    onProgress?.(1)

    return {
      blob: new Blob([buffer], { type: mimeType }),
      mimeType,
      extension: target.container,
      method: 'webcodecs',
      hasAudio: Boolean(audioSource),
    }
  } catch (err) {
    if (!finalized) {
      await output.cancel().catch(() => {})
    }
    throw err
  } finally {
    renderer.dispose()
  }
}

function stopTracks(tracks: MediaStreamTrack[]): void {
  for (const track of tracks) {
    try {
      track.stop()
    } catch {
      // Ignore track stop errors
    }
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

/** Resolve with `p`, or reject with AbortError as soon as `signal` aborts. */
function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(makeAbortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(makeAbortError())
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}

async function exportWithMediaRecorder(
  scene: Scene,
  config: ValidatedExportConfig,
  signal?: AbortSignal,
  onProgress?: (p: number) => void,
): Promise<ExportResult> {
  throwIfAborted(signal)

  if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') {
    throw new Error('Neither WebCodecs nor MediaRecorder is available in this environment')
  }

  const canvas = document.createElement('canvas')
  canvas.width = config.width
  canvas.height = config.height
  if (typeof canvas.captureStream !== 'function') {
    throw new Error('canvas.captureStream is not supported in this browser')
  }

  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for MediaRecorder export')
  }

  const picked = selectMediaRecorderMimeType((mime) => MediaRecorder.isTypeSupported(mime))
  const videoStream = canvas.captureStream(config.fps)
  const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()]

  // Optional live-synthesized chime audio routed into MediaRecorder stream
  let audioCtx: AudioContext | null = null
  const AudioCtxCtor =
    globalThis.AudioContext ??
    (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext

  if (config.audio && AudioCtxCtor) {
    try {
      audioCtx = new AudioCtxCtor()
      if (audioCtx.state === 'suspended') {
        await raceAbort(audioCtx.resume().catch(() => {}), signal)
      }
      const dest = audioCtx.createMediaStreamDestination()
      const startAudioTime = audioCtx.currentTime + 0.05
      const times = getChimeTimesInBounds(scene.timeline)
      for (let i = 0; i < times.length; i++) {
        scheduleChime(audioCtx, dest, startAudioTime + times[i], 0.85)
      }
      tracks.push(...dest.stream.getAudioTracks())
    } catch (err) {
      if (audioCtx) {
        await audioCtx.close().catch(() => {})
        audioCtx = null
      }
      if (isAbortError(err)) {
        stopTracks(tracks)
        throw err
      }
    }
  }

  let recorder: MediaRecorder
  let renderer: ReturnType<typeof createRenderer>
  try {
    throwIfAborted(signal)
    const combinedStream = new MediaStream(tracks)
    const recorderOpts: MediaRecorderOptions = { videoBitsPerSecond: config.bitrate }
    if (picked.mimeType) {
      recorderOpts.mimeType = picked.mimeType
    }
    recorder = new MediaRecorder(combinedStream, recorderOpts)
    renderer = createRenderer(scene)
  } catch (err) {
    stopTracks(tracks)
    if (audioCtx) void audioCtx.close().catch(() => {})
    throw err
  }
  const chunks: Blob[] = []
  const duration = Math.max(1 / config.fps, totalDuration(scene.timeline))

  return await new Promise<ExportResult>((resolve, reject) => {
    let rafId: number | null = null
    let settled = false

    const cleanup = () => {
      if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      stopTracks(tracks)
      if (audioCtx) {
        void audioCtx.close().catch(() => {})
        audioCtx = null
      }
      renderer.dispose()
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop()
        }
      } catch {
        // Ignore stop error on abort
      }
      cleanup()
      reject(makeAbortError())
    }

    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data)
      }
    }

    recorder.onerror = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('MediaRecorder encountered an encoding error'))
    }

    recorder.onstop = () => {
      if (settled) return
      settled = true
      const resolvedMime = recorder.mimeType || picked.mimeType || 'video/webm'
      const extension: 'mp4' | 'webm' = resolvedMime.includes('mp4') ? 'mp4' : 'webm'
      const blob = new Blob(chunks, { type: resolvedMime })
      cleanup()
      onProgress?.(1)
      resolve({
        blob,
        mimeType: resolvedMime,
        extension,
        method: 'mediarecorder',
        hasAudio: tracks.some((t) => t.kind === 'audio'),
      })
    }

    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      try {
        if (recorder.state !== 'inactive') recorder.stop()
      } catch {
        // ignore
      }
      cleanup()
      reject(err instanceof Error ? err : new Error(String(err)))
    }

    let startMs = 0
    try {
      // Draw initial frame at t = 0 before starting recorder
      renderer.draw(ctx, 0, {
        width: config.width,
        height: config.height,
        purpose: 'export',
        watermarkText: config.watermarkText,
      })
      startMs = performance.now()
      recorder.start(250)
    } catch (err) {
      fail(err)
      return
    }

    const tick = () => {
      if (settled) return
      try {
        step()
      } catch (err) {
        fail(err)
      }
    }

    const step = () => {
      const elapsed = (performance.now() - startMs) / 1000
      const clamped = Math.min(elapsed, duration)

      renderer.draw(ctx, clamped, {
        width: config.width,
        height: config.height,
        purpose: 'export',
        watermarkText: config.watermarkText,
      })

      onProgress?.(Math.min(0.98, clamped / duration))

      if (elapsed >= duration) {
        if (recorder.state !== 'inactive') {
          recorder.stop()
        }
        return
      }
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
  })
}

/**
 * Export the CircleWave animation as a watermarked video (MP4 H.264 + AAC primary via
 * mediabunny/WebCodecs, WebM VP9/AV1 + Opus fallback, or real-time MediaRecorder fallback).
 *
 * Throws immediately if `settings.watermarkText` is empty.
 */
export async function exportVideo(
  scene: Scene,
  settings: ExportSettings,
  signal?: AbortSignal,
  onProgress?: (p: number) => void,
): Promise<ExportResult> {
  const config = validateExportSettings(settings)
  throwIfAborted(signal)

  onProgress?.(0)

  // Own a private copy of the ghost: the live pipeline may close its bitmap
  // (e.g. on re-trace) while this export is still drawing frames.
  let ownGhost: ImageBitmap | null = null
  if (scene.ghost && typeof createImageBitmap === 'function') {
    try {
      ownGhost = await createImageBitmap(scene.ghost)
    } catch {
      ownGhost = null
    }
  }
  const exportScene: Scene = { ...scene, ghost: ownGhost }

  try {
    await loadLookFont(scene.look)
    const webCodecsTarget = await selectWebCodecsTarget(config)
    throwIfAborted(signal)

    if (webCodecsTarget) {
      return await exportWithWebCodecs(exportScene, config, webCodecsTarget, signal, onProgress)
    }

    return await exportWithMediaRecorder(exportScene, config, signal, onProgress)
  } finally {
    ownGhost?.close()
  }
}
