import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { analyze, harmonicsNeeded } from '../lib/fourier'
import { createRenderer } from '../lib/render'
import { chimeTimes, frameAt, scheduleToHarmonics, totalDuration } from '../lib/timeline'
import { trace } from '../lib/trace'
import type {
  AppSettings,
  FrameInfo,
  Renderer,
  Scene,
  Spectrum,
  StoredImage,
  Timeline,
  TraceMode,
  TraceResult,
  TraceWarning,
} from '../lib/types'
import { DEFAULT_THEME, DEFAULT_TRACE_OPTIONS } from '../lib/types'

export type PipelineStatus = 'idle' | 'tracing' | 'analyzing' | 'ready' | 'error'

export interface TraceMeta {
  resolvedMode: Exclude<TraceMode, 'auto'>
  contourCount: number
  connectorLengthRatio: number
}

export interface PipelineState {
  status: PipelineStatus
  progress: number
  stage: string
  error: string | null
  warnings: TraceWarning[]
  traceMeta: TraceMeta | null
  scene: Scene | null
  autoK: number | null
  timeline: Timeline
  duration: number
  currentTime: number
  frameInfo: FrameInfo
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

/** Synthesize a clean crystalline harmonic chime via Web Audio API. */
function playRoundChime(audioCtxRef: { current: AudioContext | null }, roundIndex: number): void {
  if (typeof window === 'undefined') return
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) return
  try {
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtx()
    }
    const ctx = audioCtxRef.current
    if (ctx.state === 'suspended') {
      void ctx.resume()
    }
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

interface TraceOutput {
  imageId: string
  /** Trace settings this output was produced with (stale-check for export). */
  traceKey: string
  spectrum: Spectrum
  autoK: number
  ghost: ImageBitmap | null
  aspect: number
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
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [canvasRevision, setCanvasRevision] = useState(0)
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(getPrefersReducedMotion)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rendererRef = useRef<Renderer | null>(null)
  const currentTimeRef = useRef(0)
  const lastImageIdRef = useRef<string | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setPrefersReducedMotion(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const validTraced = activeImage && tracedData?.imageId === activeImage.id ? tracedData : null
  const autoK = validTraced?.autoK ?? null

  const timeline = useMemo<Timeline>(() => {
    return {
      harmonics: scheduleToHarmonics(settings.schedule, autoK ?? undefined),
      roundSeconds: settings.roundSeconds,
      endCardSeconds: END_CARD_SECONDS,
    }
  }, [settings.schedule, autoK, settings.roundSeconds])

  const duration = useMemo(() => totalDuration(timeline), [timeline])
  const chimes = useMemo(() => chimeTimes(timeline), [timeline])

  // Stage 1: Image Blob -> trace() -> analyze() -> Spectrum + Ghost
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
      setProgress(0.05)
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
            setProgress(Math.min(0.85, Math.max(0.05, p * 0.85)))
            if (s) setStage(s)
          },
        )

        if (cancelled || controller.signal.aborted) {
          result.ghost?.close()
          return
        }

        setTraceStatus('analyzing')
        setProgress(0.9)
        setStage('Computing Fourier spectrum…')

        const spectrum = analyze(result.path)
        const neededK = harmonicsNeeded(spectrum)

