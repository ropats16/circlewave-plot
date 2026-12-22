import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { analyzeTrace, prepareRounds } from '../lib/prepare'
import { createRenderer } from '../lib/render'
import type { Analysis } from '../lib/prepare'
import type { PreparedScene } from '../lib/render'
import { chimeTimes, scheduleToHarmonics, totalDuration } from '../lib/timeline'
import { trace } from '../lib/trace'
import type {
  AppSettings,
  Renderer,
  Scene,
  StoredImage,
  Timeline,
  TraceMode,
  TraceResult,
  TraceWarning,
} from '../lib/types'
import { DEFAULT_THEME, DEFAULT_TRACE_OPTIONS } from '../lib/types'
import { createPlaybackClock, type PlaybackClock } from './playbackClock'

export type PipelineStatus = 'idle' | 'tracing' | 'analyzing' | 'preparing' | 'ready' | 'error'

export interface TraceMeta {
  resolvedMode: Exclude<TraceMode, 'auto'>
  contourCount: number
  connectorLengthRatio: number
}

export interface PipelineState {
  status: PipelineStatus
  /** Work in progress before playback can start: show `progress` and `stage`. */
  loading: boolean
  /** 0..1 over the whole preparation. */
  progress: number
  stage: string
  error: string | null
  warnings: TraceWarning[]
  traceMeta: TraceMeta | null
  scene: Scene | null
  /** Rounds the auto schedule uses for this image. */
  autoKs: number[] | null
  timeline: Timeline
  duration: number
  /** Playback position; read it with `usePlaybackTime`. */
  clock: PlaybackClock
  isPlaying: boolean
  prefersReducedMotion: boolean
  play: () => void
  pause: () => void
  togglePlay: () => void
  restart: () => void
  seek: (seconds: number) => void
  retry: () => void
  registerCanvas: (canvas: HTMLCanvasElement | null) => void
  notifyCanvasResized: () => void
}

const TRACE_DEBOUNCE_MS = 280
const SCHEDULE_DEBOUNCE_MS = 150
/** Share of the progress bar taken by tracing, then by analysis and rounds. */
const TRACE_SHARE = 0.7
const ROUNDS_SHARE = 0.95
const MAX_ARMS = 64
const END_CARD_SECONDS = 5

function isTouchDevice(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}

function makeTraceKey(t: AppSettings['trace']): string {
  return `${t.mode}:${t.threshold}:${t.invert}`
}

function getPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

type AudioRef = { current: AudioContext | null }

/** Create or resume the AudioContext. Creating one blocks the main thread for
 *  100ms to 700ms while the audio device opens, so do it before playback. */
function openAudio(ref: AudioRef): AudioContext | null {
  if (typeof window === 'undefined') return null
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) return null
  try {
    ref.current ??= new AudioCtx()
    if (ref.current.state === 'suspended') void ref.current.resume()
  } catch {
    // Audio is best-effort.
  }
  return ref.current
}

/** Synthesize a clean crystalline harmonic chime via Web Audio API. */
function playRoundChime(audioCtxRef: AudioRef, roundIndex: number): void {
  const ctx = openAudio(audioCtxRef)
  if (!ctx) return
  try {
    const now = ctx.currentTime
    const semitones = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24]
    const semi = semitones[roundIndex % semitones.length]
    const freq = 440 * 2 ** (semi / 12)

    const osc = ctx.createOscillator()
    const overtone = ctx.createOscillator()
    const gain = ctx.createGain()

    osc.type = 'sine'
    osc.frequency.setValueAtTime(freq, now)
    overtone.type = 'triangle'
    overtone.frequency.setValueAtTime(freq * 2, now)

    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.06, now + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42)

    const overGain = ctx.createGain()
    overGain.gain.setValueAtTime(0.015, now)
    overGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22)

    osc.connect(gain)
    overtone.connect(overGain)
    overGain.connect(gain)
    gain.connect(ctx.destination)

    osc.start(now)
    overtone.start(now)
    osc.stop(now + 0.45)
    overtone.stop(now + 0.25)
  } catch {
    // Audio playback is best-effort; ignore browser autoplay restrictions.
  }
}

/**
 * Draw the end card and the first frame to a scratch canvas and wait until they
 * are rasterized, so their shaders, glyphs and layers exist before playback.
 */
async function warmUp(renderer: Renderer, width: number, height: number, duration: number): Promise<void> {
  const scratch = document.createElement('canvas')
  scratch.width = width
  scratch.height = height
  const ctx = scratch.getContext('2d')
  if (!ctx) return
  for (const time of [duration, 0]) {
    renderer.draw(ctx, time, { width, height, purpose: 'preview', watermarkText: null })
    if (typeof createImageBitmap === 'function') (await createImageBitmap(scratch)).close()
  }
  scratch.width = scratch.height = 0
}