        if (cancelled || controller.signal.aborted) {
          result.ghost?.close()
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
            imageId: activeImage.id,
            traceKey: `${settings.trace.mode}:${settings.trace.threshold}:${settings.trace.invert}`,
            spectrum,
            autoK: neededK,
            ghost: result.ghost ?? null,
            aspect: result.aspect || 1,
          }
        })
        setTraceStatus('done')
        setProgress(1)
        setStage('Ready')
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

  // Derived Scene from spectrum + timeline + visual flags
  const scene = useMemo<Scene | null>(() => {
    if (!validTraced) return null
    return {
      spectrum: validTraced.spectrum,
      ghost: validTraced.ghost,
      aspect: validTraced.aspect,
      timeline,
      theme: DEFAULT_THEME,
      showGhost: settings.showGhost,
      showEquations: true,
      maxArms: 64,
    }
  }, [validTraced, timeline, settings.showGhost])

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

  // Stage 2: Synchronize imperative Renderer lifecycle with Scene
  useEffect(() => {
    if (rendererRef.current) {
      rendererRef.current.dispose()
      rendererRef.current = null
    }
    if (!scene) return

    let cancelled = false
    try {
      const nextRenderer = createRenderer(scene)
      rendererRef.current = nextRenderer
      currentTimeRef.current = 0
      queueMicrotask(() => {
        if (cancelled) return
        setRenderError(null)
        setCurrentTime(0)
        setIsPlaying(!prefersReducedMotion)
        const drawErr = drawCanvasFrame(0)
        if (drawErr) {
          setRenderError(drawErr)
          setIsPlaying(false)
        }
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      queueMicrotask(() => {
        if (cancelled) return
        setRenderError(message)
        setIsPlaying(false)
      })
    }

    return () => {
      cancelled = true
      if (rendererRef.current) {
        rendererRef.current.dispose()
        rendererRef.current = null
      }
    }
  }, [scene, prefersReducedMotion, drawCanvasFrame])

  const effectiveTime = Math.min(duration, currentTime)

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
          : scene
            ? 'ready'
            : 'tracing'

  const error = !activeImage ? null : traceError ?? renderError

  // Redraw canvas when paused and time, scene, or canvas backing store size changes
  useEffect(() => {
    if (!isPlaying && status === 'ready') {
      const drawErr = drawCanvasFrame(effectiveTime)
      if (drawErr) {
        queueMicrotask(() => {
          setRenderError(drawErr)
          setIsPlaying(false)
        })
      }
    }
  }, [isPlaying, status, effectiveTime, scene, canvasRevision, drawCanvasFrame])

  // requestAnimationFrame playback loop
  useEffect(() => {
    if (!isPlaying || !activeImage) return
    let rafId = 0
    let lastTs: number | null = null

    const tick = (ts: number) => {
      if (lastTs === null) {
        lastTs = ts
      }
      const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000))
      lastTs = ts

      const prevTime = Math.min(duration, currentTimeRef.current)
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
        currentTimeRef.current = nextTime
        setCurrentTime(nextTime)
        if (status === 'ready') {
          const drawErr = drawCanvasFrame(nextTime)
          if (drawErr) setRenderError(drawErr)
        }
        setIsPlaying(false)
        return
      }

      currentTimeRef.current = nextTime
      setCurrentTime(nextTime)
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
  }, [isPlaying, activeImage, duration, chimes, settings.sound, status, drawCanvasFrame])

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
    if (typeof window === 'undefined') return
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    try {
      if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx()
      if (audioCtxRef.current.state === 'suspended') void audioCtxRef.current.resume()
    } catch {
      // best-effort
    }
  }, [])

  const play = useCallback(() => {
    unlockAudio()
    if (currentTimeRef.current >= duration) {
      currentTimeRef.current = 0
      setCurrentTime(0)
    }
    setIsPlaying(true)
  }, [duration, unlockAudio])

  const pause = useCallback(() => {
    setIsPlaying(false)
  }, [])

  const togglePlay = useCallback(() => {
    unlockAudio()
    setIsPlaying((prev) => {
      if (!prev && currentTimeRef.current >= duration) {
        currentTimeRef.current = 0
        setCurrentTime(0)
      }
      return !prev
    })
  }, [duration, unlockAudio])

  const restart = useCallback(() => {
    unlockAudio()
    currentTimeRef.current = 0
    setCurrentTime(0)
    if (status === 'ready') {
      const drawErr = drawCanvasFrame(0)
      if (drawErr) setRenderError(drawErr)
    }
    if (!prefersReducedMotion) {
      setIsPlaying(true)
    }
  }, [status, drawCanvasFrame, prefersReducedMotion, unlockAudio])

  const seek = useCallback(
    (seconds: number) => {
      const clamped = Math.min(duration, Math.max(0, seconds))
      currentTimeRef.current = clamped
      setCurrentTime(clamped)
      if (status === 'ready') {
        const drawErr = drawCanvasFrame(clamped)
        if (drawErr) setRenderError(drawErr)
      }
    },
    [duration, status, drawCanvasFrame],
  )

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

  const frameInfo = useMemo(() => frameAt(timeline, effectiveTime), [timeline, effectiveTime])

  return {
    status,
    progress: activeImage ? progress : 0,
    stage: activeImage ? stage : '',
    error,
    warnings: activeImage ? warnings : [],
    traceMeta: activeImage ? traceMeta : null,
    scene: activeImage ? scene : null,
    autoK,
    timeline,
    duration,
    currentTime: effectiveTime,
    frameInfo,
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