interface TraceOutput extends Analysis {
  imageId: string
  /** Trace settings this output was produced with (stale-check for export). */
  traceKey: string
  aspect: number
}

interface PreparedOutput {
  source: TraceOutput
  /** The timeline's harmonics it was built for (same array). */
  harmonics: number[]
  scene: PreparedScene
}

export function usePipeline(activeImage: StoredImage | null, settings: AppSettings): PipelineState {
  const [traceStatus, setTraceStatus] = useState<'idle' | 'tracing' | 'analyzing' | 'done' | 'error'>('idle')
  const [progress, setProgress] = useState(0)
  const [stage, setStage] = useState('')
  const [traceError, setTraceError] = useState<string | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<TraceWarning[]>([])
  const [traceMeta, setTraceMeta] = useState<TraceMeta | null>(null)
  const [retryCounter, setRetryCounter] = useState(0)

  const [tracedData, setTracedData] = useState<TraceOutput | null>(null)
  const [prepared, setPrepared] = useState<PreparedOutput | null>(null)
  /** The prepared scene that finished warming up: playable. */
  const [warmed, setWarmed] = useState<PreparedScene | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [clock] = useState(createPlaybackClock)
  const [canvasRevision, setCanvasRevision] = useState(0)
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(getPrefersReducedMotion)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rendererRef = useRef<Renderer | null>(null)
  const lastImageIdRef = useRef<string | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const warmedRef = useRef<PreparedScene | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setPrefersReducedMotion(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const validTraced = activeImage && tracedData?.imageId === activeImage.id ? tracedData : null
  const autoKs = validTraced?.autoKs ?? null

  const harmonics = useMemo(() => scheduleToHarmonics(settings.schedule, autoKs), [settings.schedule, autoKs])
  const timeline = useMemo<Timeline>(
    () => ({ harmonics, roundSeconds: settings.roundSeconds, endCardSeconds: END_CARD_SECONDS }),
    [harmonics, settings.roundSeconds],
  )

  const duration = useMemo(() => totalDuration(timeline), [timeline])
  const chimes = useMemo(() => chimeTimes(timeline), [timeline])

  // Open audio while the workers are busy, not at the first chime.
  const activeImageId = activeImage?.id
  useEffect(() => {
    if (!activeImageId || !settings.sound) return
    const id = window.setTimeout(() => openAudio(audioCtxRef), 50)
    return () => window.clearTimeout(id)
  }, [activeImageId, settings.sound])

  // Stage 1: Image Blob -> trace -> spectrum, auto schedule and tinted ghost
  useEffect(() => {
    if (!activeImage) {
      lastImageIdRef.current = null
      return
    }

    const isSameImage = lastImageIdRef.current === activeImage.id
    lastImageIdRef.current = activeImage.id
    const delayMs = isSameImage ? TRACE_DEBOUNCE_MS : 0

    const controller = new AbortController()
    let cancelled = false

    const runPipeline = async () => {
      setTraceStatus('tracing')
      setProgress(0)
      setStage('Tracing closed contour…')
      setTraceError(null)
      setRenderError(null)
      setWarnings([])

      try {
        const traceOpts = {
          ...DEFAULT_TRACE_OPTIONS,
          // Touch devices: smaller raster keeps worker memory in check.
          maxSize: isTouchDevice() ? 1024 : DEFAULT_TRACE_OPTIONS.maxSize,
          mode: settings.trace.mode,
          threshold: settings.trace.threshold,
          invert: settings.trace.invert,
        }

        const result: TraceResult = await trace(
          activeImage.blob,
          traceOpts,
          controller.signal,
          (p, s) => {
            if (cancelled) return
            setProgress(Math.min(1, Math.max(0, p)) * TRACE_SHARE)
            if (s) setStage(s)
          },
        )

        if (cancelled || controller.signal.aborted) {
          result.ghost?.close()
          return
        }

        setTraceStatus('analyzing')
        setProgress(TRACE_SHARE)
        setStage('Computing Fourier spectrum…')

        const analysis = await analyzeTrace(
          { path: result.path, ghost: result.ghost ?? null, ghostColor: DEFAULT_THEME.ghost },
          controller.signal,
        )

        if (cancelled || controller.signal.aborted) {
          analysis.ghost?.close()
          return
        }

        setWarnings(result.warnings)
        setTraceMeta({
          resolvedMode: result.mode,
          contourCount: result.contourCount,
          connectorLengthRatio: result.connectorLengthRatio,
        })
        setTracedData((prev) => {
          prev?.ghost?.close()
          return {
            ...analysis,
            imageId: activeImage.id,
            traceKey: `${settings.trace.mode}:${settings.trace.threshold}:${settings.trace.invert}`,
            aspect: result.aspect || 1,
          }
        })
        setTraceStatus('done')
      } catch (err) {
        if (cancelled || controller.signal.aborted) return
        if (err instanceof DOMException && err.name === 'AbortError') return
        const message = err instanceof Error ? err.message : String(err)
        setTraceStatus('error')
        setTraceError(message)
        setStage('')
        setProgress(0)
        setTracedData((prev) => {
          prev?.ghost?.close()
          return null
        })
        setIsPlaying(false)
      }
    }

    const timerId = window.setTimeout(() => {
      void runPipeline()
    }, delayMs)

    return () => {
      cancelled = true
      window.clearTimeout(timerId)
      controller.abort()
    }
  }, [
    activeImage,
    settings.trace.mode,
    settings.trace.threshold,
    settings.trace.invert,
    retryCounter,
  ])

  // Stage 2: spectrum + schedule -> every round and the chain placement
  const preparingFor = useRef<TraceOutput | null>(null)
  useEffect(() => {
    if (!validTraced) return
    // Dragging a schedule control changes it many times a second.
    const delayMs = preparingFor.current === validTraced ? SCHEDULE_DEBOUNCE_MS : 0
    preparingFor.current = validTraced
    const controller = new AbortController()
    const run = async () => {
      setTraceError(null)
      setStage('Preparing rounds…')
      setProgress(TRACE_SHARE)
      try {
        const { spectrum, aspect } = validTraced
        const scene = await prepareRounds({ spectrum, harmonics, aspect, maxArms: MAX_ARMS }, controller.signal, (p) =>
          setProgress(TRACE_SHARE + p * (ROUNDS_SHARE - TRACE_SHARE)),
        )
        if (!controller.signal.aborted) setPrepared({ source: validTraced, harmonics, scene })
      } catch (err) {
        if (controller.signal.aborted) return
        setTraceError(err instanceof Error ? err.message : String(err))
        setIsPlaying(false)
      }
    }
    const timerId = window.setTimeout(() => void run(), delayMs)
    return () => {
      window.clearTimeout(timerId)
      controller.abort()
    }
  }, [validTraced, harmonics])

  const validPrepared =
    prepared && prepared.source === validTraced && prepared.harmonics === harmonics ? prepared.scene : null

  // Derived Scene from spectrum + timeline + visual flags
  const scene = useMemo<Scene | null>(() => {
    if (!validTraced || !validPrepared) return null
    return {
      spectrum: validTraced.spectrum,
      ghost: validTraced.ghost,
      ghostTinted: validTraced.ghostTinted,
      aspect: validTraced.aspect,
      timeline,
      theme: DEFAULT_THEME,
      showGhost: settings.showGhost,
      showEquations: true,
      maxArms: MAX_ARMS,
      prepared: validPrepared,
    }
  }, [validTraced, validPrepared, timeline, settings.showGhost])

  const drawCanvasFrame = useCallback((time: number): string | null => {
    const canvas = canvasRef.current
    const renderer = rendererRef.current
    if (!canvas || !renderer) return null
    const width = canvas.width
    const height = canvas.height
    if (width <= 0 || height <= 0) return null
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    try {
      renderer.draw(ctx, time, {
        width,
        height,
        purpose: 'preview',
        watermarkText: null,
      })
      return null
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
  }, [])

  // Stage 3: renderer for the scene, warmed up once per prepared scene, then play
  const soundRef = useRef(settings.sound)
  useEffect(() => {
    soundRef.current = settings.sound
  }, [settings.sound])

  useEffect(() => {
    clock.set(0)
    if (!scene) return
    let cancelled = false

    const start = async () => {
      const renderer = createRenderer(scene)
      rendererRef.current = renderer
      if (soundRef.current) openAudio(audioCtxRef)
      const canvas = canvasRef.current
      if (scene.prepared !== warmedRef.current && canvas && canvas.width > 0) {
        await warmUp(renderer, canvas.width, canvas.height, totalDuration(scene.timeline))
        if (cancelled) return
      }
      warmedRef.current = scene.prepared ?? null
      const drawErr = drawCanvasFrame(0)
      if (drawErr) throw new Error(drawErr)
      setWarmed(warmedRef.current)
      setRenderError(null)
      setProgress(1)
      setStage('Ready')
      setIsPlaying(!prefersReducedMotion)
    }
    start().catch((err: unknown) => {
      if (cancelled) return
      setRenderError(err instanceof Error ? err.message : String(err))
      setIsPlaying(false)
    })

    return () => {
      cancelled = true
      rendererRef.current?.dispose()
      rendererRef.current = null
    }
  }, [scene, prefersReducedMotion, drawCanvasFrame, clock])

  // A pending re-trace (debounce window) counts as tracing: the scene is stale.
  const traceStale = Boolean(tracedData && tracedData.traceKey !== makeTraceKey(settings.trace))
  const status: PipelineStatus = !activeImage
    ? 'idle'
    : traceStatus === 'tracing' || traceStale
      ? 'tracing'
      : traceStatus === 'analyzing'
        ? 'analyzing'
        : traceError || renderError
          ? 'error'
          : validTraced
            ? scene && warmed === scene.prepared
              ? 'ready'
              : 'preparing'
            : 'tracing'
  const loading = status === 'tracing' || status === 'analyzing' || status === 'preparing'

  const error = !activeImage ? null : traceError ?? renderError

  // Redraw canvas when paused and scene or canvas backing store size changes
  useEffect(() => {
    if (!isPlaying && status === 'ready') {
      const drawErr = drawCanvasFrame(clock.get())
      if (drawErr) {
        queueMicrotask(() => {
          setRenderError(drawErr)
          setIsPlaying(false)
        })
      }
    }
  }, [isPlaying, status, scene, canvasRevision, drawCanvasFrame, clock])

  // requestAnimationFrame playback loop
  useEffect(() => {
    if (!isPlaying || !activeImage || loading) return
    let rafId = 0
    let lastTs: number | null = null

    const tick = (ts: number) => {
      if (lastTs === null) {
        lastTs = ts
      }
      const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000))
      lastTs = ts

      const prevTime = Math.min(duration, clock.get())
      let nextTime = prevTime + dt

      if (settings.sound) {
        for (let i = 0; i < chimes.length; i++) {
          const chimeAt = chimes[i]
          if (prevTime < chimeAt && nextTime >= chimeAt) {
            playRoundChime(audioCtxRef, i)
            break
          }
        }
      }

      if (nextTime >= duration) {
        nextTime = duration
        clock.set(nextTime)
        if (status === 'ready') {
          const drawErr = drawCanvasFrame(nextTime)
          if (drawErr) setRenderError(drawErr)
        }
        setIsPlaying(false)
        return
      }

      clock.set(nextTime)
      if (status === 'ready') {
        const drawErr = drawCanvasFrame(nextTime)
        if (drawErr) {
          setRenderError(drawErr)
          setIsPlaying(false)
          return
        }
      }
      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(rafId)
  }, [isPlaying, activeImage, loading, duration, chimes, settings.sound, status, drawCanvasFrame, clock])

  // Cleanup resources on unmount
  useEffect(() => {
    return () => {
      rendererRef.current?.dispose()
      rendererRef.current = null
      if (audioCtxRef.current) {
        void audioCtxRef.current.close()
        audioCtxRef.current = null
      }
    }
  }, [])

  // Safari/iOS only allow audio started inside a user gesture: create/resume
  // the AudioContext synchronously from play/toggle handlers.
  const unlockAudio = useCallback(() => {
    if (settings.sound) openAudio(audioCtxRef)
  }, [settings.sound])

  const play = useCallback(() => {
    if (loading) return
    unlockAudio()
    if (clock.get() >= duration) clock.set(0)
    setIsPlaying(true)
  }, [loading, duration, unlockAudio, clock])

  const pause = useCallback(() => {
    setIsPlaying(false)
  }, [])

  const togglePlay = useCallback(() => {
    if (isPlaying) pause()
    else play()
  }, [isPlaying, play, pause])

  const seek = useCallback(
    (seconds: number) => {
      if (loading) return
      const clamped = Math.min(duration, Math.max(0, seconds))
      clock.set(clamped)
      if (status === 'ready') {
        const drawErr = drawCanvasFrame(clamped)
        if (drawErr) setRenderError(drawErr)
      }
    },
    [loading, duration, status, drawCanvasFrame, clock],
  )

  const restart = useCallback(() => {
    if (loading) return
    unlockAudio()
    seek(0)
    if (!prefersReducedMotion) setIsPlaying(true)
  }, [loading, seek, prefersReducedMotion, unlockAudio])

  const retry = useCallback(() => {
    setRetryCounter((c) => c + 1)
  }, [])

  const registerCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    canvasRef.current = canvas
    setCanvasRevision((r) => r + 1)
  }, [])

  const notifyCanvasResized = useCallback(() => {
    setCanvasRevision((r) => r + 1)
  }, [])

  return {
    status,
    loading,
    progress: activeImage ? progress : 0,
    stage: activeImage ? stage : '',
    error,
    warnings: activeImage ? warnings : [],
    traceMeta: activeImage ? traceMeta : null,
    scene: activeImage ? scene : null,
    autoKs,
    timeline,
    duration,
    clock,
    isPlaying: Boolean(activeImage) && isPlaying,
    prefersReducedMotion,
    play,
    pause,
    togglePlay,
    restart,
    seek,
    retry,
    registerCanvas,
    notifyCanvasResized,
  }
}
